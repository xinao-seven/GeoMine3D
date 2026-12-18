package com.geomine3d.service.modeling;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 双纵表解析与校验核心（M01）。
 *
 * <p>输入是位置表与层段表两个文件字节（CSV 或 .xlsx，按内容识别），输出是
 * 逐行诊断和（校验通过时）规范化结果。所有业务规则集中在本类，不依赖
 * Spring、数据库或对象存储，便于单元测试和 M03 在任务线程内复用。</p>
 *
 * <p><b>表头：</b>按字段名匹配、列序不敏感；支持契约英文名与真实中文别名
 * （{@code 钻孔名称/地层名称/深度/厚度} 等，见 {@link ModelingHeaderAliases}）。
 * XLSX 允许表头位于前 10 个非空行内，并优先选择“包含全部必填列”的工作表。</p>
 *
 * <p><b>深度方言：</b>契约输出固定 {@code top_depth/bottom_depth}。当源表使用
 * 中文歧义列名 {@code 深度/厚度} 时，按 Python 引擎同一判据（整表
 * {@code 厚度 >= 深度} 为 top_bottom，否则为 bottom_thickness）推断并转换；
 * 推断为 bottom_thickness 时给出告警并在摘要记录 {@code sourceDepthDialect}。</p>
 *
 * <p><b>阻断性错误</b>：缺列、孔号重复/清洗后碰撞、坐标越界或带号不符、
 * 数值非数、层段表引用了不存在的位置孔、层顶大于层底、负深度、文件格式/
 * 编码错误，以及清洗后没有任何可建模孔。出现任一错误时不生成规范化表。</p>
 *
 * <p><b>告警（允许继续）</b>：坐标重合、位置孔缺层段（该孔被排除）、零厚层段、
 * 层段重叠、层段不连续/缺层、同名层重复、完全重复层段行、终孔深缺失
 * （按最大层底埋深派生并在摘要中标注），以及中文深度列推断为
 * bottom_thickness 的转换提示。</p>
 */
public class ModelingInputValidator {

    private static final Pattern DECIMAL = Pattern.compile(
            "^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$");

    private static final int MAX_BOREHOLE_ID_LENGTH = 64;

    private static final Comparator<ParsedInterval> INTERVAL_ORDER =
            Comparator.comparingDouble(ParsedInterval::top)
                    .thenComparingDouble(ParsedInterval::bottom)
                    .thenComparingInt(ParsedInterval::row);

    private static final Comparator<ParsedLocation> LOCATION_ORDER =
            Comparator.comparing(ParsedLocation::rawId);

    private final ModelingInputLimits limits;

    public ModelingInputValidator() {
        this(ModelingInputLimits.defaults());
    }

    public ModelingInputValidator(ModelingInputLimits limits) {
        this.limits = limits == null ? ModelingInputLimits.defaults() : limits;
    }

