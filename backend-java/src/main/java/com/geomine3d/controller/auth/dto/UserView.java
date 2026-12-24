package com.geomine3d.controller.auth.dto;

import com.geomine3d.service.identity.AppUser;

import java.time.Instant;

/** 账户对外视图（不含密码哈希）。 */
public record UserView(
        String id,
        String username,
        String role,
        boolean enabled,
        boolean mustChangePassword,
        Instant createdAt
) {
    public static UserView from(AppUser user) {
        return new UserView(
                Long.toString(user.id()),
                user.username(),
                user.role().name(),
                user.enabled(),
                user.mustChangePassword(),
                user.createdAt());
    }
}
