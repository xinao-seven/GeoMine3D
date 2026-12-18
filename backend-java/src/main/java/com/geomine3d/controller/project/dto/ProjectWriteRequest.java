package com.geomine3d.controller.project.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 创建项目请求。crsKey 在项目产生密封版本后固定（W1 无密封接口，先按创建值保存）。 */
public record ProjectWriteRequest(
        @NotBlank(message = "name 不能为空")
        @Size(max = 160, message = "name 不能超过 160 字符")
        String name,

        @Size(max = 20000, message = "description 不能超过 20000 字符")
        String description,

        @NotBlank(message = "crsKey 不能为空")
        @Size(max = 100, message = "crsKey 不能超过 100 字符")
        String crsKey
) {
}