    /**
     * 校验双表。
     *
     * @param locationCsv     位置表字节（UTF-8 CSV 或 .xlsx）
     * @param strataCsv       层段表字节（UTF-8 CSV 或 .xlsx）
     * @param contractVersion 请求声明的契约版本；空表示使用 {@link ModelingContract#VERSION}
     * @param depthConvention 请求声明的深度方言；空表示使用
     *                        {@link ModelingContract#DEPTH_CONVENTION}
     * @param crsKey          请求声明的坐标系；空表示使用 {@link ModelingContract#CRS_KEY}
     */
    public ModelingValidation validate(byte[] locationCsv, byte[] strataCsv,
                                       String contractVersion, String depthConvention,
                                       String crsKey) {
        Collector collector = new Collector(limits.maxDiagnostics());

        // 1. 先校验请求声明的契约语义。方言不符时不能继续按 top_bottom 解读数据。
        boolean contractOk = checkContract(contractVersion, depthConvention, crsKey, collector);
        if (!contractOk) {
            return collector.result(Optional.empty());
        }

        // 2. 按内容识别 CSV/XLSX，解析为统一表格；编码/压缩格式错误在这里报告
        TableData locationTable = readTable(locationCsv, ModelingContract.LOCATION_FILE,
                ModelingContract.LOCATION_COLUMNS, limits.maxLocationRows(), collector);
        TableData strataTable = readTable(strataCsv, ModelingContract.STRATA_FILE,
                ModelingContract.STRATA_COLUMNS, limits.maxStrataRows(), collector);
        if (locationTable == null || strataTable == null) {
            return collector.result(Optional.empty());
        }

        // 3. 表头：必填列、重复列、行数限额
        Map<String, Integer> locationHeader = headerIndex(locationTable,
                ModelingContract.LOCATION_FILE, ModelingContract.LOCATION_COLUMNS, collector);
        Map<String, Integer> strataHeader = headerIndex(strataTable,
                ModelingContract.STRATA_FILE, ModelingContract.STRATA_COLUMNS, collector);
        if (locationHeader == null || strataHeader == null) {
            return collector.result(Optional.empty());
        }
        if (!checkRowLimit(locationTable, limits.maxLocationRows(),
                ModelingContract.LOCATION_FILE, collector)
                || !checkRowLimit(strataTable, limits.maxStrataRows(),
                ModelingContract.STRATA_FILE, collector)) {
            return collector.result(Optional.empty());
        }

        // 4. 逐行解析两张表
        Map<String, SeenLocation> seenLocations = new LinkedHashMap<>();
        Set<String> invalidLocationKeys = new LinkedHashSet<>();
        List<ParsedLocation> locationCandidates = new ArrayList<>();
        parseLocationRows(locationTable, locationHeader, seenLocations,
                invalidLocationKeys, locationCandidates, collector);

        boolean legacyDepthColumns = hasLegacyDepthHeaders(strataTable);
        StrataParseResult strata = parseStrataRows(strataTable, strataHeader,
                legacyDepthColumns, collector);
        Map<String, List<ParsedInterval>> intervalsByKey = strata.intervalsByKey();

        // 5. 跨表关联：层段表不得出现位置表中没有的孔
        for (Map.Entry<String, Integer> entry : strata.firstRowByKey().entrySet()) {
            String key = entry.getKey();
            if (!seenLocations.containsKey(key) && !invalidLocationKeys.contains(key)) {
                String rawId = strata.rawIdByKey().get(key);
                collector.error(ModelingDiagnosticCodes.STRATA_HOLE_WITHOUT_LOCATION,
                        ModelingContract.STRATA_FILE, entry.getValue(), "borehole_id", rawId,
                        "位置表中存在该孔号", rawId,
                        "层段表的孔号在位置表中不存在");
            }
        }

        // 6. 只保留孔号与坐标都有效的行；重复/碰撞的孔整体排除
        List<ParsedLocation> validLocations = locationCandidates.stream()
                .filter(location -> !invalidLocationKeys.contains(location.key()))
                .sorted(LOCATION_ORDER)
                .toList();

        // 7. 坐标重合告警（按毫米取整比较平面位置）
        reportCoincidentCoordinates(validLocations, collector);

        // 8. 逐孔检查层段并构建规范化结果
        List<NormalizedBorehole> boreholes = new ArrayList<>();
        Set<String> excludedBoreholes = new LinkedHashSet<>();
        for (ParsedLocation location : validLocations) {
            List<ParsedInterval> intervals = intervalsByKey.get(location.key());
            if (intervals == null || intervals.isEmpty()) {
                collector.warning(ModelingDiagnosticCodes.BOREHOLE_WITHOUT_STRATA,
                        ModelingContract.LOCATION_FILE, location.row(), "borehole_id",
                        location.rawId(), "至少 1 个有效层段", "0",
                        "位置表有该孔但层段表没有有效层段，已从建模中排除");
                excludedBoreholes.add(location.rawId());
                continue;
            }
            analyzeIntervals(location, intervals, collector);
            double totalDepth = intervals.stream()
                    .mapToDouble(ParsedInterval::bottom)
                    .max()
                    .orElse(0d);
            collector.warning(ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED,
                    ModelingContract.LOCATION_FILE, location.row(), "total_depth",
                    location.rawId(), "位置表显式终孔深",
                    ModelingCsv.formatNumber(totalDepth),
                    "位置表未提供终孔深，按最大层底埋深派生");
            List<NormalizedInterval> normalizedIntervals = intervals.stream()
                    .sorted(INTERVAL_ORDER)
                    .map(interval -> new NormalizedInterval(location.rawId(),
                            interval.layerName(), interval.top(), interval.bottom()))
                    .toList();
            boreholes.add(new NormalizedBorehole(location.rawId(), location.x(),
                    location.y(), location.z(), totalDepth,
                    ModelingContract.TOTAL_DEPTH_SOURCE_DERIVED, normalizedIntervals));
        }

        // 9. 没有可建模孔是阻断性错误（例如位置表全空、全部缺层段）
        if (boreholes.isEmpty()) {
            collector.error(ModelingDiagnosticCodes.NO_VALID_BOREHOLE,
                    ModelingContract.LOCATION_FILE, null, null, null,
                    "至少 1 个同时具备有效位置与层段的孔", "0",
                    "清洗、匹配和排除后没有可建模的钻孔");
        }

        // 出现任何错误都不产出规范化表；告警不影响继续
        if (collector.hasErrors()) {
            return collector.result(Optional.empty());
        }

        // 10. 生成固定字段、字节稳定的两张标准 CSV 与摘要
        List<NormalizedBorehole> sortedBoreholes = boreholes.stream()
                .sorted(Comparator.comparing(NormalizedBorehole::boreholeId))
                .toList();
        List<String> sortedExcluded = excludedBoreholes.stream().sorted().toList();
        String normalizedLocation = ModelingCsv.locationCsv(sortedBoreholes);
        String normalizedStrata = ModelingCsv.strataCsv(sortedBoreholes);
        byte[] normalizedLocationBytes = ModelingCsv.utf8(normalizedLocation);
        byte[] normalizedStrataBytes = ModelingCsv.utf8(normalizedStrata);

        List<ModelingSummary.BoreholeTotalDepth> totalDepths = sortedBoreholes.stream()
                .map(hole -> new ModelingSummary.BoreholeTotalDepth(hole.boreholeId(),
                        hole.totalDepthM(), hole.totalDepthSource()))
                .toList();
        int segmentCount = sortedBoreholes.stream()
                .mapToInt(hole -> hole.intervals().size())
                .sum();

        ModelingSummary summary = new ModelingSummary(
                ModelingContract.VERSION,
                ModelingContract.CRS_KEY,
                ModelingContract.DEPTH_CONVENTION,
                strata.sourceDepthDialect(),
                ModelingCsv.sha256Hex(locationCsv),
                ModelingCsv.sha256Hex(strataCsv),
                locationTable.rows().size(),
                strataTable.rows().size(),
                sortedBoreholes.size(),
                segmentCount,
                sortedExcluded.size(),
                sortedExcluded,
                totalDepths,
                collector.errorCount(),
                collector.warningCount(),
                collector.isTruncated(),
                collector.diagnostics());

        NormalizedTables tables = new NormalizedTables(
                ModelingContract.VERSION,
                ModelingContract.CRS_KEY,
                ModelingContract.DEPTH_CONVENTION,
                sortedBoreholes,
                normalizedLocation,
                normalizedStrata,
                ModelingCsv.sha256Hex(normalizedLocationBytes),
                ModelingCsv.sha256Hex(normalizedStrataBytes),
                summary);
        return collector.result(Optional.of(tables));
    }

