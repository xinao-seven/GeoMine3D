package com.geomine3d.controller.auth.dto;

import com.geomine3d.service.identity.Role;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/** 新建账户请求（仅 ADMIN）。 */
public record UserCreateRequest(
        @NotBlank(message = "username 不能为空")
        @Size(max = 100, message = "username 不能超过 100 字符")
        String username,

        @NotBlank(message = "password 不能为空")
        @Size(min = 8, max = 72, message = "password 长度必须在 8..72 之间")
        String password,

        @NotNull(message = "role 不能为空")
        Role role
) {
}
