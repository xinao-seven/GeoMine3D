package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * M01 双表契约与校验核心单元测试。
 *
 * <p>覆盖：合法双表、按字段名读取（y,x,z 列序 + BOM + 多余空列）、规范化输出、
 * 缺列/孔号重复/碰撞/坐标带号/越界/非数/无有效孔/跨表缺位置/负深度/深度倒置
 * 等阻断错误，以及坐标重合/缺层段/零厚/重叠/缺层/同名层/重复行/终孔深派生
 * 等告警。测试不启动 Spring，也不依赖数据库或对象存储。</p>
 */
class ModelingInputValidatorTest {

    private final ModelingInputValidator validator = new ModelingInputValidator();

    // ------------------------------------------------------------------
    // 合法输入与规范化输出
    // ------------------------------------------------------------------

    @Test
    void validTablesProduceByteStableCanonicalOutput() {
        ModelingValidation result = validator.validate(
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.errorCount()).isZero();
        // 契约没有终孔深列，每个纳入孔各产生一条“按最大层底派生”的告警
        assertThat(result.warningCount()).isEqualTo(4);
        assertThat(result.warnings()).allMatch(
                warning -> ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED.equals(warning.code()));

        NormalizedTables tables = result.tables().orElseThrow();
        assertThat(tables.locationCsv()).isEqualTo("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.2
                J002,37428561.47,4296741.52,1190.57
                J003,37428609.54,4297530.53,1204.32
                J1004,37425112.83,4297108.06,1180.77
                """);
        assertThat(tables.strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂层,0,5.83
                J001,土层,5.83,53.42
                J001,砂泥混合层,53.42,90.49
                J001,煤3-1,90.49,93.84
                J002,风积砂层,0,6.1
                J002,土层,6.1,54.2
                J002,煤3-1,54.2,57.9
                J003,风积砂层,0,5.2
                J003,土层,5.2,50.1
                J003,砂泥混合层,50.1,88.3
                J003,煤3-1,88.3,92.05
                J1004,风积砂层,0,4.9
                J1004,土层,4.9,52.3
                J1004,煤3-1,52.3,56.1
                """);

        ModelingSummary summary = tables.summary();
        assertThat(summary.contractVersion()).isEqualTo(ModelingContract.VERSION);
        assertThat(summary.crsKey()).isEqualTo(ModelingContract.CRS_KEY);
        assertThat(summary.depthConvention()).isEqualTo(ModelingContract.DEPTH_CONVENTION);
        assertThat(summary.sourceDepthDialect()).isEqualTo(ModelingContract.DEPTH_CONVENTION);
        assertThat(summary.locationRowCount()).isEqualTo(4);
        assertThat(summary.strataRowCount()).isEqualTo(14);
        assertThat(summary.holeCount()).isEqualTo(4);
        assertThat(summary.segmentCount()).isEqualTo(14);
        assertThat(summary.excludedHoleCount()).isZero();
        assertThat(summary.excludedBoreholes()).isEmpty();
        assertThat(summary.errorCount()).isZero();
        assertThat(summary.warningCount()).isEqualTo(4);
        assertThat(summary.diagnosticsTruncated()).isFalse();
        assertThat(summary.locationSourceSha256()).hasSize(64);
        assertThat(summary.strataSourceSha256()).hasSize(64);

        Map<String, Double> depths = summary.totalDepths().stream().collect(Collectors.toMap(
                ModelingSummary.BoreholeTotalDepth::boreholeId,
                ModelingSummary.BoreholeTotalDepth::totalDepthM));
        assertThat(depths)
                .containsEntry("J001", 93.84d)
                .containsEntry("J002", 57.9d)
                .containsEntry("J003", 92.05d)
                .containsEntry("J1004", 56.1d);
        assertThat(summary.totalDepths()).allMatch(
                depth -> ModelingContract.TOTAL_DEPTH_SOURCE_DERIVED.equals(depth.source()));

        // 输出哈希与规范字节一致，供任务幂等/审计追溯
        assertThat(tables.locationSha256()).isEqualTo(
                ModelingCsv.sha256Hex(tables.locationCsv().getBytes(StandardCharsets.UTF_8)));
        assertThat(tables.strataSha256()).isEqualTo(
                ModelingCsv.sha256Hex(tables.strataCsv().getBytes(StandardCharsets.UTF_8)));
        assertThat(tables.locationSha256()).hasSize(64).isNotEqualTo(tables.strataSha256());
    }

