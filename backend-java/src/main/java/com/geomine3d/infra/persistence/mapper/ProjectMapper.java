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
}
