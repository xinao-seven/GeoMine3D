package com.geomine3d.service.modeling;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * M01 XLSX 支持测试。
 *
 * <p>覆盖真实“标准建模表”风格（中文表头 + 深度=层底/厚度=层厚）、契约表头、
 * 共享字符串/内联字符串、标题行下移、多工作表选表、Excel 行号诊断，以及
 * 缺列/重复/非数/坏包/缺部件/宏/旧 .xls/空表/解压超限等错误注入。</p>
 */
class ModelingXlsxTest {

    private final ModelingInputValidator validator = new ModelingInputValidator();

    private static final byte[] VALID_LOCATION = XlsxFixtures.workbook(
            XlsxFixtures.sheet("位置", List.of(
                    List.of("borehole_id", "x", "y", "z"),
                    List.of("J001", "37433100.36", "4295134.08", "1251.20"))));

    private static final byte[] VALID_STRATA = XlsxFixtures.workbook(
            XlsxFixtures.sheet("层段", List.of(
                    List.of("borehole_id", "layer_name", "top_depth", "bottom_depth"),
                    List.of("J001", "风积砂", "0", "10"),
                    List.of("J001", "土层", "10", "20"))));

    @Test
    void chineseHeadersAndBottomThicknessAreConvertedToCanonicalTables() {
        ModelingValidation result = validator.validate(
                resource("modeling/xlsx/location.xlsx"),
                resource("modeling/xlsx/strata.xlsx"));

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.errorCount()).isZero();
        // 1 条方言推断告警 + 3 条终孔深派生告警
        assertThat(result.warningCount()).isEqualTo(4);
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .contains(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED,
                        ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED);

