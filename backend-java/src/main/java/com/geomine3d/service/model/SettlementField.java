package com.geomine3d.service.model;

import java.time.Instant;

/**
 * 版本绑定的模拟沉陷场（P4 分析资产）。
 *
 * <p>与地层 {@link ModelAsset} 不同，沉陷场不进入封存包，也不改变版本内容：
 * 它把一份 manifest、一份 float32 位移数组和可选 npz 绑定到某个 READY 版本，
 * 供「分析 → 沉陷对比」按阶段读取。<b>dataKind 恒为 simulated</b>，界面必须
 * 显示“模拟数据 · 非实测”。</p>
 *
 * <p>三份文件都走内容寻址 blob：dataSha256 是数组 ETag，manifestSha256 是
 * manifest 的 ETag，npzSha256 仅用于剖面采样（缺失时回退默认剖面）。</p>
 */
public record SettlementField(
        long id,
        long projectId,
        long modelVersionId,
        String fieldName,
        String dataKind,
        String declaration,
        Instant generatedUtc,
        double maxSubsidenceM,
        int stageCount,
        int layerCount,
        int vertexCount,
        byte[] dataSha256,
        byte[] manifestSha256,
        byte[] npzSha256,
        String stagesJson,
        long createdBy,
        Instant createdAt
) {
}