    /** 双表全用默认契约语义的便捷入口。 */
    public ModelingValidation validate(byte[] locationCsv, byte[] strataCsv) {
        return validate(locationCsv, strataCsv, null, null, null);
    }

    // ------------------------------------------------------------------
    // 契约、读取、表头
    // ------------------------------------------------------------------

    private boolean checkContract(String contractVersion, String depthConvention,
                                  String crsKey, Collector collector) {
        boolean ok = true;
        if (hasText(contractVersion) && !ModelingContract.VERSION.equals(contractVersion.trim())) {
            collector.error(ModelingDiagnosticCodes.CONTRACT_VERSION_UNSUPPORTED,
                    null, null, "contractVersion", null,
                    ModelingContract.VERSION, contractVersion.trim(),
                    "不支持的建模输入契约版本");
            ok = false;
        }
        if (hasText(depthConvention)
                && !ModelingContract.DEPTH_CONVENTION.equals(depthConvention.trim())) {
            collector.error(ModelingDiagnosticCodes.DEPTH_CONVENTION_UNSUPPORTED,
                    null, null, "depthConvention", null,
                    ModelingContract.DEPTH_CONVENTION, depthConvention.trim(),
                    "M01 请求只接收 top_bottom（层顶/层底埋深）；"
                            + "源文件若使用旧 bottom_thickness，请保留 深度/厚度 表头，"
                            + "由解析器按整表数据推断并转换");
            ok = false;
        }
        if (hasText(crsKey) && !ModelingContract.CRS_KEY.equalsIgnoreCase(crsKey.trim())) {
            collector.error(ModelingDiagnosticCodes.CRS_UNSUPPORTED,
                    null, null, "crsKey", null,
                    ModelingContract.CRS_KEY, crsKey.trim(),
                    "坐标系与 M01 契约不一致，仅支持 CGCS2000 GK 37 带");
            ok = false;
        }
        return ok;
    }

    private TableData readTable(byte[] bytes, String file, List<String> requiredColumns,
                                int maxRows, Collector collector) {
        if (bytes == null || bytes.length == 0) {
            collector.error(ModelingDiagnosticCodes.FILE_EMPTY, file, null, null, null,
                    "非空 UTF-8 CSV 或 .xlsx 文件", "0 字节", "上传文件为空");
            return null;
        }
        if (bytes.length > limits.maxFileBytes()) {
            collector.error(ModelingDiagnosticCodes.FILE_TOO_LARGE, file, null, null, null,
                    "≤ " + limits.maxFileBytes() + " 字节", bytes.length + " 字节",
                    "文件超过大小上限");
            return null;
        }
        try {
            return ModelingTableReader.read(bytes, requiredColumns, maxRows,
                    limits.maxUncompressedBytes());
        } catch (TableReadException e) {
            collector.error(e.code(), file, e.rowNumber(), e.column(), null,
                    "合法的 UTF-8 CSV 或 .xlsx", null, e.getMessage());
            return null;
        }
    }

    /**
     * 按字段名（含中文别名）建立列索引。缺列/必填列重复都记错误并返回 null，
     * 避免后续按错位读取产生误导性诊断。额外列忽略。
     */
    private Map<String, Integer> headerIndex(TableData table, String file,
                                             List<String> required, Collector collector) {
        Map<String, Integer> index = new HashMap<>();
        boolean ok = true;
        List<String> header = table.header();
        for (int column = 0; column < header.size(); column++) {
            String name = ModelingHeaderAliases.canonical(header.get(column));
            if (name.isEmpty()) {
                continue;
            }
            if (index.containsKey(name)) {
                if (required.contains(name)) {
                    collector.error(ModelingDiagnosticCodes.COLUMN_DUPLICATE, file,
                            table.headerRow(), name, null,
                            "唯一的必填列", header.get(column),
                            "表头中必填列重复出现（含中文别名）");
                    ok = false;
                }
                continue;
            }
            index.put(name, column);
        }
        for (String requiredName : required) {
            if (!index.containsKey(requiredName)) {
                collector.error(ModelingDiagnosticCodes.COLUMN_MISSING, file,
                        table.headerRow(), requiredName, null,
                        ModelingHeaderAliases.displayName(requiredName),
                        String.join(",", header),
                        "缺少必填列 " + requiredName);
                ok = false;
            }
        }
        return ok ? index : null;
    }

