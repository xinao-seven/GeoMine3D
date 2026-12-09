package com.geomine3d.domain.port;

import com.geomine3d.domain.model.ModelAsset;

import java.util.List;
import java.util.Optional;

/** 资产仓储端口。查询按版本 id 限定，跨版本/跨项目访问返回空。 */
public interface AssetRepository {
    Optional<ModelAsset> findById(long id);

    Optional<ModelAsset> findByVersionIdAndId(long versionId, long id);

    List<ModelAsset> findByVersionId(long versionId);

    boolean existsByVersionIdAndCode(long versionId, String code);

    boolean existsByVersionIdAndLayerIndex(long versionId, int layerIndex);

    ModelAsset insert(ModelAsset asset);

    void update(ModelAsset asset);

    void delete(long id);
}
