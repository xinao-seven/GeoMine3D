package com.geomine3d.controller.version.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 创建草稿版本请求。 */
public record VersionCreateRequest(
        @NotBlank(message = "label 不能为空")
        @Size(max = 120, message = "label 不能超过 120 字符")
        String label
) {
}
