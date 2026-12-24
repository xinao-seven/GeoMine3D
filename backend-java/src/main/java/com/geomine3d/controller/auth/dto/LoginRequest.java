package com.geomine3d.controller.auth.dto;

import jakarta.validation.constraints.NotBlank;

/** 登录请求。 */
public record LoginRequest(
        @NotBlank(message = "username 不能为空") @jakarta.validation.constraints.Size(max=100) String username,
        @NotBlank(message = "password 不能为空") @jakarta.validation.constraints.Size(max=72) String password
) {
}
