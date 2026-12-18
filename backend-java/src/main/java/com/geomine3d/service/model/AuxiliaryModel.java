package com.geomine3d.service.model;

import java.time.Instant;

/** GLB 为 Z-up 局部米。shiftZM 是节点矩阵中已有的工程 Z 平移，不含显示倍率。 */
public record AuxiliaryModel(
        long id, long projectId, long modelVersionId, String kind, String source,
        String crsKey, double originXM, double originYM, double originZM,
        String upAxis, double metersPerUnit, double shiftZM, boolean shiftApplied,
        byte[] fileSha256, byte[] alignmentSha256, long createdBy, Instant createdAt) {
}
