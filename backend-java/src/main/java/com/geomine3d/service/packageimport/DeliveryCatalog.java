package com.geomine3d.service.packageimport;

import java.util.List;

/**
 * 交付包目录契约（catalog.json）的领域视图。
 *
 * <p>坐标约定（BREAKDOWN §1.1）：{@code originXm/originYm/originZm} 是真实工程坐标原点，
 * 单位米，z 为真实标高。{@code displayZScale} 只用于显示（正式包为 20），
 * 不参与任何几何计算、分析 DTO 或缓存键。</p>
 *
 * @param schemaVersion catalog 的 {@code schema_version}
 * @param variant       可选的包变体标识，作为版本默认 label
 * @param layers        目录对象，按 layerIndex 升序
 * @param originXm      工程原点 X（米）
 * @param originYm      工程原点 Y（米）
 * @param originZm      工程原点 Z（真实标高，米）
 * @param displayZScale 显示用竖向倍率（只影响显示）
 */
public record DeliveryCatalog(
        String schemaVersion,
        String variant,
        List<DeliveryLayer> layers,
        double originXm,
        double originYm,
        double originZm,
        double displayZScale
) {
    public DeliveryCatalog {
        layers = List.copyOf(layers);
    }
}
