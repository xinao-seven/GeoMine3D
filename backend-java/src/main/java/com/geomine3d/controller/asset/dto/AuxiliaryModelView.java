package com.geomine3d.controller.asset.dto;

import com.geomine3d.controller.version.dto.Point3View;
import com.geomine3d.service.model.AuxiliaryModel;
import com.geomine3d.service.model.BlobKeys;

import java.time.Instant;

/** shiftM 是真实米制 Z 偏移，shiftApplied=true 表示原件节点矩阵已经包含该偏移。 */
public record AuxiliaryModelView(
        String id, String projectId, String modelVersionId, String kind, String code, String source,
        String crsKey, Point3View originM, String upAxis, double metersPerUnit, double shiftM,
        boolean shiftApplied, String fileSha256, String alignmentSha256, String createdBy, Instant createdAt) {
    public static AuxiliaryModelView from(AuxiliaryModel m) {
        return new AuxiliaryModelView(Long.toString(m.id()), Long.toString(m.projectId()),
                Long.toString(m.modelVersionId()), m.kind(), "roadway".equals(m.kind()) ? "roadways" : "working_faces",
                m.source(), m.crsKey(), new Point3View(m.originXM(), m.originYM(), m.originZM()),
                m.upAxis(), m.metersPerUnit(), m.shiftZM(), m.shiftApplied(), BlobKeys.toHex(m.fileSha256()),
                BlobKeys.toHex(m.alignmentSha256()), Long.toString(m.createdBy()), m.createdAt());
    }
}
