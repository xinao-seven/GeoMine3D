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
}
