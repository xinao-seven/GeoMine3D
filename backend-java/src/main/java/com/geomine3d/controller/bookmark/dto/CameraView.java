package com.geomine3d.controller.bookmark.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;

/**
 * 相机位姿（BREAKDOWN §2.3）：positionM/targetM 不重合，up 为单位向量且不与视线共线，zoom&gt;0。
 * 具体数值约束由 domain 统一校验并返回可定位 details。
 */
public record CameraView(
        @NotNull(message = "camera.positionM 必填") @Valid Vec3View positionM,
        @NotNull(message = "camera.targetM 必填") @Valid Vec3View targetM,
        @NotNull(message = "camera.up 必填") @Valid Vec3View up,
        @NotNull(message = "camera.zoom 必填") Double zoom
) {
}
