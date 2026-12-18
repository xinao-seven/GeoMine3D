package com.geomine3d.service.identity;

/**
 * 通过 JWT 认证后的当前用户（存放在 SecurityContext 的 principal）。
 */
public record AuthenticatedUser(long id, String username, Role role) {
}
