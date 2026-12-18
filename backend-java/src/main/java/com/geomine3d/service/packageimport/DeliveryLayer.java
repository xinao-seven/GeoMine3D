package com.geomine3d.service.packageimport;

/**
 * catalog.json 中的一个目录对象（正式包为八个层）。
 *
 * @param code       对象编码，版本内唯一；请求/分析都用它关联资产
 * @param layerIndex 层序，从 1 连续
 * @param name       中文层名（catalog 的 {@code name_cn}）
 * @param kind       可选，explicit/implicit 等
 * @param colorHex   归一化为小写 {@code #rrggbb}
 * @param renderPath 渲染轨 GLB 的包内规范化相对路径
 * @param shellPath  闭合壳 GLB 的包内规范化相对路径（约定 {@code shells/<code>_shell.glb}）
 */
public record DeliveryLayer(
        String code,
        int layerIndex,
        String name,
        String kind,
        String colorHex,
        String renderPath,
        String shellPath
) {
}
