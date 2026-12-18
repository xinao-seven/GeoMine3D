package com.geomine3d.service.modeling;

/**
 * 一个规范化层段（层顶/层底埋深，单位米，自孔口向下累计）。
 *
 * @param boreholeId   规范化孔号（取位置表中的原始孔号，已去首尾空白）
 * @param layerName    地层名称（已去首尾空白）
 * @param topDepthM    层顶埋深
 * @param bottomDepthM 层底埋深
 */
public record NormalizedInterval(
        String boreholeId,
        String layerName,
        double topDepthM,
        double bottomDepthM
) {

    /** 层厚（米）；零厚层段返回 0。 */
    public double thicknessM() {
        return bottomDepthM - topDepthM;
    }
}
