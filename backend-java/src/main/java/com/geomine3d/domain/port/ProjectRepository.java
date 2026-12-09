package com.geomine3d.domain.port;

import com.geomine3d.domain.project.Project;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/** 项目仓储端口。 */
public interface ProjectRepository {
    Optional<Project> findById(long id);

    List<Project> findPage(int offset, int limit, boolean includeArchived);

    long count(boolean includeArchived);

    Project insert(Project project);

    /**
     * 乐观并发更新元数据：仅当 revision 等于 expectedRevision 且项目未归档时生效。
     *
     * @return true 表示更新成功；false 表示 revision 冲突或项目已归档
     */
    boolean updateMetadata(long id, String name, String description, long expectedRevision, Instant updatedAt);

    /** 归档（软删除）：revision 自增。 */
    boolean archive(long id, long expectedRevision, Instant now);

    /** 仅自增项目 revision（创建版本等会对项目产生结构性变化时使用）。 */
    boolean touchRevision(long id, Instant now);

    /**
     * 发布/回滚：原子移动 {@code active_version_id} 并自增 revision。
     * 仅当 revision 等于 expectedRevision 且项目未归档时生效；返回 false 表示修订冲突。
     */
    boolean updateActiveVersion(long id, Long activeVersionId, long expectedRevision, Instant now);
}
