package com.geomine3d.service.bookmark;

/**
 * 相机位姿（BREAKDOWN §2.3）。
 *
 * <p>{@code positionM} 与 {@code targetM} 为工程坐标；{@code up} 为单位向量且不能与视线共线；
 * {@code zoom} 为正数。保存后恢复时原样回放，不做显示倍率换算。</p>
 */
public record CameraState(Point3 positionM, Point3 targetM, Point3 up, double zoom) {
}
