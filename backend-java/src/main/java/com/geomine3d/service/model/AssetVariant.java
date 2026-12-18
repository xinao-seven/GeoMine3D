package com.geomine3d.service.model;

/**
 * 资产文件轨道。渲染轨与壳轨必须存在，VTU 为追溯用途、可选。
 */
public enum AssetVariant {
    RENDER("model/gltf-binary"),
    SHELL("model/gltf-binary"),
    VTU("application/octet-stream");

    private final String contentType;

    AssetVariant(String contentType) {
        this.contentType = contentType;
    }

    public String contentType() {
        return contentType;
    }

    public static AssetVariant parse(String raw) {
        if (raw == null) {
            return null;
        }
        return switch (raw.trim().toLowerCase()) {
            case "render" -> RENDER;
            case "shell" -> SHELL;
            case "vtu" -> VTU;
            default -> null;
        };
    }
}
