package com.geomine3d.service.packageimport;

/**
 * 钻孔快照中的一条层段。
 *
 * <p>深度均为“自孔口向下的正深度”（米）：{@code 0 ≤ topDepthM ≤ bottomDepthM ≤ totalDepthM}。
 * 同名层可重复出现，因此层段以 {@code sequenceNo + sourceRef} 稳定标识，不能用层名当主键。</p>
 */
public record BoreholeSnapshotSegment(
        int sequenceNo,
        String layerName,
        double topDepthM,
        double bottomDepthM,
        String colorHex,
        String sourceRef
) {
}