    private boolean checkRowLimit(TableData table, int max, String file, Collector collector) {
        if (table.rows().size() > max) {
            collector.error(ModelingDiagnosticCodes.ROW_LIMIT_EXCEEDED, file, null, null, null,
                    "≤ " + max + " 行", table.rows().size() + " 行", "数据行数超过上限");
            return false;
        }
        return true;
    }

    // ------------------------------------------------------------------
    // 逐行解析
    // ------------------------------------------------------------------

    private void parseLocationRows(TableData table, Map<String, Integer> header,
                                   Map<String, SeenLocation> seenLocations,
                                   Set<String> invalidLocationKeys,
                                   List<ParsedLocation> candidates, Collector collector) {
        String idLabel = columnLabel(table, header, "borehole_id");
        String xLabel = columnLabel(table, header, "x");
        String yLabel = columnLabel(table, header, "y");
        String zLabel = columnLabel(table, header, "z");
        for (TableRow row : table.rows()) {
            String rawId = field(row, header, "borehole_id");
            String holeCode = rawId.isEmpty() ? null : rawId;
            String key = null;
            boolean idOk = true;

            if (rawId.isEmpty()) {
                collector.error(ModelingDiagnosticCodes.VALUE_REQUIRED,
                        ModelingContract.LOCATION_FILE, row.rowNumber(), idLabel, null,
                        "非空孔号", "", "孔号不能为空");
                idOk = false;
            } else {
                key = cleanKey(rawId);
                if (key.isEmpty() || rawId.length() > MAX_BOREHOLE_ID_LENGTH) {
                    collector.error(ModelingDiagnosticCodes.BOREHOLE_ID_INVALID,
                            ModelingContract.LOCATION_FILE, row.rowNumber(), idLabel,
                            holeCode, "1..64 个字母/数字/._-（清洗后非空）", rawId,
                            "孔号清洗后为空或长度超限");
                    idOk = false;
                    if (!key.isEmpty()) {
                        invalidLocationKeys.add(key);
                    }
                } else {
                    SeenLocation first = seenLocations.get(key);
                    if (first == null) {
                        seenLocations.put(key, new SeenLocation(rawId, row.rowNumber()));
                    } else {
                        if (first.rawId().equals(rawId)) {
                            collector.error(ModelingDiagnosticCodes.DUPLICATE_BOREHOLE_ID,
                                    ModelingContract.LOCATION_FILE, row.rowNumber(), idLabel,
                                    holeCode, "位置表内孔号唯一", rawId,
                                    "孔号重复，首次出现在第 " + first.row() + " 行");
                        } else {
                            collector.error(ModelingDiagnosticCodes.BOREHOLE_ID_COLLISION,
                                    ModelingContract.LOCATION_FILE, row.rowNumber(), idLabel,
                                    holeCode, "清洗后孔号唯一",
                                    rawId + "（与 " + first.rawId() + " 碰撞）",
                                    "孔号清洗（仅保留字母数字并转大写）后与第 "
                                            + first.row() + " 行碰撞");
                        }
                        invalidLocationKeys.add(key);
                        idOk = false;
                    }
                }
            }

            Double x = requiredNumber(row, header, "x", xLabel, ModelingContract.LOCATION_FILE,
                    holeCode, collector);
            Double y = requiredNumber(row, header, "y", yLabel, ModelingContract.LOCATION_FILE,
                    holeCode, collector);
            Double z = requiredNumber(row, header, "z", zLabel, ModelingContract.LOCATION_FILE,
                    holeCode, collector);

            boolean coordinatesOk = true;
            if (x != null) {
                coordinatesOk = checkEasting(row.rowNumber(), holeCode, x, xLabel, collector);
            }
            if (y != null) {
                coordinatesOk &= checkRange(row.rowNumber(), holeCode, yLabel, "北坐标",
                        y, ModelingContract.MIN_NORTHING, ModelingContract.MAX_NORTHING,
                        collector);
            }
            if (z != null) {
                coordinatesOk &= checkRange(row.rowNumber(), holeCode, zLabel, "孔口高程",
                        z, ModelingContract.MIN_ELEVATION, ModelingContract.MAX_ELEVATION,
                        collector);
            }

            if (idOk && x != null && y != null && z != null && coordinatesOk) {
                candidates.add(new ParsedLocation(rawId, key, x, y, z, row.rowNumber()));
            }
        }
    }

