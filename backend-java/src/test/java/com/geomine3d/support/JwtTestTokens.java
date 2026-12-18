package com.geomine3d.support;

import com.geomine3d.service.identity.Role;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;

/** 测试用 JWT 构造器：可签发过期令牌或错误密钥令牌。 */
public final class JwtTestTokens {

    private JwtTestTokens() {
    }

    public static String token(String secret, long userId, String username, Role role,
                               Instant issuedAt, Duration ttl) {
        SecretKey key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        return Jwts.builder()
                .subject(Long.toString(userId))
                .claim("username", username)
                .claim("role", role.name())
                .issuedAt(Date.from(issuedAt))
                .expiration(Date.from(issuedAt.plus(ttl)))
                .signWith(key)
                .compact();
    }
}
