package com.geomine3d.auth;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.identity.JwtClaims;
import com.geomine3d.domain.identity.Role;
import com.geomine3d.infra.security.JwtService;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** JWT 签发/校验：正常、过期、错误签名、弱密钥。 */
class JwtServiceTest {

    private static final String SECRET = "unit-test-secret-key-0123456789abcdef";
    private static final String OTHER_SECRET = "another-test-secret-key-0123456789abcdef";
    private static final Instant T0 = Instant.parse("2026-01-01T00:00:00Z");

    private AppUser user() {
        return new AppUser(7L, "alice", "hash", Role.EDITOR, true, T0);
    }

    @Test
    void issuesBearerTokenWith24HourTtlAndParsesClaims() {
        JwtService service = new JwtService(SECRET, Duration.ofHours(24), Clock.fixed(T0, ZoneOffset.UTC));

        JwtService.IssuedToken issued = service.issue(user());

        assertThat(issued.tokenType()).isEqualTo("Bearer");
        assertThat(issued.expiresInSeconds()).isEqualTo(86_400);
        JwtClaims claims = service.parse(issued.accessToken());
        assertThat(claims.userId()).isEqualTo(7L);
        assertThat(claims.username()).isEqualTo("alice");
        assertThat(claims.role()).isEqualTo(Role.EDITOR);
    }

    @Test
    void rejectsExpiredToken() {
        String token = new JwtService(SECRET, Duration.ofHours(1), Clock.fixed(T0, ZoneOffset.UTC))
                .issue(user()).accessToken();

        Clock twoHoursLater = Clock.fixed(T0.plus(Duration.ofHours(2)), ZoneOffset.UTC);
        JwtService verifier = new JwtService(SECRET, Duration.ofHours(1), twoHoursLater);

        assertThatThrownBy(() -> verifier.parse(token))
                .isInstanceOfSatisfying(DomainException.class,
                        ex -> assertThat(ex.errorCode()).isEqualTo(ErrorCode.AUTH_REQUIRED));
    }

    @Test
    void rejectsTokenSignedWithAnotherKey() {
        String token = new JwtService(SECRET, Duration.ofHours(24), Clock.fixed(T0, ZoneOffset.UTC))
                .issue(user()).accessToken();
        JwtService verifier = new JwtService(OTHER_SECRET, Duration.ofHours(24),
                Clock.fixed(T0, ZoneOffset.UTC));

        assertThatThrownBy(() -> verifier.parse(token))
                .isInstanceOfSatisfying(DomainException.class,
                        ex -> assertThat(ex.errorCode()).isEqualTo(ErrorCode.AUTH_REQUIRED));
    }

    @Test
    void rejectsSecretShorterThan32Bytes() {
        assertThatThrownBy(() -> new JwtService("too-short", Duration.ofHours(24),
                Clock.fixed(T0, ZoneOffset.UTC)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("32");
    }
}
