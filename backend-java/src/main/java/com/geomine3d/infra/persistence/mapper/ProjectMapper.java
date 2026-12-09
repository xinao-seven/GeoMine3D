package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.ProjectDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/** projects 基础 CRUD + 乐观并发更新。 */
public interface ProjectMapper extends BaseMapper<ProjectDO> {

    @Update("""
            UPDATE projects
               SET name = #{name},
                   description = #{description,jdbcType=LONGVARCHAR},
                   revision = revision + 1,
                   updated_at = #{updatedAt}
             WHERE id = #{id}
               AND revision = #{expectedRevision}
               AND archived_at IS NULL
            """)
    int updateMetadata(@Param("id") long id,
                       @Param("name") String name,
                       @Param("description") String description,
                       @Param("expectedRevision") long expectedRevision,
                       @Param("updatedAt") LocalDateTime updatedAt);

    @Update("""
            UPDATE projects
               SET archived_at = #{now},
                   updated_at = #{now},
                   revision = revision + 1
             WHERE id = #{id}
               AND revision = #{expectedRevision}
               AND archived_at IS NULL
            """)
    int archive(@Param("id") long id,
                @Param("expectedRevision") long expectedRevision,
                @Param("now") LocalDateTime now);

    @Update("""
            UPDATE projects
               SET revision = revision + 1,
                   updated_at = #{now}
             WHERE id = #{id}
               AND archived_at IS NULL
            """)
    int touchRevision(@Param("id") long id, @Param("now") LocalDateTime now);

    /**
     * 发布/回滚的原子指针移动：revision 作为乐观锁，归档项目不允许发布。
     * activeVersionId 允许为 null（不会出现在发布路径，但保留通用性）。
     */
    @Update("""
            UPDATE projects
               SET active_version_id = #{activeVersionId,jdbcType=BIGINT},
                   revision = revision + 1,
                   updated_at = #{now}
             WHERE id = #{id}
               AND revision = #{expectedRevision}
               AND archived_at IS NULL
            """)
    int updateActiveVersion(@Param("id") long id,
                            @Param("activeVersionId") Long activeVersionId,
                            @Param("expectedRevision") long expectedRevision,
                            @Param("now") LocalDateTime now);
}
