package com.geomine3d.service.packageimport;

import java.util.List;

/**
 * 钻孔快照中的一口孔。
 *
 * <p>{@code collarXm/collarYm/collarZm} 是真实工程坐标（米，z 为孔口标高），
 * 不是局部坐标；{@code totalDepthM} 为孔深（正米）。</p>
 */
public record BoreholeSnapshotHole(
        String code,
        String name,
        double collarXm,
        double collarYm,
        double collarZm,
        double totalDepthM,
        String sourceRef,
        List<BoreholeSnapshotSegment> segments
) {
    public BoreholeSnapshotHole {
        segments = List.copyOf(segments);
    }
}
