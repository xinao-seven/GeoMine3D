package com.geomine3d.service.borehole;

/**
 * 版本内的一条钻孔层段（真实深度，正米，自孔口向下）。
 * {@code topElevationM = collarZ - topDepthM} 由消费方派生，数据库只存真实深度与孔口标高。
 */
public record BoreholeSegment(
        long id,
        long boreholeId,
        int sequenceNo,
        String layerName,
        String assetCode,
        double topDepthM,
        double bottomDepthM,
        String colorHex,
        String sourceRef
) {
}
