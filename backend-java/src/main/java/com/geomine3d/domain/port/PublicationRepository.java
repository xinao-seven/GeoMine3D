package com.geomine3d.domain.port;

import com.geomine3d.domain.project.VersionPublication;

import java.util.List;

/** 版本发布/回滚履历仓储端口。 */
public interface PublicationRepository {

    VersionPublication insert(VersionPublication publication);

    List<VersionPublication> findByProjectId(long projectId);

    /** 目标版本是否曾作为一次发布的 to_version_id（回滚目标必须来自既往发布记录）。 */
    boolean wasPublished(long projectId, long versionId);
}
