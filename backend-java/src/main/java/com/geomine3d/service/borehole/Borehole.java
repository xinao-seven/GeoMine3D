package com.geomine3d.service.borehole;

import java.util.List;

/**
 * 版本绑定的一口钻孔。
 *
 * <p>坐标约定：{@code xM/yM/collarZM} 是项目 CRS 下的真实工程坐标（米，z 为孔口标高），
 * 不是 Three.js 局部坐标。{@code totalDepthM} 为正孔深；层段按 {@code sequenceNo} 排序。</p>
 */
public record Borehole(
        long id,
        long modelVersionId,
        String code,
        String name,
        double xM,
        double yM,
        double collarZM,
        double totalDepthM,
        Double surfaceZM,
        String sourceRef,
        List<BoreholeSegment> segments
) {
    public Borehole {
        segments = segments == null ? List.of() : List.copyOf(segments);
    }
}
