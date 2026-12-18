package com.geomine3d.controller.borehole.dto;

import com.geomine3d.service.borehole.BoreholeSegment;

/**
 * 钻孔层段视图。深度为自孔口向下的正米；标高由孔口标高派生，
 * 便于 W4 走廊接口直接比较“剖面环顶底 vs 孔内实测标高”。
 */
public record BoreholeSegmentView(
        String id,
        String boreholeId,
        int sequenceNo,
        String layerName,
        String assetCode,
        double topDepthM,
        double bottomDepthM,
        double thicknessM,
        double topElevationM,
        double bottomElevationM,
        String colorHex,
        String sourceRef
) {
    public static BoreholeSegmentView from(BoreholeSegment segment, double collarZ) {
        return new BoreholeSegmentView(
                Long.toString(segment.id()),
                Long.toString(segment.boreholeId()),
                segment.sequenceNo(),
                segment.layerName(),
                segment.assetCode(),
                segment.topDepthM(),
                segment.bottomDepthM(),
                segment.bottomDepthM() - segment.topDepthM(),
                collarZ - segment.topDepthM(),
                collarZ - segment.bottomDepthM(),
                segment.colorHex(),
                segment.sourceRef());
    }
}
