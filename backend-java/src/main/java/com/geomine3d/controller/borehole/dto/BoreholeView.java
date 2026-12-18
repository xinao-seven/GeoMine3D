package com.geomine3d.controller.borehole.dto;

import com.geomine3d.service.borehole.Borehole;

import java.util.List;

/**
 * 版本绑定的钻孔视图。坐标是真实工程坐标（米），不是 Three.js 局部坐标。
 */
public record BoreholeView(
        String id,
        String modelVersionId,
        String code,
        String name,
        double xM,
        double yM,
        double collarZM,
        double totalDepthM,
        Double surfaceZM,
        String sourceRef,
        List<BoreholeSegmentView> segments
) {
    public static BoreholeView from(Borehole borehole) {
        return new BoreholeView(
                Long.toString(borehole.id()),
                Long.toString(borehole.modelVersionId()),
                borehole.code(),
                borehole.name(),
                borehole.xM(),
                borehole.yM(),
                borehole.collarZM(),
                borehole.totalDepthM(),
                borehole.surfaceZM(),
                borehole.sourceRef(),
                borehole.segments().stream()
                        .map(segment -> BoreholeSegmentView.from(segment, borehole.collarZM()))
                        .toList());
    }
}
