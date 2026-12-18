package com.geomine3d.service.model;

/**
 * 资产写入时的元数据（与文件分离，对应 multipart 的 metadata part）。
 */
public record AssetMetadata(
        String code,
        Integer layerIndex,
        String name,
        String kind,
        String colorHex
) {
}
