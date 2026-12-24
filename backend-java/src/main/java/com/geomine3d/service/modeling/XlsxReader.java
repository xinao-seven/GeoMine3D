package com.geomine3d.service.modeling;

import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamConstants;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipException;
import java.util.zip.ZipFile;

/**
 * 最小 OOXML .xlsx 读取器（M01）。
 *
 * <p>只读取建模双表需要的部分：工作簿清单、关系、共享字符串和第一个
 * “表头包含全部必填列”的工作表。兼容：</p>
 * <ul>
 *   <li>共享字符串（{@code t="s"}）与内联字符串（{@code t="inlineStr"}）；</li>
 *   <li>数值/布尔/公式缓存值/错误值单元格；</li>
 *   <li>标题行在表头之上、数据前有多个工作表（封面页）；</li>
 *   <li>稀疏单元格与缺失的 {@code r} 属性（按上一列/上一行递增）。</li>
 * </ul>
 *
 * <p>安全边界：只按已知路径读取 ZIP 条目，不解析 DTD/外部实体；限制条目数、
 * 解压总量、工作表数、共享字符串数与单元格文本长度，避免 ZIP 炸弹和超大 XML。
 * 单元格行号使用 Excel 物理行号，诊断与 CSV 的物理行号语义一致。</p>
 */
final class XlsxReader {

    private static final String CONTENT_TYPES = "[Content_Types].xml";
    private static final String WORKBOOK = "xl/workbook.xml";
    private static final String WORKBOOK_RELS = "xl/_rels/workbook.xml.rels";
    private static final String SHARED_STRINGS = "xl/sharedStrings.xml";
    private static final String MACRO_PART = "xl/vbaProject.bin";
    private static final String ENCRYPTION_INFO = "EncryptionInfo";
    private static final String ENCRYPTED_PACKAGE = "EncryptedPackage";

    private static final int MAX_ZIP_ENTRIES = 5_000;
    private static final int MAX_SHEETS = 100;
    /** 表头允许出现在前 10 个非空行内（兼容标题行/说明行）。 */
    private static final int MAX_HEADER_SCAN_ROWS = 10;
    private static final int MAX_SHARED_STRINGS = 1_000_000;
    /** Excel 单元格文本上限 32,767 字符；留一倍余量用于防御异常文件。 */
    private static final int MAX_CELL_TEXT = 65_535;
    /** Excel 行列硬上限，防止异常单元格引用导致超大数组分配。 */
    private static final int MAX_EXCEL_COLUMNS = 16_384;
    private static final int MAX_EXCEL_ROWS = 1_048_576;

    private XlsxReader() {
    }

