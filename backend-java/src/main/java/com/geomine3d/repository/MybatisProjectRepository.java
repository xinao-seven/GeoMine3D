package com.geomine3d.repository;


import com.geomine3d.entity.ProjectDO;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.port.ProjectRepository;
import com.geomine3d.service.project.Project;
import com.geomine3d.mapper.ProjectMapper;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/** 项目仓储的 MyBatis-Plus 实现。 */
@Repository
public class MybatisProjectRepository implements ProjectRepository {

    private final ProjectMapper mapper;

    public MybatisProjectRepository(ProjectMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<Project> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(MybatisProjectRepository::toDomain);
    }

    @Override
    public List<Project> findPage(int offset, int limit, boolean includeArchived) {
        LambdaQueryWrapper<ProjectDO> query = Wrappers.<ProjectDO>lambdaQuery()
                .orderByDesc(ProjectDO::getId)
                .last("LIMIT " + limit + " OFFSET " + offset);
        if (!includeArchived) {
            query.isNull(ProjectDO::getArchivedAt);
        }
        return mapper.selectList(query).stream().map(MybatisProjectRepository::toDomain).toList();
    }

    @Override
    public long count(boolean includeArchived) {
        LambdaQueryWrapper<ProjectDO> query = Wrappers.lambdaQuery();
        if (!includeArchived) {
            query.isNull(ProjectDO::getArchivedAt);
        }
        Long count = mapper.selectCount(query);
        return count == null ? 0 : count;
    }

    @Override
    public Project insert(Project project) {
        ProjectDO row = toDo(project);
        mapper.insert(row);
        return toDomain(row);
    }

    @Override
    public boolean updateMetadata(long id, String name, String description, long expectedRevision,
                                  Instant updatedAt) {
        return mapper.updateMetadata(id, name, description, expectedRevision, UtcTime.toDb(updatedAt)) > 0;
    }

    @Override
    public boolean archive(long id, long expectedRevision, Instant now) {
        return mapper.archive(id, expectedRevision, UtcTime.toDb(now)) > 0;
    }

    @Override
    public boolean touchRevision(long id, Instant now) {
        return mapper.touchRevision(id, UtcTime.toDb(now)) > 0;
    }

    @Override
    public boolean updateActiveVersion(long id, Long activeVersionId, long expectedRevision,
                                       Instant now) {
        return mapper.updateActiveVersion(id, activeVersionId, expectedRevision,
                UtcTime.toDb(now)) > 0;
    }

    private static Project toDomain(ProjectDO row) {
        return new Project(
                row.getId(),
                row.getName(),
                row.getDescription(),
                row.getCrsKey(),
                row.getActiveVersionId(),
                row.getRevision() == null ? 0 : row.getRevision(),
                UtcTime.toInstant(row.getArchivedAt()),
                UtcTime.toInstant(row.getCreatedAt()),
                UtcTime.toInstant(row.getUpdatedAt()));
    }

    private static ProjectDO toDo(Project project) {
        ProjectDO row = new ProjectDO();
        row.setId(project.id() == 0 ? null : project.id());
        row.setName(project.name());
        row.setDescription(project.description());
        row.setCrsKey(project.crsKey());
        row.setActiveVersionId(project.activeVersionId());
        row.setRevision(project.revision());
        row.setArchivedAt(UtcTime.toDb(project.archivedAt()));
        row.setCreatedAt(UtcTime.toDb(project.createdAt()));
        row.setUpdatedAt(UtcTime.toDb(project.updatedAt()));
        return row;
    }
}
