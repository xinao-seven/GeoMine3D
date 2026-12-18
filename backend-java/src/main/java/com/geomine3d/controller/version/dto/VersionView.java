package com.geomine3d.controller.version.dto;

import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.service.project.ModelVersion;

import java.time.Instant;

/**
 * 版本视图。草稿没有原点与快照哈希，相关字段为 null；
 * displayZScale 只是显示属性，不是几何计算参数。
 */
public record VersionView(
        String id,
        String projectId,
        long versionNo,
        String label,
        String state,
        String crsKey,
        Point3View originM,
        double displayZScale,
        String catalogSha256,
        String packageManifestSha256,
        String boreholeSnapshotSha256,
        Instant sealedAt
) {
    public static VersionView from(ModelVersion version, String crsKey) {
        Point3View origin = version.originXm() != null
                && version.originYm() != null
                && version.originZm() != null
                ? new Point3View(version.originXm(), version.originYm(), version.originZm())
                : null;
        return new VersionView(
                Long.toString(version.id()),
                Long.toString(version.projectId()),
                version.versionNo(),
                version.label(),
                version.state().name(),
                crsKey,
                origin,
                version.displayZScale(),
                BlobKeys.toHex(version.catalogSha256()),
                BlobKeys.toHex(version.packageManifestSha256()),
                BlobKeys.toHex(version.boreholeSnapshotSha256()),
                version.sealedAt());
    }
}
