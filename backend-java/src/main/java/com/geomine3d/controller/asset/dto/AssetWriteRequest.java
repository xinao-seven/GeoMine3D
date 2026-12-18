package com.geomine3d.controller.asset.dto;

import com.geomine3d.service.model.AssetMetadata;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * multipart 请求中的 metadata 部分。
 *
 * <p>创建时 code/layerIndex/name/colorHex 由 domain 强制必填；
 * 修改时 null 字段表示不变，因此这里只用 {@code @Size/@Pattern}（对 null 放行）。</p>
 */
public record AssetWriteRequest(
        @Size(max = 64, message = "code 不能超过 64 字符") String code,
        Integer layerIndex,
        @Size(max = 160, message = "name 不能超过 160 字符") String name,
        @Size(max = 40, message = "kind 不能超过 40 字符") String kind,
        @Pattern(regexp = "^#[0-9A-Fa-f]{6}$", message = "colorHex 必须为 #RRGGBB") String colorHex
) {
    public AssetMetadata toMetadata() {
        return new AssetMetadata(code, layerIndex, name, kind, colorHex);
    }
}
