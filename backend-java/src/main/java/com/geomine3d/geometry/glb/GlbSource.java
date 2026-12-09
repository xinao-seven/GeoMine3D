package com.geomine3d.geometry.glb;

/**
 * GLB 来源描述：用于把结构错误定位回交付包中的对象与文件。
 *
 * @param objectCode   目录对象编码（catalog.json 的 {@code layers[].code}）
 * @param relativePath 交付包内的规范化相对路径（例如 {@code shells/L06_shell.glb}）
 */
public record GlbSource(String objectCode, String relativePath) {
}
