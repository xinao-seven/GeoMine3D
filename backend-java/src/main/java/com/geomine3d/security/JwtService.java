package com.geomine3d.security;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.JwtClaims;
import com.geomine3d.service.identity.Role;
import com.geomine3d.port.TokenIssuer;
import com.geomine3d.config.AppProperties;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.ExpiredJwtException;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.JwtParser;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;

/**
 * JWT 签发与校验（HS256）。
 *
 * <p>令牌声明：sub=账户 id，username、role 为辅助声明。每次请求仍会回查数据库确认
 * 账户存在且启用，因此禁用账号后旧令牌立即失效。</p>
 */
@Component
public class JwtService implements TokenIssuer {

    private static final int MIN_SECRET_BYTES = 32; // HS256 最低要求 256 bit

    private final SecretKey key;
    private final Duration ttl;
    private final Clock clock;
    private final JwtParser parser;

    @Autowired
    public JwtService(AppProperties properties, Clock clock) {
        this(properties.security().jwt().secret(), properties.security().jwt().ttl(), clock);
    }

    /** 便于单元测试注入固定时钟或不同密钥。 */
    public JwtService(String secret, Duration ttl, Clock clock) {
        if (secret == null || secret.getBytes(StandardCharsets.UTF_8).length < MIN_SECRET_BYTES) {
            throw new IllegalStateException("app.security.jwt.secret 至少需要 " + MIN_SECRET_BYTES + " 字节");
        }
        if (ttl == null || ttl.isNegative() || ttl.isZero()) {
            throw new IllegalStateException("app.security.jwt.ttl 必须为正时长");
        }
        if (ttl.compareTo(Duration.ofMinutes(30)) < 0 || ttl.compareTo(Duration.ofHours(1)) > 0) {
            throw new IllegalStateException("JWT_TTL must be 30..60 minutes");
        }
        this.key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        this.ttl = ttl;
        this.clock = clock;
        this.parser = Jwts.parser()
                .verifyWith(key)
                .clock(() -> Date.from(clock.instant()))
                .build();
    }

    @Override
    public IssuedToken issue(AppUser user) {
        Instant now = clock.instant();
        String token = Jwts.builder()
                .subject(Long.toString(user.id()))
                .claim("ver", user.tokenVersion())
                .claim("username", user.username())
                .claim("role", user.role().name())
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(ttl)))
                .signWith(key)
                .compact();
        return new IssuedToken(token, "Bearer", ttl.toSeconds());
    }

    /**
     * 解析并校验签名与有效期。
     *
     * @throws DomainException AUTH_REQUIRED（过期或签名/格式无效）
     */
    public JwtClaims parse(String token) {
        try {
            Claims claims = parser.parseSignedClaims(token).getPayload();
            long userId = Long.parseLong(claims.getSubject());
            String username = claims.get("username", String.class);
            Role role = Role.valueOf(claims.get("role", String.class));
            return new JwtClaims(userId, username, role, claims.get("ver", Long.class) == null ? -1 : claims.get("ver", Long.class));
        } catch (ExpiredJwtException e) {
            throw new DomainException(ErrorCode.AUTH_REQUIRED, "认证令牌已过期");
        } catch (JwtException | IllegalArgumentException e) {
            throw new DomainException(ErrorCode.AUTH_REQUIRED, "认证令牌无效");
        }
    }
}
