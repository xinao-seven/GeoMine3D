package com.geomine3d.repository;


import com.geomine3d.entity.PublicationDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.service.project.PublicationAction;
import com.geomine3d.service.project.VersionPublication;
import com.geomine3d.port.PublicationRepository;
import com.geomine3d.mapper.PublicationMapper;
import org.springframework.stereotype.Repository;

import java.util.List;

/** version_publications 仓储实现。 */
@Repository
public class MybatisPublicationRepository implements PublicationRepository {

    private final PublicationMapper mapper;

    public MybatisPublicationRepository(PublicationMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public VersionPublication insert(VersionPublication publication) {
        PublicationDO row = new PublicationDO();
        row.setProjectId(publication.projectId());
        row.setFromVersionId(publication.fromVersionId());
        row.setToVersionId(publication.toVersionId());
        row.setAction(publication.action().name());
        row.setActorId(publication.actorId());
        row.setTraceId(publication.traceId());
        row.setCreatedAt(UtcTime.toDb(publication.createdAt()));
        mapper.insert(row);
        return toDomain(row);
    }

    @Override
    public List<VersionPublication> findByProjectId(long projectId) {
        return mapper.selectList(Wrappers.<PublicationDO>lambdaQuery()
                        .eq(PublicationDO::getProjectId, projectId)
                        .orderByDesc(PublicationDO::getId))
                .stream().map(MybatisPublicationRepository::toDomain).toList();
    }

    @Override
    public boolean wasPublished(long projectId, long versionId) {
        return mapper.countPublishedTarget(projectId, versionId) > 0;
    }

    private static VersionPublication toDomain(PublicationDO row) {
        return new VersionPublication(
                row.getId(), row.getProjectId(), row.getFromVersionId(), row.getToVersionId(),
                PublicationAction.valueOf(row.getAction()), row.getActorId(), row.getTraceId(),
                UtcTime.toInstant(row.getCreatedAt()));
    }
}
