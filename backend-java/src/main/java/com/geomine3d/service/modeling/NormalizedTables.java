package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 校验通过后的规范化结果：两张标准 CSV、内容哈希和摘要。
 *
 * <p>CSV 使用 UTF-8、LF 换行、固定表头与固定列序；数值最多保留 6 位小数并
 * 去掉尾随零，保证同一输入多次运行字节稳定。孔按孔号升序、层段按孔内
 * 层顶埋深升序输出。</p>
 *
 * @param locationCsv 规范化位置表文本（含表头，末尾有换行）
 * @param strataCsv   规范化层段表文本（含表头，末尾有换行）
 * @param locationSha256 规范化位置表字节的 SHA-256
 * @param strataSha256   规范化层段表字节的 SHA-256
 */
public record NormalizedTables(
        String contractVersion,
        String crsKey,
        String depthConvention,
        List<NormalizedBorehole> boreholes,
        String locationCsv,
        String strataCsv,
        String locationSha256,
        String strataSha256,
        ModelingSummary summary
) {

    public NormalizedTables {
        boreholes = List.copyOf(boreholes);
    }
}
