package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.PublicationDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** version_publications 基础 CRUD + 回滚目标校验。 */
public interface PublicationMapper extends BaseMapper<PublicationDO> {

    @Select("""
            SELECT COUNT(*) FROM version_publications
             WHERE project_id = #{projectId} AND to_version_id = #{versionId}
            """)
    long countPublishedTarget(@Param("projectId") long projectId,
                              @Param("versionId") long versionId);
}
