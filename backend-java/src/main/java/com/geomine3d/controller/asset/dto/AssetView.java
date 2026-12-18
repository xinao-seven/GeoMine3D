package com.geomine3d.controller.asset.dto;

import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.service.model.ModelAsset;

/**
 * 资产视图。哈希为小写十六进制；sharedGeometry 表示渲染轨与壳轨是否逐字节相同
 * （12-04 正式包为 true）。
 */
public record AssetView(
        String id,
        String modelVersionId,
        String code,
        int layerIndex,
        String name,
        String kind,
        String colorHex,
        String renderSha256,
        String shellSha256,
        String vtuSha256,
        boolean sharedGeometry
) {
    public static AssetView from(ModelAsset asset) {
        return new AssetView(
                Long.toString(asset.id()),
                Long.toString(asset.modelVersionId()),
                asset.code(),
                asset.layerIndex(),
                asset.name(),
                asset.kind(),
                asset.colorHex(),
                BlobKeys.toHex(asset.renderSha256()),
                BlobKeys.toHex(asset.shellSha256()),
                BlobKeys.toHex(asset.vtuSha256()),
                asset.sharedGeometry());
    }
}