    @Test
    void readsColumnsByFieldNameEvenWhenSampleOrderIsYxzWithBomAndExtraColumns() {
        // 真实样例表头是 borehole_id,y,x,z 且尾部带多个空列；再补一个 UTF-8 BOM
        String text = new String(resource("modeling/valid/location_y_x_z.csv"),
                StandardCharsets.UTF_8);
        byte[] withBom = ("﻿" + text).getBytes(StandardCharsets.UTF_8);

        ModelingValidation result = validator.validate(withBom,
                resource("modeling/valid/strata_y_x_z.csv"));

        assertThat(result.hasErrors()).isFalse();
        NormalizedTables tables = result.tables().orElseThrow();
        NormalizedBorehole first = tables.boreholes().get(0);
        assertThat(first.boreholeId()).isEqualTo("J001");
        // x 是东坐标、y 是北坐标，不能被输入列序带偏
        assertThat(first.x()).isEqualTo(37433100.36d);
        assertThat(first.y()).isEqualTo(4295134.08d);
        assertThat(tables.locationCsv()).startsWith("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.2
                """);
    }

    @Test
    void escapesQuotedLayerNamesInCanonicalOutput() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.2
                """);
        byte[] strata = bytes("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,"煤,3-1",0,10
                J001,"含""夹矸""层",10,20
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.tables().orElseThrow().strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,"煤,3-1",0,10
                J001,"含""夹矸""层",10,20
                """);
    }

    // ------------------------------------------------------------------
    // 阻断性错误
    // ------------------------------------------------------------------

    @Test
    void missingColumnIsLocatableAtHeaderRow() {
        byte[] location = bytes("""
                borehole_id,x,y
                J001,37433100.36,4295134.08
                """);

        ModelingValidation result = validator.validate(location,
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.tables()).isEmpty();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.COLUMN_MISSING);
            assertThat(error.file()).isEqualTo(ModelingContract.LOCATION_FILE);
            assertThat(error.row()).isEqualTo(1);
            assertThat(error.column()).isEqualTo("z");
        });

        DomainException exception = result.toException();
        assertThat(exception.errorCode()).isEqualTo(ErrorCode.MODELING_INPUT_INVALID);
        assertThat(exception.details()).anySatisfy(issue -> {
            assertThat(issue.reason()).isEqualTo(ModelingDiagnosticCodes.COLUMN_MISSING);
            assertThat(issue.field()).isEqualTo("z");
            assertThat(issue.path()).isEqualTo("locationFile#L1");
        });
    }

    @Test
    void duplicateBoreholeIdIsBlockingAndReportsBothRows() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.20
                J001,37428561.47,4296741.52,1190.57
                """);

        ModelingValidation result = validator.validate(location,
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.tables()).isEmpty();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.DUPLICATE_BOREHOLE_ID);
            assertThat(error.row()).isEqualTo(3);
            assertThat(error.holeCode()).isEqualTo("J001");
            assertThat(error.message()).contains("第 2 行");
        });
    }

    @Test
    void cleanedBoreholeIdCollisionIsBlocking() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J-001,37433100.36,4295134.08,1251.20
                j001,37428561.47,4296741.52,1190.57
                """);

        ModelingValidation result = validator.validate(location,
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.BOREHOLE_ID_COLLISION);
            assertThat(error.row()).isEqualTo(3);
            assertThat(error.actual()).contains("J-001");
        });
    }

    @Test
    void coordinateZoneAndRangeViolationsAreBlocking() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,428461,4295134,1251.20
                J002,37428561.47,43.0,1190.57
                J003,37428609.54,4297530.53,12510.0
                """);

        ModelingValidation result = validator.validate(location,
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isTrue();
        List<String> codes = result.errors().stream().map(ModelingDiagnostic::code).toList();
        assertThat(codes).contains(
                ModelingDiagnosticCodes.COORDINATE_ZONE_MISMATCH,
                ModelingDiagnosticCodes.COORDINATE_OUT_OF_RANGE);
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.COORDINATE_ZONE_MISMATCH);
            assertThat(error.row()).isEqualTo(2);
            assertThat(error.column()).isEqualTo("x");
        });
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.column()).isEqualTo("y");
            assertThat(error.row()).isEqualTo(3);
        });
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.column()).isEqualTo("z");
            assertThat(error.row()).isEqualTo(4);
        });
    }

    @Test
    void nonNumericValueIsBlocking() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,abc,4295134.08,1251.20
                """);

        ModelingValidation result = validator.validate(location,
                resource("modeling/valid/strata.csv"));

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.NUMBER_INVALID);
            assertThat(error.row()).isEqualTo(2);
            assertThat(error.column()).isEqualTo("x");
            assertThat(error.actual()).isEqualTo("abc");
        });
    }

    @Test
    void noValidBoreholeIsBlocking() {
        byte[] location = bytes("borehole_id,x,y,z\n");
        byte[] strata = bytes("borehole_id,layer_name,top_depth,bottom_depth\n");

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.NO_VALID_BOREHOLE));
        assertThat(result.tables()).isEmpty();
    }

    @Test
    void strataHoleWithoutLocationIsBlocking() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.20
                """);
        byte[] strata = bytes("""
                borehole_id,layer_name,top_depth,bottom_depth
                J999,风积砂层,0,10
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.STRATA_HOLE_WITHOUT_LOCATION);
            assertThat(error.file()).isEqualTo(ModelingContract.STRATA_FILE);
            assertThat(error.row()).isEqualTo(2);
            assertThat(error.holeCode()).isEqualTo("J999");
        });
    }

    @Test
    void negativeAndReversedDepthsAreBlocking() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.20
                """);
        byte[] strata = bytes("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂层,-1,10
                J001,土层,20,10
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isTrue();
        List<String> codes = result.errors().stream().map(ModelingDiagnostic::code).toList();
        assertThat(codes).contains(
                ModelingDiagnosticCodes.DEPTH_NEGATIVE,
                ModelingDiagnosticCodes.DEPTH_ORDER_INVALID);
        assertThat(result.errors()).anySatisfy(error -> {
            assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.DEPTH_ORDER_INVALID);
            assertThat(error.row()).isEqualTo(3);
            assertThat(error.column()).isEqualTo("top_depth/bottom_depth");
        });
    }

    @Test
    void unsupportedContractSemanticsAreBlockingBeforeParsing() {
        ModelingValidation result = validator.validate(
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv"),
                "borehole-csv/v0", "bottom_thickness", "WGS84");

        assertThat(result.hasErrors()).isTrue();
        assertThat(result.errorCount()).isEqualTo(3);
        assertThat(result.errors()).extracting(ModelingDiagnostic::code)
                .containsExactlyInAnyOrder(
                        ModelingDiagnosticCodes.CONTRACT_VERSION_UNSUPPORTED,
                        ModelingDiagnosticCodes.DEPTH_CONVENTION_UNSUPPORTED,
                        ModelingDiagnosticCodes.CRS_UNSUPPORTED);
        assertThat(result.tables()).isEmpty();
    }

    @Test
    void rejectsUtf16AndMalformedUtf8() {
        ModelingValidation utf16 = validator.validate(new byte[]{(byte) 0xFF, (byte) 0xFE, 0x00},
                resource("modeling/valid/strata.csv"));
        assertThat(utf16.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.ENCODING_UNSUPPORTED));

        ModelingValidation malformed = validator.validate(new byte[]{(byte) 0xC3, 0x28},
                resource("modeling/valid/strata.csv"));
        assertThat(malformed.errors()).anySatisfy(error ->
                assertThat(error.code()).isEqualTo(ModelingDiagnosticCodes.ENCODING_INVALID));
    }

    // ------------------------------------------------------------------
    // 告警（允许继续）
    // ------------------------------------------------------------------

    @Test
    void warningsAllowContinueAndExcludeLocationOnlyHoles() {
        ModelingValidation result = validator.validate(
                resource("modeling/warnings/location.csv"),
                resource("modeling/warnings/strata.csv"));

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.errorCount()).isZero();
        assertThat(result.warningCount()).isEqualTo(11);
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .contains(
                        ModelingDiagnosticCodes.COORDINATE_COINCIDENT,
                        ModelingDiagnosticCodes.BOREHOLE_WITHOUT_STRATA,
                        ModelingDiagnosticCodes.ZERO_THICKNESS,
                        ModelingDiagnosticCodes.LAYER_OVERLAP,
                        ModelingDiagnosticCodes.LAYER_GAP,
                        ModelingDiagnosticCodes.DUPLICATE_LAYER_NAME,
                        ModelingDiagnosticCodes.DUPLICATE_INTERVAL_ROW,
                        ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED);

        NormalizedTables tables = result.tables().orElseThrow();
        ModelingSummary summary = tables.summary();
        assertThat(summary.holeCount()).isEqualTo(2);
        assertThat(summary.segmentCount()).isEqualTo(9);
        assertThat(summary.excludedHoleCount()).isEqualTo(2);
        assertThat(summary.excludedBoreholes()).containsExactly("J002", "J004");

        // 缺层段的孔不进入规范化输出
        assertThat(tables.locationCsv()).isEqualTo("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.2
                J003,37428609.54,4297530.53,1204.32
                """);
        // 零厚层与完全重复行保留在规范化输出中，交由引擎/人工确认
        assertThat(tables.strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂层,0,10
                J001,风积砂层,0,10
                J001,零厚层,10,10
                J001,土层,10,25
                J001,煤3-1,25,40
                J001,煤3-1,35,50
                J001,砂泥混合层,60,70
                J003,风积砂层,0,8
                J003,土层,8,20
                """);

        Map<String, Double> depths = summary.totalDepths().stream().collect(Collectors.toMap(
                ModelingSummary.BoreholeTotalDepth::boreholeId,
                ModelingSummary.BoreholeTotalDepth::totalDepthM));
        assertThat(depths).containsEntry("J001", 70.0d).containsEntry("J003", 20.0d);

        assertThat(result.warnings()).anySatisfy(warning -> {
            assertThat(warning.code()).isEqualTo(ModelingDiagnosticCodes.DUPLICATE_INTERVAL_ROW);
            assertThat(warning.row()).isEqualTo(8);
            assertThat(warning.message()).contains("第 2 行");
        });
    }

    @Test
    void zeroThickLayerAloneIsOnlyAWarning() {
        byte[] location = bytes("""
                borehole_id,x,y,z
                J001,37433100.36,4295134.08,1251.20
                """);
        byte[] strata = bytes("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂层,0,10
                J001,尖灭层,10,10
                J001,土层,10,20
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .containsExactlyInAnyOrder(
                        ModelingDiagnosticCodes.ZERO_THICKNESS,
                        ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED);
        assertThat(result.tables().orElseThrow().strataCsv()).contains("J001,尖灭层,10,10");
    }

    @Test
    void diagnosticsCountsSurviveTruncation() {
        ModelingInputValidator small = new ModelingInputValidator(
                new ModelingInputLimits(100, 100, 1_000_000, 2));

        ModelingValidation result = small.validate(
                resource("modeling/warnings/location.csv"),
                resource("modeling/warnings/strata.csv"));

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.diagnostics()).hasSize(2);
        assertThat(result.diagnosticsTruncated()).isTrue();
        // 明细只保留 2 条，但完整告警计数不受影响
        assertThat(result.warningCount()).isEqualTo(11);
        assertThat(result.tables().orElseThrow().summary().diagnosticsTruncated()).isTrue();
        assertThat(result.tables().orElseThrow().summary().diagnostics()).hasSize(2);
    }

    @Test
    void roundedBottomThicknessTinyNegativeTopIsClampedWithWarning() {
        byte[] location = bytes("""
                钻孔名称,y,x,z
                J001,4295134.08,37433100.36,1251.2
                """);
        byte[] strata = bytes("""
                钻孔名称,地层名称,深度,厚度
                J001,风积砂,13.26999999999998,13.27
                J001,土层,56.3900000000001,43.12000000000012
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isFalse();
        assertThat(result.warnings()).anySatisfy(warning ->
                assertThat(warning.code()).isEqualTo(ModelingDiagnosticCodes.DEPTH_ROUNDING_CLAMPED));
        assertThat(result.tables().orElseThrow().strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂,0,13.27
                J001,土层,13.27,56.39
                """);
    }

    @Test
    void chineseAliasesAndBottomThicknessAreSupportedForCsvToo() {
        byte[] location = bytes("""
                钻孔名称,y,x,z
                J001,4295134.08,37433100.36,1251.2
                """);
        byte[] strata = bytes("""
                钻孔名称,地层名称,深度,厚度
                J001,风积砂,10,10
                J001,土层,20,10
                """);

        ModelingValidation result = validator.validate(location, strata);

        assertThat(result.hasErrors()).isFalse();
        // 1 条 bottom_thickness 推断告警 + 1 条终孔深派生告警
        assertThat(result.warningCount()).isEqualTo(2);
        assertThat(result.warnings()).extracting(ModelingDiagnostic::code)
                .contains(ModelingDiagnosticCodes.DEPTH_DIALECT_INFERRED,
                        ModelingDiagnosticCodes.TOTAL_DEPTH_DERIVED);
        NormalizedTables tables = result.tables().orElseThrow();
        assertThat(tables.summary().sourceDepthDialect())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION_BOTTOM_THICKNESS);
        assertThat(tables.strataCsv()).isEqualTo("""
                borehole_id,layer_name,top_depth,bottom_depth
                J001,风积砂,0,10
                J001,土层,10,20
                """);
    }

    // ------------------------------------------------------------------
    // 工具
    // ------------------------------------------------------------------

    private static byte[] resource(String path) {
        try (InputStream input = ModelingInputValidatorTest.class.getClassLoader()
                .getResourceAsStream(path)) {
            assertThat(input).as("测试资源不存在: " + path).isNotNull();
            return input.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
