package com.geomine3d.api.auth.dto;

/** 登录响应。 */
public record LoginResponse(
        String accessToken,
        String tokenType,
        long expiresInSeconds,
        UserView user
) {
}
