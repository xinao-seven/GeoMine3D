package com.geomine3d.controller.bookmark.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/** 图层显示状态。objectCode 必须在该书签版本内存在且唯一，opacity∈[0,1]。 */
public record LayerStateView(
        @NotBlank(message = "layerStates[].objectCode 必填")
        @Size(max = 64, message = "layerStates[].objectCode 不能超过 64 字符") String objectCode,
        @NotNull(message = "layerStates[].visible 必填") Boolean visible,
        @NotNull(message = "layerStates[].opacity 必填") Double opacity
) {
}
