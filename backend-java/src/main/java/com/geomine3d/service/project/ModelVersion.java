package com.geomine3d.service.project;

import java.time.Instant;

/**
 * 模型版本（一次密封的输入快照）。
 *
 * <p>坐标约定（BREAKDOWN §1.1）：{@code originXm/originYm/originZm} 是真实工程坐标原点，
 * 单位米，z 为真实标高；{@code displayZScale} 只用于显示（正式包为 20），
 * 不参与任何几何运算、分析 DTO 或缓存键。</p>
 */
public record ModelVersion(
        long id,
        long projectId,
        long versionNo,
        String label,
        VersionState state,
        Double originXm,
        Double originYm,
        Double originZm,
        double displayZScale,
        byte[] catalogSha256,
        byte[] packageManifestSha256,
        byte[] boreholeSnapshotSha256,
        long createdBy,
        Instant createdAt,
        Instant sealedAt
) {
    public boolean draft() {
        return state == VersionState.DRAFT;
    }
}
