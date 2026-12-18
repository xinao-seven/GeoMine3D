package com.geomine3d.service.model;

import java.util.Arrays;

/**
 * 版本内的模型资产（一个目录对象）。
 *
 * <p>渲染轨、闭合壳、VTU 三种用途分别保存文件哈希。12-04 正式包的渲染轨与壳逐字节相同，
 * 因此两列会指向同一个 file_blobs 记录，并由 {@link #sharedGeometry()} 给出提示。</p>
 */
public record ModelAsset(
        long id,
        long modelVersionId,
        String code,
        int layerIndex,
        String name,
        String kind,
        String colorHex,
        byte[] renderSha256,
        byte[] shellSha256,
        byte[] vtuSha256
) {
    public boolean sharedGeometry() {
        return Arrays.equals(renderSha256, shellSha256);
    }

    public ModelAsset withMetadata(String newCode, int newLayerIndex, String newName,
                                   String newKind, String newColorHex) {
        return new ModelAsset(id, modelVersionId, newCode, newLayerIndex, newName, newKind,
                newColorHex, renderSha256, shellSha256, vtuSha256);
    }
}