    private StrataParseResult parseStrataRows(TableData table, Map<String, Integer> header,
                                              boolean legacyDepthColumns, Collector collector) {
        String idLabel = columnLabel(table, header, "borehole_id");
        String layerLabel = columnLabel(table, header, "layer_name");
        String depthLabel = columnLabel(table, header, "top_depth");
        String thicknessLabel = columnLabel(table, header, "bottom_depth");

        List<RawStrataRow> rawRows = new ArrayList<>();
        Map<String, Integer> firstRowByKey = new LinkedHashMap<>();
        Map<String, String> rawIdByKey = new LinkedHashMap<>();

        for (TableRow row : table.rows()) {
            String rawId = field(row, header, "borehole_id");
            String holeCode = rawId.isEmpty() ? null : rawId;
            String key = rawId.isEmpty() ? null : cleanKey(rawId);
            boolean rowOk = true;

            if (rawId.isEmpty()) {
                collector.error(ModelingDiagnosticCodes.VALUE_REQUIRED,
                        ModelingContract.STRATA_FILE, row.rowNumber(), idLabel, null,
                        "非空孔号", "", "孔号不能为空");
                rowOk = false;
            } else if (key.isEmpty() || rawId.length() > MAX_BOREHOLE_ID_LENGTH) {
                collector.error(ModelingDiagnosticCodes.BOREHOLE_ID_INVALID,
                        ModelingContract.STRATA_FILE, row.rowNumber(), idLabel,
                        holeCode, "1..64 个字母/数字/._-（清洗后非空）", rawId,
                        "孔号清洗后为空或长度超限");
                rowOk = false;
            }

            String layerName = field(row, header, "layer_name");
            if (layerName.isEmpty()) {
                collector.error(ModelingDiagnosticCodes.VALUE_REQUIRED,
                        ModelingContract.STRATA_FILE, row.rowNumber(), layerLabel, holeCode,
                        "非空地层名称", "", "地层名称不能为空");
                rowOk = false;
            }

            Double first = requiredNumber(row, header, "top_depth", depthLabel,
                    ModelingContract.STRATA_FILE, holeCode, collector);
            Double second = requiredNumber(row, header, "bottom_depth", thicknessLabel,
                    ModelingContract.STRATA_FILE, holeCode, collector);

            if (rowOk && key != null && first != null && second != null) {
                rawRows.add(new RawStrataRow(rawId, key, layerName, first, second,
                        row.rowNumber(), depthLabel, thicknessLabel));
                firstRowByKey.putIfAbsent(key, row.rowNumber());
                rawIdByKey.putIfAbsent(key, rawId);
            }
        }

        // 中文歧义列名 深度/厚度：按整表数据推断方言，判据与 Python 引擎一致。
        // 所有行 厚度 >= 深度 → top_bottom（深度=层顶、厚度=层底）；
        // 否则 → bottom_thickness（深度=层底、厚度=层厚），转换为规范 top/bottom。
        String sourceDialect = ModelingContract.DEPTH_CONVENTION;
        if (legacyDepthColumns && !rawRows.isEmpty()) {
            boolean allTopBottom = rawRows.stream()
                    .allMatch(raw -> raw.second() >= raw.first());
            if (!allTopBottom) {
                sourceDialect = ModelingContract.DEPTH_CONVENTION_BOTTOM_THICKNESS;
                collector.warning(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED,
                        ModelingContract.STRATA_FILE, table.headerRow(),
                        depthLabel + "/" + thicknessLabel, null,
                        "top_bottom（深度=层顶，厚度=层底）",
                        "bottom_thickness（深度=层底，厚度=层厚）",
                        "已按整表数据推断为 bottom_thickness 并转换为 top/bottom；"
                                + "如原件语义不同请改用 top_depth/bottom_depth 列名");
            }
        }

        boolean bottomThickness = ModelingContract.DEPTH_CONVENTION_BOTTOM_THICKNESS
                .equals(sourceDialect);
        Map<String, List<ParsedInterval>> intervalsByKey = new LinkedHashMap<>();
        for (RawStrataRow raw : rawRows) {
            double top;
            double bottom;
            boolean rowOk = true;
            if (bottomThickness) {
                double depth = clampRoundedDepth(raw.first(), raw, raw.firstLabel(), collector);
                double thickness = raw.second();
                if (depth < 0) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_NEGATIVE,
                            ModelingContract.STRATA_FILE, raw.row(), raw.firstLabel(), raw.rawId(),
                            "≥ 0", ModelingCsv.formatNumber(depth), "层底深度不能为负");
                    rowOk = false;
                }
                if (thickness < 0) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_NEGATIVE,
                            ModelingContract.STRATA_FILE, raw.row(), raw.secondLabel(), raw.rawId(),
                            "≥ 0", ModelingCsv.formatNumber(thickness), "层厚不能为负");
                    rowOk = false;
                }
                if (thickness > depth + ModelingContract.DEPTH_EPSILON) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_ORDER_INVALID,
                            ModelingContract.STRATA_FILE, raw.row(),
                            raw.firstLabel() + "/" + raw.secondLabel(), raw.rawId(),
                            "厚度 ≤ 深度",
                            "深度=" + ModelingCsv.formatNumber(depth)
                                    + ", 厚度=" + ModelingCsv.formatNumber(thickness),
                            "层厚大于层底深度，派生层顶为负");
                    rowOk = false;
                }
                top = clampRoundedDepth(depth - thickness, raw,
                        raw.firstLabel() + "/" + raw.secondLabel(), collector);
                bottom = depth;
            } else {
                top = clampRoundedDepth(raw.first(), raw, raw.firstLabel(), collector);
                bottom = clampRoundedDepth(raw.second(), raw, raw.secondLabel(), collector);
                if (top < 0) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_NEGATIVE,
                            ModelingContract.STRATA_FILE, raw.row(), raw.firstLabel(), raw.rawId(),
                            "≥ 0", ModelingCsv.formatNumber(top), "层顶埋深不能为负");
                    rowOk = false;
                }
                if (bottom < 0) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_NEGATIVE,
                            ModelingContract.STRATA_FILE, raw.row(), raw.secondLabel(), raw.rawId(),
                            "≥ 0", ModelingCsv.formatNumber(bottom), "层底埋深不能为负");
                    rowOk = false;
                }
                if (top > bottom) {
                    collector.error(ModelingDiagnosticCodes.DEPTH_ORDER_INVALID,
                            ModelingContract.STRATA_FILE, raw.row(),
                            raw.firstLabel() + "/" + raw.secondLabel(), raw.rawId(),
                            "top_depth ≤ bottom_depth",
                            "top=" + ModelingCsv.formatNumber(top)
                                    + ", bottom=" + ModelingCsv.formatNumber(bottom),
                            "层顶埋深必须小于或等于层底埋深");
                    rowOk = false;
                }
            }
            if (rowOk) {
                intervalsByKey.computeIfAbsent(raw.key(), ignored -> new ArrayList<>())
                        .add(new ParsedInterval(raw.rawId(), raw.layerName(), top, bottom,
                                raw.row()));
            }
        }
        return new StrataParseResult(intervalsByKey, firstRowByKey, rawIdByKey, sourceDialect);
    }

    /**
     * 浮点舍入产生的微小负深度按 0 处理并告警，不拒绝导入。
     *
     * <p>典型来源：xlsx 把厚度四舍五入到 6 位小数后，用
     * {@code top = depth - thickness} 派生层顶（如 -1.9539925233402755E-14）。
     * 若直接写进规范化表，引擎能跑完，但 W2 导入的严格区间校验会在 90% 拒绝。</p>
     */
    private static double clampRoundedDepth(double value, RawStrataRow raw, String label,
                                            Collector collector) {
        if (value < 0 && value >= -ModelingContract.DEPTH_ROUNDING_EPSILON) {
            collector.warning(ModelingDiagnosticCodes.DEPTH_ROUNDING_CLAMPED,
                    ModelingContract.STRATA_FILE, raw.row(), label, raw.rawId(),
                    "0", Double.toString(value),
                    "浮点舍入导致深度为微小负值（|depth| ≤ 1e-9），已按 0 处理");
            return 0.0d;
        }
        return value;
    }

    private Double requiredNumber(TableRow row, Map<String, Integer> header, String canonical,
                                  String label, String file, String holeCode,
                                  Collector collector) {
        String raw = field(row, header, canonical);
        if (raw.isEmpty()) {
            collector.error(ModelingDiagnosticCodes.VALUE_REQUIRED, file, row.rowNumber(),
                    label, holeCode, "非空数值", "", label + " 不能为空");
            return null;
        }
        if (!DECIMAL.matcher(raw).matches()) {
            collector.error(ModelingDiagnosticCodes.NUMBER_INVALID, file, row.rowNumber(),
                    label, holeCode, "十进制有限数值", raw, label + " 不是合法数值");
            return null;
        }
        try {
            double value = Double.parseDouble(raw);
            if (!Double.isFinite(value)) {
                collector.error(ModelingDiagnosticCodes.NUMBER_INVALID, file, row.rowNumber(),
                        label, holeCode, "有限数值", raw, label + " 必须是有限数值");
                return null;
            }
            return value;
        } catch (NumberFormatException e) {
            collector.error(ModelingDiagnosticCodes.NUMBER_INVALID, file, row.rowNumber(),
                    label, holeCode, "十进制有限数值", raw, label + " 不是合法数值");
            return null;
        }
    }

    // ------------------------------------------------------------------
    // 坐标与层段规则
    // ------------------------------------------------------------------

    private boolean checkEasting(int row, String holeCode, double x, String label,
                                 Collector collector) {
        if (x < ModelingContract.MIN_ZONED_EASTING || x >= ModelingContract.MAX_ZONED_EASTING) {
            collector.error(ModelingDiagnosticCodes.COORDINATE_ZONE_MISMATCH,
                    ModelingContract.LOCATION_FILE, row, label, holeCode,
                    "37,000,000 ≤ x < 38,000,000（CGCS2000 GK 37 带）",
                    ModelingCsv.formatNumber(x),
                    "x 东坐标不在 37 带；请检查带号前缀或坐标轴顺序");
            return false;
        }
        if (x < ModelingContract.MIN_EASTING || x > ModelingContract.MAX_EASTING) {
            collector.error(ModelingDiagnosticCodes.COORDINATE_OUT_OF_RANGE,
                    ModelingContract.LOCATION_FILE, row, label, holeCode,
                    "37,300,000 ≤ x ≤ 37,700,000", ModelingCsv.formatNumber(x),
                    "x 东坐标偏离 37 带中央经线过远，请检查 CRS/单位");
            return false;
        }
        return true;
    }

    private boolean checkRange(int row, String holeCode, String label, String fieldLabel,
                               double value, double min, double max, Collector collector) {
        if (value < min || value > max) {
            collector.error(ModelingDiagnosticCodes.COORDINATE_OUT_OF_RANGE,
                    ModelingContract.LOCATION_FILE, row, label, holeCode,
                    ModelingCsv.formatNumber(min) + " ≤ " + label + " ≤ "
                            + ModelingCsv.formatNumber(max),
                    ModelingCsv.formatNumber(value),
                    fieldLabel + "超出合理范围，请检查 CRS/单位");
            return false;
        }
        return true;
    }

    private void reportCoincidentCoordinates(List<ParsedLocation> locations, Collector collector) {
        Map<String, ParsedLocation> firstByCell = new LinkedHashMap<>();
        for (ParsedLocation location : locations) {
            long cellX = Math.round(location.x() * ModelingContract.COINCIDENT_SCALE);
            long cellY = Math.round(location.y() * ModelingContract.COINCIDENT_SCALE);
            String cell = cellX + ":" + cellY;
            ParsedLocation first = firstByCell.putIfAbsent(cell, location);
            if (first != null) {
                collector.warning(ModelingDiagnosticCodes.COORDINATE_COINCIDENT,
                        ModelingContract.LOCATION_FILE, location.row(), "x/y", location.rawId(),
                        "平面坐标唯一",
                        "与 " + first.rawId() + " 重合（x=" + ModelingCsv.formatNumber(location.x())
                                + ", y=" + ModelingCsv.formatNumber(location.y()) + "）",
                        "两孔平面坐标重合，请确认是否为重复孔");
            }
        }
    }

    private void analyzeIntervals(ParsedLocation location, List<ParsedInterval> intervals,
                                  Collector collector) {
        List<ParsedInterval> sorted = new ArrayList<>(intervals);
        sorted.sort(INTERVAL_ORDER);

        Map<String, ParsedInterval> firstExact = new HashMap<>();
        Map<String, Integer> firstLayerRow = new HashMap<>();
        for (ParsedInterval interval : sorted) {
            if (interval.bottom() - interval.top() <= ModelingContract.DEPTH_EPSILON) {
                collector.warning(ModelingDiagnosticCodes.ZERO_THICKNESS,
                        ModelingContract.STRATA_FILE, interval.row(), "bottom_depth",
                        interval.rawId(),
                        "bottom_depth > top_depth", ModelingCsv.formatNumber(interval.bottom()),
                        "层段厚度为零，建模时按尖灭处理");
            }
            Integer firstLayer = firstLayerRow.putIfAbsent(interval.layerName(), interval.row());
            if (firstLayer != null) {
                collector.warning(ModelingDiagnosticCodes.DUPLICATE_LAYER_NAME,
                        ModelingContract.STRATA_FILE, interval.row(), "layer_name",
                        interval.rawId(), "孔内层名唯一", interval.layerName(),
                        "同名层在孔内重复，首次出现在第 " + firstLayer + " 行");
            }
            String exactKey = interval.layerName() + '\u0000'
                    + Double.doubleToLongBits(interval.top()) + '\u0000'
                    + Double.doubleToLongBits(interval.bottom());
            ParsedInterval previousExact = firstExact.putIfAbsent(exactKey, interval);
            if (previousExact != null) {
                collector.warning(ModelingDiagnosticCodes.DUPLICATE_INTERVAL_ROW,
                        ModelingContract.STRATA_FILE, interval.row(), null, interval.rawId(),
                        "层段行不重复",
                        interval.layerName() + " "
                                + ModelingCsv.formatNumber(interval.top()) + "-"
                                + ModelingCsv.formatNumber(interval.bottom()),
                        "与第 " + previousExact.row() + " 行完全重复");
            }
        }

        ParsedInterval previous = null;
        for (ParsedInterval interval : sorted) {
            if (previous == null) {
                if (interval.top() > ModelingContract.DEPTH_EPSILON) {
                    collector.warning(ModelingDiagnosticCodes.LAYER_GAP,
                            ModelingContract.STRATA_FILE, interval.row(), "top_depth",
                            interval.rawId(), "0", ModelingCsv.formatNumber(interval.top()),
                            "孔口至首层之间缺层");
                }
            } else {
                boolean exactDuplicate = sameInterval(previous, interval);
                if (!exactDuplicate) {
                    if (interval.top() > previous.bottom() + ModelingContract.DEPTH_EPSILON) {
                        collector.warning(ModelingDiagnosticCodes.LAYER_GAP,
                                ModelingContract.STRATA_FILE, interval.row(), "top_depth",
                                interval.rawId(),
                                ModelingCsv.formatNumber(previous.bottom()),
                                ModelingCsv.formatNumber(interval.top()),
                                "层段不连续（缺层/缺段）");
                    } else if (interval.top()
                            < previous.bottom() - ModelingContract.DEPTH_EPSILON) {
                        collector.warning(ModelingDiagnosticCodes.LAYER_OVERLAP,
                                ModelingContract.STRATA_FILE, interval.row(), "top_depth",
                                interval.rawId(),
                                ModelingCsv.formatNumber(previous.bottom()),
                                ModelingCsv.formatNumber(interval.top()),
                                "层段重叠，建模时需确认层序");
                    }
                }
            }
            previous = interval;
        }
    }

    private static boolean sameInterval(ParsedInterval left, ParsedInterval right) {
        return left.layerName().equals(right.layerName())
                && Double.doubleToLongBits(left.top()) == Double.doubleToLongBits(right.top())
                && Double.doubleToLongBits(left.bottom()) == Double.doubleToLongBits(right.bottom());
    }

    // ------------------------------------------------------------------
    // 通用工具
    // ------------------------------------------------------------------

    private static String field(TableRow row, Map<String, Integer> header, String canonical) {
        Integer index = header.get(canonical);
        if (index == null || index >= row.fields().size()) {
            return "";
        }
        return row.fields().get(index).trim();
    }

    /** 诊断里展示原始表头（中文别名时比契约字段名更易读）。 */
    private static String columnLabel(TableData table, Map<String, Integer> header,
                                      String canonical) {
        Integer index = header.get(canonical);
        if (index == null || index >= table.header().size()) {
            return canonical;
        }
        String original = table.header().get(index);
        return original == null || original.isBlank() ? canonical : original.trim();
    }

    private static boolean hasLegacyDepthHeaders(TableData table) {
        for (String cell : table.header()) {
            if (ModelingHeaderAliases.isLegacyDepthHeader(cell)) {
                return true;
            }
        }
        return false;
    }

    /** 与 Python 引擎一致：仅保留 ASCII 字母数字并转大写。 */
    private static String cleanKey(String rawId) {
        StringBuilder builder = new StringBuilder(rawId.length());
        for (int i = 0; i < rawId.length(); i++) {
            char current = rawId.charAt(i);
            if (current >= 'a' && current <= 'z') {
                builder.append(Character.toUpperCase(current));
            } else if ((current >= 'A' && current <= 'Z')
                    || (current >= '0' && current <= '9')) {
                builder.append(current);
            }
        }
        return builder.toString();
    }

    private static boolean hasText(String value) {
        return value != null && !value.trim().isEmpty();
    }

    // ------------------------------------------------------------------
    // 内部记录与诊断收集器
    // ------------------------------------------------------------------

    private record ParsedLocation(
            String rawId, String key, double x, double y, double z, int row) {
    }

    private record ParsedInterval(
            String rawId, String layerName, double top, double bottom, int row) {
    }

    private record RawStrataRow(
            String rawId, String key, String layerName, double first, double second, int row,
            String firstLabel, String secondLabel) {
    }

    private record StrataParseResult(
            Map<String, List<ParsedInterval>> intervalsByKey,
            Map<String, Integer> firstRowByKey,
            Map<String, String> rawIdByKey,
            String sourceDepthDialect) {
    }

    private record SeenLocation(String rawId, int row) {
    }

    private static final class Collector {

        private final int maxDiagnostics;
        private final List<ModelingDiagnostic> diagnostics = new ArrayList<>();
        private int errors;
        private int warnings;
        private boolean truncated;

        private Collector(int maxDiagnostics) {
            this.maxDiagnostics = maxDiagnostics;
        }

        void error(String code, String file, Integer row, String column, String holeCode,
                   String expected, String actual, String message) {
            add(DiagnosticSeverity.ERROR, code, file, row, column, holeCode,
                    expected, actual, message);
        }

        void warning(String code, String file, Integer row, String column, String holeCode,
                     String expected, String actual, String message) {
            add(DiagnosticSeverity.WARNING, code, file, row, column, holeCode,
                    expected, actual, message);
        }

        private void add(DiagnosticSeverity severity, String code, String file, Integer row,
                         String column, String holeCode, String expected, String actual,
                         String message) {
            if (severity == DiagnosticSeverity.ERROR) {
                errors++;
            } else {
                warnings++;
            }
            if (diagnostics.size() < maxDiagnostics) {
                diagnostics.add(new ModelingDiagnostic(severity, code, file, row, column,
                        holeCode, expected, actual, message));
            } else {
                truncated = true;
            }
        }

        boolean hasErrors() {
            return errors > 0;
        }

        int errorCount() {
            return errors;
        }

        int warningCount() {
            return warnings;
        }

        boolean isTruncated() {
            return truncated;
        }

        List<ModelingDiagnostic> diagnostics() {
            return List.copyOf(diagnostics);
        }

        ModelingValidation result(Optional<NormalizedTables> tables) {
            return new ModelingValidation(List.copyOf(diagnostics), errors, warnings,
                    truncated, tables);
        }
    }
}
