package com.geomine3d.controller.project.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * 修改项目请求。字段为 null 表示不变；要清空 description 请传空字符串。
 * expectedRevision 必填，用于乐观并发控制。
 */
public record ProjectPatchRequest(
        @Size(max = 160, message = "name 不能超过 160 字符") String name,
        @Size(max = 20000, message = "description 不能超过 20000 字符") String description,
        @NotNull(message = "expectedRevision 不能为空")
        @Min(value = 0, message = "expectedRevision 不能为负")
        Long expectedRevision
) {
}
