package com.geomine3d.domain.port;

import com.geomine3d.domain.project.ModelVersion;

import java.util.List;
import java.util.Optional;

/** 模型版本仓储端口。所有按项目查询都带 project_id，避免跨项目读取。 */
public interface VersionRepository {
    Optional<ModelVersion> findById(long id);

    Optional<ModelVersion> findByProjectIdAndId(long projectId, long id);

    List<ModelVersion> findByProjectId(long projectId);

    /** 当前项目最大版本号 + 1；并发时由 UNIQUE(project_id, version_no) 收敛。 */
    long nextVersionNo(long projectId);

    ModelVersion insert(ModelVersion version);

    long countReadyByProject(long projectId);

    /**
     * 版本去重键：{@code (project_id, package_manifest_sha256, borehole_snapshot_sha256)}。
     * 同一交付包+同一钻孔快照重复导入时应复用该版本。
     */
    Optional<ModelVersion> findByProjectIdAndManifestAndSnapshot(
            long projectId, byte[] packageManifestSha256, byte[] boreholeSnapshotSha256);

    /**
     * 写入建模引擎追溯信息（M03）：镜像 digest、4 个几何参数、外部修正开关、
     * 支持表 SHA 与论文管线 provenance。版本内容本身不可变，此列只追加元数据。
     */
    void updateEngineProfile(long versionId, String engineProfileJson);
}
