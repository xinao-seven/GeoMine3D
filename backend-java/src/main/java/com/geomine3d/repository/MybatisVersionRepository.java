package com.geomine3d.repository;


import com.geomine3d.entity.ModelVersionDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.port.VersionRepository;
import com.geomine3d.service.project.ModelVersion;
import com.geomine3d.service.project.VersionState;
import com.geomine3d.mapper.ModelVersionMapper;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/** 模型版本仓储的 MyBatis-Plus 实现。 */
@Repository
public class MybatisVersionRepository implements VersionRepository {

    private final ModelVersionMapper mapper;

    public MybatisVersionRepository(ModelVersionMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<ModelVersion> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(MybatisVersionRepository::toDomain);
    }

    @Override
    public Optional<ModelVersion> findByProjectIdAndId(long projectId, long id) {
        return Optional.ofNullable(mapper.selectOne(Wrappers.<ModelVersionDO>lambdaQuery()
                        .eq(ModelVersionDO::getProjectId, projectId)
                        .eq(ModelVersionDO::getId, id)))
                .map(MybatisVersionRepository::toDomain);
    }

    @Override
    public List<ModelVersion> findByProjectId(long projectId) {
        return mapper.selectList(Wrappers.<ModelVersionDO>lambdaQuery()
                        .eq(ModelVersionDO::getProjectId, projectId)
                        .orderByDesc(ModelVersionDO::getVersionNo))
                .stream().map(MybatisVersionRepository::toDomain).toList();
    }

    @Override
    public long nextVersionNo(long projectId) {
        return mapper.maxVersionNo(projectId) + 1;
    }

    @Override
    public ModelVersion insert(ModelVersion version) {
        ModelVersionDO row = toDo(version);
        try {
            mapper.insert(row);
        } catch (DuplicateKeyException e) {
            throw new DomainException(ErrorCode.CONFLICT, "版本号并发冲突，请重试");
        }
        return toDomain(row);
    }

    @Override
    public long countReadyByProject(long projectId) {
        return mapper.countReadyByProject(projectId);
    }

    @Override
    public Optional<ModelVersion> findByProjectIdAndManifestAndSnapshot(
            long projectId, byte[] packageManifestSha256, byte[] boreholeSnapshotSha256) {
        return Optional.ofNullable(mapper.findByManifestAndSnapshot(
                        projectId, packageManifestSha256, boreholeSnapshotSha256))
                .map(MybatisVersionRepository::toDomain);
    }

    @Override
    public void updateEngineProfile(long versionId, String engineProfileJson) {
        mapper.updateEngineProfile(versionId, engineProfileJson);
    }

    private static ModelVersion toDomain(ModelVersionDO row) {
        return new ModelVersion(
                row.getId(),
                row.getProjectId(),
                row.getVersionNo(),
                row.getLabel(),
                VersionState.valueOf(row.getState()),
                row.getCoordXOriginM(),
                row.getCoordYOriginM(),
                row.getCoordZOriginM(),
                row.getDisplayZScale() == null ? 1.0d : row.getDisplayZScale(),
                row.getCatalogSha256(),
                row.getPackageManifestSha256(),
                row.getBoreholeSnapshotSha256(),
                row.getCreatedBy(),
                UtcTime.toInstant(row.getCreatedAt()),
                UtcTime.toInstant(row.getSealedAt()));
    }

    private static ModelVersionDO toDo(ModelVersion version) {
        ModelVersionDO row = new ModelVersionDO();
        row.setId(version.id() == 0 ? null : version.id());
        row.setProjectId(version.projectId());
        row.setVersionNo(version.versionNo());
        row.setLabel(version.label());
        row.setState(version.state().name());
        row.setCoordXOriginM(version.originXm());
        row.setCoordYOriginM(version.originYm());
        row.setCoordZOriginM(version.originZm());
        row.setDisplayZScale(version.displayZScale());
        row.setCatalogSha256(version.catalogSha256());
        row.setPackageManifestSha256(version.packageManifestSha256());
        row.setBoreholeSnapshotSha256(version.boreholeSnapshotSha256());
        row.setCreatedBy(version.createdBy());
        row.setCreatedAt(UtcTime.toDb(version.createdAt()));
        row.setSealedAt(UtcTime.toDb(version.sealedAt()));
        return row;
    }
}
