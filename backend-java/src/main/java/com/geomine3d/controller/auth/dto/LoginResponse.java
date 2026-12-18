package com.geomine3d.controller.auth.dto;

/** 登录响应。 */
public record LoginResponse(
        String accessToken,
        String tokenType,
        long expiresInSeconds,
        UserView user
) {
}
