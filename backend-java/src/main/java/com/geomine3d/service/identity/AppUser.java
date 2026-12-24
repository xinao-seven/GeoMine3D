package com.geomine3d.service.identity;

import java.time.Instant;

/**
 * 账户领域对象。密码只保存 BCrypt 哈希，明文永不落库。
 */
public record AppUser(
        long id,
        String username,
        String passwordHash,
        Role role,
        boolean enabled,
        Instant createdAt,
        long tokenVersion,
        boolean mustChangePassword
) {
    public AppUser(long id, String username, String passwordHash, Role role, boolean enabled, Instant createdAt) {
        this(id, username, passwordHash, role, enabled, createdAt, 0, false);
    }

    public AppUser withRole(Role newRole) {
        return new AppUser(id, username, passwordHash, newRole, enabled, createdAt, tokenVersion, mustChangePassword);
    }

    public AppUser withEnabled(boolean newEnabled) {
        return new AppUser(id, username, passwordHash, role, newEnabled, createdAt, tokenVersion, mustChangePassword);
    }

    public AppUser withPasswordHash(String newHash) {
        return new AppUser(id, username, newHash, role, enabled, createdAt, tokenVersion, mustChangePassword);
    }
}
