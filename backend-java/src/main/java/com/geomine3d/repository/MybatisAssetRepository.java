package com.geomine3d.repository;


import com.geomine3d.entity.ModelAssetDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.service.model.ModelAsset;
import com.geomine3d.port.AssetRepository;
import com.geomine3d.mapper.ModelAssetMapper;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/** 资产仓储的 MyBatis-Plus 实现。 */
@Repository
public class MybatisAssetRepository implements AssetRepository {

    private final ModelAssetMapper mapper;

    public MybatisAssetRepository(ModelAssetMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<ModelAsset> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(MybatisAssetRepository::toDomain);
    }

    @Override
    public Optional<ModelAsset> findByVersionIdAndId(long versionId, long id) {
        return Optional.ofNullable(mapper.selectOne(Wrappers.<ModelAssetDO>lambdaQuery()
                        .eq(ModelAssetDO::getModelVersionId, versionId)
                        .eq(ModelAssetDO::getId, id)))
                .map(MybatisAssetRepository::toDomain);
    }

    @Override
    public List<ModelAsset> findByVersionId(long versionId) {
        return mapper.selectList(Wrappers.<ModelAssetDO>lambdaQuery()
                        .eq(ModelAssetDO::getModelVersionId, versionId)
                        .orderByAsc(ModelAssetDO::getLayerIndex))
                .stream().map(MybatisAssetRepository::toDomain).toList();
    }

    @Override
    public boolean existsByVersionIdAndCode(long versionId, String code) {
        return mapper.countByVersionAndCode(versionId, code) > 0;
    }

    @Override
    public boolean existsByVersionIdAndLayerIndex(long versionId, int layerIndex) {
        return mapper.countByVersionAndLayer(versionId, layerIndex) > 0;
    }

    @Override
    public ModelAsset insert(ModelAsset asset) {
        ModelAssetDO row = toDo(asset);
        try {
            mapper.insert(row);
        } catch (DuplicateKeyException e) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT, "资产编码或层序冲突");
        }
        return toDomain(row);
    }

    @Override
    public void update(ModelAsset asset) {
        mapper.updateAsset(toDo(asset));
    }

    @Override
    public void delete(long id) {
        mapper.deleteById(id);
    }

    private static ModelAsset toDomain(ModelAssetDO row) {
        return new ModelAsset(
                row.getId(),
                row.getModelVersionId(),
                row.getCode(),
                row.getLayerIndex(),
                row.getName(),
                row.getKind(),
                row.getColorHex(),
                row.getRenderSha256(),
                row.getShellSha256(),
                row.getVtuSha256());
    }

    private static ModelAssetDO toDo(ModelAsset asset) {
        ModelAssetDO row = new ModelAssetDO();
        row.setId(asset.id() == 0 ? null : asset.id());
        row.setModelVersionId(asset.modelVersionId());
        row.setCode(asset.code());
        row.setLayerIndex(asset.layerIndex());
        row.setName(asset.name());
        row.setKind(asset.kind());
        row.setColorHex(asset.colorHex());
        row.setRenderSha256(asset.renderSha256());
        row.setShellSha256(asset.shellSha256());
        row.setVtuSha256(asset.vtuSha256());
        return row;
    }
}
