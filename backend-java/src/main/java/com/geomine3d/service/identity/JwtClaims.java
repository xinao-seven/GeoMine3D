package com.geomine3d.service.identity;

/**
 * 从 JWT 解析出的声明。账户是否禁用由认证过滤器在每次请求时回查数据库确认。
 */
public record JwtClaims(long userId, String username, Role role, long tokenVersion) {
}