    static TableData read(byte[] bytes, List<String> requiredColumns, int maxRows,
                          long maxUncompressedBytes) {
        Path temp = null;
        try {
            temp = Files.createTempFile("geomine3d-xlsx-", ".xlsx");
            Files.write(temp, bytes);
            try (ZipFile zip = new ZipFile(temp.toFile())) {
                return read(zip, requiredColumns, maxRows, new Budget(maxUncompressedBytes));
            }
        } catch (ZipException e) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_INVALID,
                    null, "不是有效的 .xlsx/ZIP 文件：" + e.getMessage());
        } catch (IOException e) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_INVALID,
                    null, "读取 .xlsx 失败：" + e.getMessage());
        } finally {
            if (temp != null) {
                try {
                    Files.deleteIfExists(temp);
                } catch (IOException ignored) {
                    // 临时文件清理失败不影响业务
                }
            }
        }
    }

    private static TableData read(ZipFile zip, List<String> requiredColumns, int maxRows,
                                  Budget budget) throws IOException {
        if (zip.size() > MAX_ZIP_ENTRIES) {
            throw tooLarge("ZIP 条目数超过上限 " + MAX_ZIP_ENTRIES);
        }
        if (zip.getEntry(CONTENT_TYPES) == null) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_INVALID, null,
                    "缺少 [Content_Types].xml，不是有效的 Excel 工作簿");
        }
        if (zip.getEntry(MACRO_PART) != null) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_MACRO_UNSUPPORTED,
                    null, "工作簿包含 VBA 宏（xl/vbaProject.bin），M01 只接收无宏 .xlsx");
        }
        if (zip.getEntry(ENCRYPTION_INFO) != null || zip.getEntry(ENCRYPTED_PACKAGE) != null) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLS_FORMAT_UNSUPPORTED,
                    null, "工作簿已加密；请另存为未加密的 .xlsx");
        }

        byte[] workbookXml = readEntry(zip, WORKBOOK, budget);
        if (workbookXml == null) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_PART_MISSING,
                    null, "工作簿缺少 xl/workbook.xml");
        }
        Map<String, String> relationships = readRelationships(zip, budget);
        List<SheetRef> sheets = readWorkbookSheets(workbookXml, relationships);
        if (sheets.isEmpty()) {
            sheets = discoverWorksheetEntries(zip);
        }
        if (sheets.isEmpty()) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_SHEET_MISSING,
                    null, "工作簿没有工作表");
        }

        List<String> sharedStrings = readSharedStrings(zip, budget);
        TableData fallback = null;
        int missingSheets = 0;
        int limit = Math.min(sheets.size(), MAX_SHEETS);
        for (int index = 0; index < limit; index++) {
            SheetRef sheet = sheets.get(index);
            byte[] sheetXml = readEntry(zip, sheet.entryName(), budget);
            if (sheetXml == null) {
                missingSheets++;
                continue;
            }
            SheetTable parsed = parseSheet(sheetXml, sharedStrings, requiredColumns, maxRows);
            if (parsed.matched()) {
                return parsed.table();
            }
            if (fallback == null) {
                fallback = parsed.table();
            }
        }
        if (missingSheets == limit) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_PART_MISSING,
                    null, "工作簿的工作表 XML 均缺失");
        }
        // 没有任何工作表同时具备全部必填列：返回最佳候选表头，
        // 由统一校验器报告 COLUMN_MISSING，前端仍能定位到 Excel 行号。
        return fallback == null ? new TableData(1, List.of(), List.of()) : fallback;
    }

    // ------------------------------------------------------------------
    // 工作簿、关系、共享字符串
    // ------------------------------------------------------------------

    private static Map<String, String> readRelationships(ZipFile zip, Budget budget)
            throws IOException {
        Map<String, String> relationships = new HashMap<>();
        byte[] xml = readEntry(zip, WORKBOOK_RELS, budget);
        if (xml == null) {
            return relationships;
        }
        XMLStreamReader reader = null;
        try {
            reader = xmlReader(xml);
            while (reader.hasNext()) {
                int event = reader.next();
                if (event == XMLStreamConstants.START_ELEMENT
                        && "Relationship".equals(reader.getLocalName())) {
                    String id = reader.getAttributeValue(null, "Id");
                    String target = reader.getAttributeValue(null, "Target");
                    String mode = reader.getAttributeValue(null, "TargetMode");
                    if (id != null && target != null
                            && !"External".equalsIgnoreCase(mode)) {
                        relationships.put(id, target);
                    }
                }
            }
            return relationships;
        } catch (XMLStreamException e) {
            throw xmlInvalid("xl/_rels/workbook.xml.rels", e);
        } finally {
            closeQuietly(reader);
        }
    }

    private static List<SheetRef> readWorkbookSheets(byte[] workbookXml,
                                                     Map<String, String> relationships) {
        List<SheetRef> sheets = new ArrayList<>();
        XMLStreamReader reader = null;
        try {
            reader = xmlReader(workbookXml);
            while (reader.hasNext()) {
                int event = reader.next();
                if (event == XMLStreamConstants.START_ELEMENT
                        && "sheet".equals(reader.getLocalName())) {
                    int index = sheets.size() + 1;
                    String name = reader.getAttributeValue(null, "name");
                    String relationshipId = relationshipId(reader);
                    String target = relationshipId == null ? null : relationships.get(relationshipId);
                    sheets.add(new SheetRef(name == null ? "Sheet" + index : name,
                            resolveEntry(target, index)));
                    if (sheets.size() >= MAX_SHEETS) {
                        break;
                    }
                }
            }
            return sheets;
        } catch (XMLStreamException e) {
            throw xmlInvalid("xl/workbook.xml", e);
        } finally {
            closeQuietly(reader);
        }
    }

    /** 读取 {@code r:id}（关系命名空间下的 id 属性）。 */
    private static String relationshipId(XMLStreamReader reader) {
        for (int i = 0; i < reader.getAttributeCount(); i++) {
            String local = reader.getAttributeLocalName(i);
            String namespace = reader.getAttributeNamespace(i);
            if ("id".equals(local) && namespace != null
                    && namespace.contains("relationships")) {
                return reader.getAttributeValue(i);
            }
        }
        return null;
    }

    /**
     * 工作表关系目标是相对 {@code xl/workbook.xml} 的路径；也兼容以
     * {@code /xl/} 开头的绝对路径。拒绝越出包根的 {@code ..}。
     */
    private static String resolveEntry(String target, int sheetNumber) {
        if (target == null || target.isBlank()) {
            return "xl/worksheets/sheet" + sheetNumber + ".xml";
        }
        String path = target.trim().replace('\\', '/');
        if (path.startsWith("/")) {
            path = path.substring(1);
        } else if (!path.startsWith("xl/")) {
            path = "xl/" + path;
        }
        List<String> segments = new ArrayList<>();
        for (String segment : path.split("/")) {
            if (segment.isEmpty() || ".".equals(segment)) {
                continue;
            }
            if ("..".equals(segment)) {
                if (segments.isEmpty()) {
                    throw new TableReadException(null, ModelingDiagnosticCodes.XLSX_INVALID,
                            null, "工作表路径越界：" + target);
                }
                segments.remove(segments.size() - 1);
            } else {
                segments.add(segment);
            }
        }
        return String.join("/", segments);
    }

    /** 工作簿缺少关系文件时，按标准目录发现工作表 XML。 */
    private static List<SheetRef> discoverWorksheetEntries(ZipFile zip) {
        List<String> names = new ArrayList<>();
        var entries = zip.entries();
        while (entries.hasMoreElements()) {
            ZipEntry entry = entries.nextElement();
            String name = entry.getName();
            if (!entry.isDirectory() && name.startsWith("xl/worksheets/")
                    && name.endsWith(".xml") && !name.contains("..")) {
                names.add(name);
            }
        }
        names.sort(Comparator.naturalOrder());
        List<SheetRef> sheets = new ArrayList<>();
        for (int i = 0; i < names.size() && i < MAX_SHEETS; i++) {
            sheets.add(new SheetRef("Sheet" + (i + 1), names.get(i)));
        }
        return sheets;
    }

    private static List<String> readSharedStrings(ZipFile zip, Budget budget) throws IOException {
        byte[] xml = readEntry(zip, SHARED_STRINGS, budget);
        if (xml == null) {
            return List.of();
        }
        List<String> strings = new ArrayList<>();
        XMLStreamReader reader = null;
        try {
            reader = xmlReader(xml);
            boolean inSharedItem = false;
            boolean inPhonetic = false;
            StringBuilder current = null;
            while (reader.hasNext()) {
                int event = reader.next();
                if (event == XMLStreamConstants.START_ELEMENT) {
                    String local = reader.getLocalName();
                    if ("si".equals(local)) {
                        inSharedItem = true;
                        current = new StringBuilder();
                    } else if ("rPh".equals(local)) {
                        inPhonetic = true;
                    } else if ("t".equals(local) && inSharedItem && !inPhonetic) {
                        current.append(reader.getElementText());
                        if (current.length() > MAX_CELL_TEXT) {
                            throw tooLarge("共享字符串超过单元格文本上限");
                        }
                    }
                } else if (event == XMLStreamConstants.END_ELEMENT) {
                    String local = reader.getLocalName();
                    if ("rPh".equals(local)) {
                        inPhonetic = false;
                    } else if ("si".equals(local)) {
                        strings.add(current == null ? "" : current.toString());
                        inSharedItem = false;
                        current = null;
                        if (strings.size() > MAX_SHARED_STRINGS) {
                            throw tooLarge("共享字符串数量超过上限 " + MAX_SHARED_STRINGS);
                        }
                    }
                }
            }
            return strings;
        } catch (XMLStreamException e) {
            throw xmlInvalid("xl/sharedStrings.xml", e);
        } finally {
            closeQuietly(reader);
        }
    }

    // ------------------------------------------------------------------
    // 工作表与单元格
    // ------------------------------------------------------------------

    /**
     * 在一个工作表内寻找“包含全部必填列”的表头行，并收集其后的数据行。
     *
     * <p>表头最多在前 {@value #MAX_HEADER_SCAN_ROWS} 个非空行内；找不到时返回
     * 命中列数最多的候选行（不带数据），让统一校验器给出缺列诊断。</p>
     */
    private static SheetTable parseSheet(byte[] sheetXml, List<String> sharedStrings,
                                         List<String> requiredColumns, int maxRows) {
        List<TableRow> preamble = new ArrayList<>();
        TableRow header = null;
        List<TableRow> data = new ArrayList<>();
        TableRow bestFallback = null;
        int bestScore = -1;
        int lastRowNumber = 0;
        XMLStreamReader reader = null;
        try {
            reader = xmlReader(sheetXml);
            while (reader.hasNext()) {
                int event = reader.next();
                if (event != XMLStreamConstants.START_ELEMENT
                        || !"row".equals(reader.getLocalName())) {
                    continue;
                }
                RowRead rowRead = readRow(reader, sharedStrings, lastRowNumber);
                lastRowNumber = rowRead.row().rowNumber();
                TableRow row = rowRead.row();
                if (row.fields().stream().allMatch(String::isEmpty)) {
                    continue;
                }
                if (header == null) {
                    preamble.add(row);
                    TableRow candidate = selectHeader(preamble, requiredColumns);
                    if (candidate != null) {
                        header = candidate;
                    } else {
                        int score = score(row, requiredColumns);
                        if (score > bestScore) {
                            bestScore = score;
                            bestFallback = row;
                        }
                        if (preamble.size() >= MAX_HEADER_SCAN_ROWS) {
                            break;
                        }
                    }
                } else {
                    data.add(row);
                    // 多读一行用于触发统一校验器的 ROW_LIMIT_EXCEEDED
                    if (data.size() > maxRows) {
                        break;
                    }
                }
            }
        } catch (XMLStreamException e) {
            throw xmlInvalid("工作表", e);
        } finally {
            closeQuietly(reader);
        }

        if (header == null) {
            TableRow fallback = bestFallback != null ? bestFallback
                    : (preamble.isEmpty() ? null : preamble.get(0));
            if (fallback == null) {
                return new SheetTable(new TableData(1, List.of(), List.of()), false);
            }
            return new SheetTable(new TableData(fallback.rowNumber(), fallback.fields(),
                    List.of()), false);
        }
        return new SheetTable(new TableData(header.rowNumber(), header.fields(), data), true);
    }

    private static TableRow selectHeader(List<TableRow> preamble, List<String> requiredColumns) {
        for (TableRow row : preamble) {
            if (score(row, requiredColumns) == requiredColumns.size()) {
                return row;
            }
        }
        return null;
    }

    private static int score(TableRow row, List<String> requiredColumns) {
        Set<String> present = new HashSet<>(ModelingHeaderAliases.canonicalRow(row.fields()));
        int score = 0;
        for (String required : requiredColumns) {
            if (present.contains(required)) {
                score++;
            }
        }
        return score;
    }

    /** 读取一个 {@code <row>}，返回行号与按列索引补齐的字段。 */
    private static RowRead readRow(XMLStreamReader reader, List<String> sharedStrings,
                                   int lastRowNumber) throws XMLStreamException {
        int rowNumber = parseRowNumber(reader.getAttributeValue(null, "r"), lastRowNumber);
        TreeMap<Integer, String> cells = new TreeMap<>();
        int lastColumn = -1;
        while (reader.hasNext()) {
            int event = reader.next();
            if (event == XMLStreamConstants.START_ELEMENT
                    && "c".equals(reader.getLocalName())) {
                CellRead cell = readCell(reader, sharedStrings, rowNumber, lastColumn);
                if (cell != null && cell.value() != null && !cell.value().isEmpty()) {
                    cells.put(cell.column(), cell.value());
                    lastColumn = Math.max(lastColumn, cell.column());
                } else if (cell != null) {
                    lastColumn = Math.max(lastColumn, cell.column());
                }
            } else if (event == XMLStreamConstants.END_ELEMENT
                    && "row".equals(reader.getLocalName())) {
                break;
            }
        }
        List<String> fields = new ArrayList<>(lastColumn + 1);
        for (int i = 0; i <= lastColumn; i++) {
            fields.add(cells.getOrDefault(i, ""));
        }
        return new RowRead(new TableRow(rowNumber, fields), lastColumn);
    }

    /** 读取一个 {@code <c>} 单元格，解析共享字符串/内联字符串/数值等类型。 */
    private static CellRead readCell(XMLStreamReader reader, List<String> sharedStrings,
                                     int rowNumber, int lastColumn) throws XMLStreamException {
        String reference = reader.getAttributeValue(null, "r");
        int column = reference == null ? lastColumn + 1 : columnIndex(reference, rowNumber);
        String type = reader.getAttributeValue(null, "t");
        String rawValue = null;
        StringBuilder inline = null;
        boolean inInlineString = false;
        while (reader.hasNext()) {
            int event = reader.next();
            if (event == XMLStreamConstants.START_ELEMENT) {
                String local = reader.getLocalName();
                if ("v".equals(local)) {
                    rawValue = reader.getElementText();
                } else if ("is".equals(local)) {
                    inInlineString = true;
                    inline = new StringBuilder();
                } else if ("t".equals(local) && inInlineString) {
                    inline.append(reader.getElementText());
                }
            } else if (event == XMLStreamConstants.END_ELEMENT) {
                String local = reader.getLocalName();
                if ("is".equals(local)) {
                    inInlineString = false;
                } else if ("c".equals(local)) {
                    break;
                }
            }
        }
        String value = resolveCell(type, rawValue, inline, sharedStrings, rowNumber, column);
        if (value != null && value.length() > MAX_CELL_TEXT) {
            throw tooLarge("单元格文本超过上限：" + cellLabel(column) + rowNumber);
        }
        return new CellRead(column, value);
    }

    private static String resolveCell(String type, String rawValue, StringBuilder inline,
                                      List<String> sharedStrings, int rowNumber, int column) {
        if ("inlineStr".equals(type)) {
            return inline == null ? null : inline.toString();
        }
        if (rawValue == null) {
            return null;
        }
        if ("s".equals(type)) {
            // 共享字符串索引
            int index;
            try {
                index = Integer.parseInt(rawValue.trim());
            } catch (NumberFormatException e) {
                throw new TableReadException(rowNumber, ModelingDiagnosticCodes.XLSX_INVALID,
                        cellLabel(column), "共享字符串索引不是整数：" + rawValue);
            }
            if (index < 0 || index >= sharedStrings.size()) {
                throw new TableReadException(rowNumber, ModelingDiagnosticCodes.XLSX_INVALID,
                        cellLabel(column), "共享字符串索引越界：" + index);
            }
            return sharedStrings.get(index);
        }
        if ("b".equals(type)) {
            return "1".equals(rawValue.trim()) ? "TRUE" : "FALSE";
        }
        // str（公式字符串）、e（错误值）、d（ISO 日期）与普通数值都保留文本，
        // 由统一校验器按字段类型解析；数值单元格不在这里转 double。
        return rawValue;
    }

    private static int columnIndex(String reference, int rowNumber) {
        int column = 0;
        int index = 0;
        while (index < reference.length()) {
            char current = Character.toUpperCase(reference.charAt(index));
            if (current < 'A' || current > 'Z') {
                break;
            }
            column = column * 26 + (current - 'A' + 1);
            index++;
        }
        if (index == 0) {
            throw new TableReadException(rowNumber, ModelingDiagnosticCodes.XLSX_INVALID,
                    reference, "无效的单元格引用：" + reference);
        }
        if (column > MAX_EXCEL_COLUMNS) {
            throw new TableReadException(rowNumber, ModelingDiagnosticCodes.XLSX_INVALID,
                    reference, "单元格列号超出 Excel 上限：" + reference);
        }
        return column - 1;
    }

    private static int parseRowNumber(String raw, int lastRowNumber) {
        int rowNumber = lastRowNumber + 1;
        if (raw != null) {
            try {
                int parsed = Integer.parseInt(raw.trim());
                if (parsed > 0) {
                    rowNumber = parsed;
                }
            } catch (NumberFormatException ignored) {
                // 回退到上一行 + 1
            }
        }
        if (rowNumber > MAX_EXCEL_ROWS) {
            throw new TableReadException(rowNumber, ModelingDiagnosticCodes.XLSX_INVALID,
                    null, "Excel 行号超出上限：" + rowNumber);
        }
        return rowNumber;
    }

    private static String cellLabel(int column) {
        StringBuilder builder = new StringBuilder();
        int value = column + 1;
        while (value > 0) {
            int remainder = (value - 1) % 26;
            builder.insert(0, (char) ('A' + remainder));
            value = (value - 1) / 26;
        }
        return builder.toString();
    }

    // ------------------------------------------------------------------
    // ZIP 与 XML 工具
    // ------------------------------------------------------------------

    private static byte[] readEntry(ZipFile zip, String name, Budget budget) throws IOException {
        ZipEntry entry = zip.getEntry(name);
        if (entry == null || entry.isDirectory()) {
            return null;
        }
        try (InputStream input = zip.getInputStream(entry)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) {
                if (output.size() + read > (64L << 20)
                        || output.size() + read > Math.max(1L << 20, 250L * entry.getCompressedSize())) {
                    throw tooLarge("工作簿单项或压缩比超限");
                }
                budget.consume(read);
                output.write(buffer, 0, read);
            }
            return output.toByteArray();
        }
    }

    private static XMLStreamReader xmlReader(byte[] xml) throws XMLStreamException {
        XMLInputFactory factory = XMLInputFactory.newFactory();
        setPropertyIfSupported(factory, XMLInputFactory.SUPPORT_DTD, Boolean.FALSE);
        setPropertyIfSupported(factory, XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES,
                Boolean.FALSE);
        setPropertyIfSupported(factory, XMLInputFactory.IS_REPLACING_ENTITY_REFERENCES,
                Boolean.FALSE);
        setPropertyIfSupported(factory, XMLInputFactory.IS_COALESCING, Boolean.TRUE);
        return factory.createXMLStreamReader(new ByteArrayInputStream(xml));
    }

    private static void setPropertyIfSupported(XMLInputFactory factory, String name, Object value) {
        try {
            factory.setProperty(name, value);
        } catch (IllegalArgumentException ignored) {
            // 个别 StAX 实现不支持该属性；DTD/外部实体默认即关闭
        }
    }

    private static void closeQuietly(XMLStreamReader reader) {
        if (reader != null) {
            try {
                reader.close();
            } catch (XMLStreamException ignored) {
                // 关闭失败不影响已解析结果
            }
        }
    }

    private static TableReadException xmlInvalid(String part, XMLStreamException cause) {
        return new TableReadException(null, ModelingDiagnosticCodes.XLSX_XML_INVALID,
                null, part + " XML 解析失败：" + cause.getMessage());
    }

    private static TableReadException tooLarge(String message) {
        return new TableReadException(null, ModelingDiagnosticCodes.XLSX_TOO_LARGE,
                null, message);
    }

    // ------------------------------------------------------------------
    // 内部记录
    // ------------------------------------------------------------------

    private record SheetRef(String name, String entryName) {
    }

    private record SheetTable(TableData table, boolean matched) {
    }

    private record RowRead(TableRow row, int lastColumn) {
    }

    private record CellRead(int column, String value) {
    }

    /** 解压总量预算，跨所有读取的 ZIP 条目累计。 */
    private static final class Budget {

        private long remaining;

        private Budget(long remaining) {
            this.remaining = remaining;
        }

        private void consume(int bytes) {
            remaining -= bytes;
            if (remaining < 0) {
                throw tooLarge("解压后总大小超过上限");
            }
        }
    }
}
