package com.geomine3d.auth;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.port.UserRepository;
import com.geomine3d.security.JwtService;
import com.geomine3d.service.identity.*;
import java.time.*;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class AccountSecurityTest {
    @Test void throttleSeparatesAccountAndSource() {
        LoginThrottle limiter = new LoginThrottle(Clock.fixed(Instant.EPOCH, ZoneOffset.UTC));
        for (int n = 0; n < 5; n++) limiter.failed("Alice", "a");
        assertThatThrownBy(() -> limiter.check("alice", "b")).isInstanceOf(DomainException.class);
        limiter.check("bob", "a");
        for (int n = 0; n < 15; n++) limiter.failed("u" + n, "a");
        assertThatThrownBy(() -> limiter.check("bob", "a")).isInstanceOf(DomainException.class);
        limiter.check("bob", "b");
    }

    @Test void rejectedAttemptsDoNotExtendLockOrLockOtherAccounts() {
        Clock clock = mock(Clock.class);
        var throttle = new LoginThrottle(clock);
        var controller = new com.geomine3d.controller.auth.AuthController(mock(AuthService.class), throttle);
        var http = new org.springframework.mock.web.MockHttpServletRequest();
        var request = new com.geomine3d.controller.auth.dto.LoginRequest("alice", "wrong");
        for (int n = 0; n < 5; n++) throttle.failed("alice", http.getRemoteAddr());
        when(clock.millis()).thenReturn(900L);
        for (int n = 0; n < 30; n++) {
            assertThatThrownBy(() -> controller.login(request, http)).isInstanceOf(DomainException.class);
        }
        throttle.check("bob", http.getRemoteAddr());
        when(clock.millis()).thenReturn(1000L);
        throttle.check("alice", http.getRemoteAddr());
        throttle.success("alice", http.getRemoteAddr());
        for (int n = 0; n < 19; n++) throttle.failed("shared" + n, http.getRemoteAddr());
        throttle.check("alice", http.getRemoteAddr());
    }

    @Test void logoutAndPasswordChangeInvalidateVersions() {
        var users = mock(UserRepository.class);
        var bcrypt = new BCryptPasswordEncoder(4);
        var jwt = new JwtService(UUID.randomUUID().toString(), Duration.ofMinutes(45), Clock.systemUTC());
        var service = new AuthService(users, bcrypt, jwt);
        String password = UUID.randomUUID().toString();
        var user = new AppUser(5, "test", bcrypt.encode(password), Role.ADMIN, true, Instant.now(), 8, true);
        when(users.findById(5)).thenReturn(Optional.of(user));
        assertThat(jwt.parse(jwt.issue(user).accessToken()).tokenVersion()).isEqualTo(8);
        service.logout(5);
        verify(users).update(user);
        assertThatThrownBy(() -> service.changePassword(5, password, password)).isInstanceOf(DomainException.class);
        service.changePassword(5, password, UUID.randomUUID().toString());
        verify(users).update(argThat(u -> !u.mustChangePassword() && !bcrypt.matches(password, u.passwordHash())));
        assertThat(Role.EDITOR.allows(Permission.VERSION_DELETE)).isFalse();
        assertThat(Role.EDITOR.allows(Permission.AUDIT_READ)).isFalse();
    }
    @Test void firstLoginBlockedUntilPasswordChangedAndOldVersionRejected() throws Exception {
        var users = mock(UserRepository.class);
        var jwt = new JwtService(UUID.randomUUID().toString(), Duration.ofMinutes(45), Clock.systemUTC());
        var entry = mock(com.geomine3d.security.RestAuthenticationEntryPoint.class);
        var filter = new com.geomine3d.security.JwtAuthenticationFilter(jwt, users, entry);
        var user = new AppUser(1, "admin", "hash", Role.ADMIN, true, Instant.now(), 1, true);
        var request = new org.springframework.mock.web.MockHttpServletRequest("GET", "/api/v1/projects");
        request.addHeader("Authorization", "Bearer " + jwt.issue(user).accessToken());
        var response = new org.springframework.mock.web.MockHttpServletResponse();
        var chain = mock(jakarta.servlet.FilterChain.class);
        when(users.findById(1)).thenReturn(Optional.of(user));
        filter.doFilter(request, response, chain);
        verifyNoInteractions(chain);
        when(users.findById(1)).thenReturn(Optional.of(new AppUser(1, "admin", "new",
                Role.ADMIN, true, user.createdAt(), 2, false)));
        filter.doFilter(request, response, chain);
        verifyNoInteractions(chain);
        verify(entry, times(2)).commence(eq(request), eq(response), any());
    }
}