        NormalizedTables tables = result.tables().orElseThrow();
        assertThat(tables.summary().depthConvention())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION);
        assertThat(tables.summary().sourceDepthDialect())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION_BOTTOM_THICKNESS);
        assertThat(tables.summary().locationRowCount()).isEqualTo(3);
        assertThat(tables.summary().strataRowCount()).isEqualTo(24);
        assertThat(tables.summary().holeCount()).isEqualTo(3);
        assertThat(tables.summary().segmentCount()).isEqualTo(24);
        assertThat(tables.summary().excludedHoleCount()).isZero();

        assertThat(tables.locationCsv()).isEqualTo("""
                borehole_id,x,y,z
                X1004,37425212.825,4297108.064,1180.765
                X301,37425117.08,4298102.69,1197.96
                X302,37425091.57,4299115.553,1196.515
                """);
        assertThat(tables.strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                X1004,风积砂,0,14
                X1004,土层,14,37.5
                X1004,中部砂岩层,37.5,74.5
                X1004,煤3-1,74.5,77.5
                X1004,下部砂岩层（一）,77.5,83.52
                X1004,下部砂岩层一上段,83.52,105.82
                X1004,下部砂岩层（二）,105.82,115.7
                X301,风积砂,0,7.5
                X301,土层,7.5,32.18
                X301,上部砂岩层,32.18,62.4
                X301,砂泥混合一层,62.4,83.3
                X301,中部砂岩层,83.3,91.73
                X301,煤层顶板岩层,91.73,92.68
                X301,煤3-1,92.68,95.48
                X301,下部砂岩层（一）,95.48,97.88
                X301,下部砂岩层一上段,97.88,98.68
                X301,下部砂岩层（二）,98.68,135.84
                X302,风积砂,0,4.2
                X302,土层,4.2,30
                X302,上部砂岩层,30,66.1
                X302,砂泥混合一层,66.1,67.8
                X302,中部砂岩层,67.8,96.7
                X302,煤3-1,96.7,99.7
                X302,下部砂岩层（二）,99.7,124.4
                """);

        Map<String, Double> depths = tables.summary().totalDepths().stream()
                .collect(java.util.stream.Collectors.toMap(
                        ModelingSummary.BoreholeTotalDepth::boreholeId,
                        ModelingSummary.BoreholeTotalDepth::totalDepthM));
        assertThat(depths)
                .containsEntry("X1004", 115.7d)
                .containsEntry("X301", 135.84d)
                .containsEntry("X302", 124.4d);

        // 方言告警定位到层段表实际表头行（“标准建模表”第 1 行）
        assertThat(result.warnings())
                .filteredOn(warning -> warning.code()
                        .equals(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED))
                .singleElement()
                .satisfies(warning -> {
                    assertThat(warning.file()).isEqualTo(ModelingContract.STRATA_FILE);
                    assertThat(warning.row()).isEqualTo(1);
                    assertThat(warning.actual()).contains("bottom_thickness");
                });
    }

    @Test
    void contractHeadersProduceTheSameCanonicalTablesWithoutDialectWarning() {
        ModelingValidation chinese = validator.validate(
                resource("modeling/xlsx/location.xlsx"),
                resource("modeling/xlsx/strata.xlsx"));
        ModelingValidation contract = validator.validate(
                resource("modeling/xlsx/location_contract.xlsx"),
                resource("modeling/xlsx/strata_contract.xlsx"));

        assertThat(contract.hasErrors()).isFalse();
        assertThat(contract.warningCount()).isEqualTo(3);
        assertThat(contract.warnings()).extracting(ModelingDiagnostic::code)
                .doesNotContain(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED)
                .containsOnly(ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED);
        assertThat(contract.tables().orElseThrow().summary().sourceDepthDialect())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION);

        // 两种表头/方言的规范输出必须完全一致
        assertThat(contract.tables().orElseThrow().locationCsv())
                .isEqualTo(chinese.tables().orElseThrow().locationCsv());
        assertThat(contract.tables().orElseThrow().strataCsv())
                .isEqualTo(chinese.tables().orElseThrow().strataCsv());
    }

    @Test
    void sharedStringsAndChineseAliasesAreReadable() {
        byte[] location = XlsxFixtures.workbookWithSharedStrings(
                XlsxFixtures.sheet("孔口", List.of(
                        List.of("钻孔名称", "y", "x", "z"),
                        List.of("J001", "4295134.08", "37433100.36", "1251.2"))));

        ModelingValidation result = validator.validate(location, VALID_STRATA);

        assertThat(result.hasErrors()).isFalse();
        NormalizedBorehole hole = result.tables().orElseThrow().boreholes().get(0);
        assertThat(hole.boreholeId()).isEqualTo("J001");
        assertThat(hole.x()).isEqualTo(37433100.36d);
        assertThat(hole.y()).isEqualTo(4295134.08d);
    }

    @Test
    void titleRowsMultipleSheetsAndExcelRowNumbersAreUsed() {
        byte[] location = XlsxFixtures.workbook(
                XlsxFixtures.sheet("封面", List.of(
                        List.of("钻孔位置表（脱敏样例）"),
                        List.of("本页不是数据"))),
                XlsxFixtures.sheet("孔口", List.of(
                        List.of("钻孔位置表"),
                        List.of("钻孔名称", "y", "x", "z"),
                        List.of("J001", "4295134.08", "37433100.36", "1251.20"),
                        List.of("J001", "4296741.52", "37428561.47", "1190.57"),
                        List.of("J002", "4296742.52", "37428562.47", "1191.57"))));
        byte[] strata = XlsxFixtures.workbook(
                XlsxFixtures.sheet("标准建模表", List.of(
                        List.of("钻孔名称", "地层名称", "深度", "厚度"),
                        List.of("J001", "风积砂", "10", "10"),
                        List.of("J001", "土层", "20", "10"),
                        List.of("J002", "风积砂", "10", "10"),
                        List.of("J002", "土层", "20", "10"))));

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.DUPLICATE_BOREHOLE_ID);
            // 表头在第 2 行，第一条 J001 在第 3 行，重复行在第 4 行
            assertThat(error.row()).isEqualTo(4);
        });
    }

    @Test
    void missingColumnInXlsxUsesExcelHeaderRow() {
        byte[] location = XlsxFixtures.workbook(
                XlsxFixtures.sheet("孔口", List.of(
                        List.of("钻孔位置表"),
                        List.of("borehole_id", "x", "y"),
                        List.of("J001", "37433100.36", "4295134.08"))));

        ModelingValidation result = validator.validate(location, VALID_STRATA);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.COLUMN_MISSING);
            assertThat(error.row()).isEqualTo(2);
            assertThat(error.column()).isEqualTo("z");
        });
    }

    @Test
    void nonNumericCellUsesExcelRowNumber() {
        byte[] location = XlsxFixtures.workbook(
                XlsxFixtures.sheet("孔口", List.of(
                        List.of("borehole_id", "x", "y", "z"),
                        List.of("J001", "abc", "4295134.08", "1251.2"))));

        ModelingValidation result = validator.validate(location, VALID_STRATA);

        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.NUMBER_INVALID);
            assertThat(error.row()).isEqualTo(2);
            assertThat(error.column()).isEqualTo("x");
            assertThat(error.actual()).isEqualTo("abc");
        });
    }

    @Test
    void corruptAndIncompleteWorkbooksAreRejected() {
        ModelingValidation corrupt = validator.validate(XlsxFixtures.corruptZip(), VALID_STRATA);
        assertThat(corrupt.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLSX_INVALID));

        byte[] noWorkbook = XlsxFixtures.rawZip(Map.of(
                "[Content_Types].xml", XlsxFixtures.CONTENT_TYPES.formatted("")
                        .getBytes(StandardCharsets.UTF_8)));
        ModelingValidation missing = validator.validate(noWorkbook, VALID_STRATA);
        assertThat(missing.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLSX_PART_MISSING));

        byte[] noContentTypes = XlsxFixtures.rawZip(Map.of(
                "xl/workbook.xml", "<workbook/>".getBytes(StandardCharsets.UTF_8)));
        ModelingValidation invalid = validator.validate(noContentTypes, VALID_STRATA);
        assertThat(invalid.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLSX_INVALID));
    }

    @Test
    void macroAndOle2WorkbooksAreRejected() {
        byte[] macro = XlsxFixtures.workbookWithMacro(
                XlsxFixtures.sheet("位置", List.of(
                        List.of("borehole_id", "x", "y", "z"),
                        List.of("J001", "37433100.36", "4295134.08", "1251.2"))));
        ModelingValidation macroResult = validator.validate(macro, VALID_STRATA);
        assertThat(macroResult.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLSX_MACRO_UNSUPPORTED));

        ModelingValidation ole2 = validator.validate(XlsxFixtures.ole2(), VALID_STRATA);
        assertThat(ole2.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLS_FORMAT_UNSUPPORTED));
    }

    @Test
    void emptySheetIsBlockingWithHeaderDiagnostic() {
        byte[] location = XlsxFixtures.workbook(
                XlsxFixtures.sheet("空表", List.of()));

        ModelingValidation result = validator.validate(location, VALID_STRATA);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.COLUMN_MISSING));
    }

    @Test
    void uncompressedSizeLimitIsEnforced() {
        ModelingInputValidator small = new ModelingInputValidator(
                new ModelingInputLimits(100, 100, 1_000_000, 2_000, 500));

        ModelingValidation result = small.validate(
                resource("modeling/xlsx/location.xlsx"), VALID_STRATA);

        assertThat(result.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.XLSX_TOO_LARGE));
    }

    @Test
    void invalidBottomThicknessConversionIsBlocking() {
        byte[] strata = XlsxFixtures.workbook(
                XlsxFixtures.sheet("标准建模表", List.of(
                        List.of("钻孔名称", "地层名称", "深度", "厚度"),
                        List.of("J001", "风积砂", "10", "5"),
                        List.of("J001", "土层", "8", "10"))));

        ModelingValidation result = validator.validate(VALID_LOCATION, strata);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.DEPTH_ORDER_INVALID);
            assertThat(error.row()).isEqualTo(3);
            assertThat(error.message()).contains("层厚大于层底深度");
        });
        // 第一行 10/5 推断为 bottom_thickness，转换后为 5-10
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .contains(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED);
    }

    @Test
    void roundedThicknessDerivingTinyNegativeTopIsClampedWithWarning() {
        // V02 真机样例：J002 首层 depth=13.26999999999998，厚度四舍五入到 6 位后
        // 派生 top=-1.9539925233402755E-14。M01 必须钳制为 0 并告警，不能拒绝导入。
        byte[] strata = XlsxFixtures.workbook(
                XlsxFixtures.sheet("标准建模表", List.of(
                        List.of("钻孔名称", "地层名称", "深度", "厚度"),
                        List.of("J001", "风积砂", "13.26999999999998", "13.27"),
                        List.of("J001", "土层", "56.3900000000001", "43.12000000000012"))));

        ModelingValidation result = validator.validate(VALID_LOCATION, strata);

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.warnings()).anySatisfy(warning -> {
            assertThat(warning.code()).isEqualTo(ModelingDiagnosticCodes.DEPTH_ROUNDING_CLAMPED);
            assertThat(warning.row()).isEqualTo(2);
            assertThat(warning.expected()).isEqualTo("0");
            assertThat(warning.actual()).isEqualTo("-1.9539925233402755E-14");
        });
        assertThat(result.tables().orElseThrow().strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂,0,13.27
                J001,土层,13.27,56.39
                """);
    }

    @Test
    void standardLayerNameAndExplicitDepthAliasesAreSupported() {
        byte[] strata = XlsxFixtures.workbook(
                XlsxFixtures.sheet("分层", List.of(
                        List.of("钻孔名称", "标准层名称", "层顶深度", "层底深度"),
                        List.of("J001", "风积砂", "0", "10"),
                        List.of("J001", "土层", "10", "20"))));

        ModelingValidation result = validator.validate(VALID_LOCATION, strata);

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.tables().orElseThrow().summary().sourceDepthDialect())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION);
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .doesNotContain(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED);
        assertThat(result.tables().orElseThrow().strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂,0,10
                J001,土层,10,20
                """);
    }

    @Test
    void xmlSpecialCharactersInCellsAreDecodedAndReEscapedInCsv() {
        byte[] location = XlsxFixtures.workbook(
                XlsxFixtures.sheet("位置", List.of(
                        List.of("borehole_id", "x", "y", "z"),
                        List.of("J&001", "37433100.36", "4295134.08", "1251.2"))));
        byte[] strata = XlsxFixtures.workbook(
                XlsxFixtures.sheet("层段", List.of(
                        List.of("borehole_id", "layer_name", "top_depth", "bottom_depth"),
                        List.of("J&001", "煤\"3-1\",上层", "0", "10"))));

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isFalse();
        NormalizedTables tables = result.tables().orElseThrow();
        assertThat(tables.boreholes().get(0).boreholeId()).isEqualTo("J&001");
        assertThat(tables.strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J&001,"煤""3-1"",上层",0,10
                """);
    }

    private static byte[] resource(String path) {
        try (InputStream input = ModelingXlsxTest.class.getClassLoader()
                .getResourceAsStream(path)) {
            assertThat(input).as("测试资源不存在: " + path).isNotNull();
            return input.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
