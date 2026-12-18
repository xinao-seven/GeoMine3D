package com.geomine3d.service.bookmark;

/**
 * 书签端点：项目 CRS 下的真实工程坐标（米）。
 *
 * <p>与剖面分析接口一致，书签保存的是真实坐标，不是 GLB 局部坐标；
 * 前端恢复时再按版本原点换算，显示倍率不参与。</p>
 */
public record Point2(double x, double y) {
}
