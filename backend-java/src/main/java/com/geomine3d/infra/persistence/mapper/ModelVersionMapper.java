package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.ModelVersionDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** model_versions 基础 CRUD + 版本号分配。 */
public interface ModelVersionMapper extends BaseMapper<ModelVersionDO> {

    @Select("SELECT COALESCE(MAX(version_no), 0) FROM model_versions WHERE project_id = #{projectId}")
    long maxVersionNo(@Param("projectId") long projectId);

    @Select("SELECT COUNT(*) FROM model_versions WHERE project_id = #{projectId} AND `state` = 'READY'")
    long countReadyByProject(@Param("projectId") long projectId);

    @Select("""
            SELECT * FROM model_versions
             WHERE project_id = #{projectId}
               AND package_manifest_sha256 = #{manifestSha256}
               AND borehole_snapshot_sha256 = #{snapshotSha256}
             LIMIT 1
            """)
    ModelVersionDO findByManifestAndSnapshot(@Param("projectId") long projectId,
                                             @Param("manifestSha256") byte[] manifestSha256,
                                             @Param("snapshotSha256") byte[] snapshotSha256);
}
