package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 规范化输出的摘要，随两张标准 CSV 一起写入任务目录。
 *
 * <p>摘要记录源文件哈希、行数、纳入/排除孔数、派生终孔深和完整诊断，
 * 供 M03 任务详情、M04 钻孔快照和验收追溯使用。字段固定，JSON 由
 * {@code JsonPayloadCodec} 序列化。</p>
 *
 * @param contractVersion      契约版本
 * @param crsKey               坐标系
 * @param depthConvention      规范化输出使用的深度语义（固定 top_bottom）
 * @param sourceDepthDialect   源表实际深度语义：top_bottom 或 bottom_thickness
 * @param locationSourceSha256 原始位置表字节的 SHA-256（小写十六进制）
 * @param strataSourceSha256   原始层段表字节的 SHA-256
 * @param locationRowCount     位置表非空数据行数
 * @param strataRowCount       层段表非空数据行数
 * @param holeCount            实际纳入建模的孔数
 * @param segmentCount         实际纳入建模的层段数
 * @param excludedHoleCount    因缺层段被排除的孔数
 * @param excludedBoreholes    被排除的孔号（升序）
 * @param totalDepths          纳入孔的终孔深与派生来源
 * @param errorCount           错误总数（不受明细截断影响）
 * @param warningCount         告警总数（不受明细截断影响）
 * @param diagnosticsTruncated 明细是否被截断
 * @param diagnostics          保留的诊断明细
 */
public record ModelingSummary(
        String contractVersion,
        String crsKey,
        String depthConvention,
        String sourceDepthDialect,
        String locationSourceSha256,
        String strataSourceSha256,
        int locationRowCount,
        int strataRowCount,
        int holeCount,
        int segmentCount,
        int excludedHoleCount,
        List<String> excludedBoreholes,
        List<BoreholeTotalDepth> totalDepths,
        int errorCount,
        int warningCount,
        boolean diagnosticsTruncated,
        List<ModelingDiagnostic> diagnostics
) {

    public ModelingSummary {
        excludedBoreholes = List.copyOf(excludedBoreholes);
        totalDepths = List.copyOf(totalDepths);
        diagnostics = List.copyOf(diagnostics);
    }

    /** 一个孔的终孔深及其来源。 */
    public record BoreholeTotalDepth(String boreholeId, double totalDepthM, String source) {
    }
}
