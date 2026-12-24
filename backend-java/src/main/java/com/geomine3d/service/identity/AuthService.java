package com.geomine3d.service.identity;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.port.TokenIssuer;
import com.geomine3d.port.UserRepository;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * 登录与当前用户用例。
 *
 * <p>错误凭据与禁用账号统一返回 {@code INVALID_CREDENTIALS}，避免账户枚举。
 * JWT 有效期由 {@code app.security.jwt.ttl} 决定。</p>
 */
@Service
public class AuthService {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final String dummyHash;
    private final TokenIssuer tokenIssuer;

    public AuthService(UserRepository userRepository,
                       PasswordEncoder passwordEncoder,
                       TokenIssuer tokenIssuer) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        dummyHash = passwordEncoder.encode(java.util.UUID.randomUUID().toString());
        this.tokenIssuer = tokenIssuer;
    }

    public LoginResult login(String username, String password) {
        AppUser user = userRepository.findByUsername(username == null ? "" : username.trim())
                .orElse(null);
        boolean matches = password != null && password.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= 72
                && passwordEncoder.matches(password,
                user == null ? dummyHash : user.passwordHash());
        if (user == null || !user.enabled() || !matches) {
            throw new DomainException(ErrorCode.INVALID_CREDENTIALS, "用户名或密码错误");
        }
        TokenIssuer.IssuedToken token = tokenIssuer.issue(user);
        return new LoginResult(token.accessToken(), token.tokenType(), token.expiresInSeconds(), user);
    }

    /** 当前账户必须仍然存在且启用（禁用后旧令牌立即失效）。 */
    public AppUser me(long userId) {
        return userRepository.findById(userId)
                .filter(AppUser::enabled)
                .orElseThrow(() -> new DomainException(ErrorCode.AUTH_REQUIRED, "账户不存在或已禁用"));
    }

    public void logout(long id) {
        userRepository.update(me(id));
    }

    public void changePassword(long id, String current, String next) {
        AppUser user = me(id);
        if (current == null || current.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 72
                || !passwordEncoder.matches(current, user.passwordHash())) {
            throw new DomainException(ErrorCode.INVALID_CREDENTIALS, "原密码错误");
        }
        if (next == null || next.isBlank() || next.length() < 12
                || next.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 72
                || passwordEncoder.matches(next, user.passwordHash())) {
            throw DomainException.invalid("请使用不同的新密码，至少 12 个字符且不超过 72 字节", java.util.List.of());
        }
        userRepository.update(new AppUser(id, user.username(), passwordEncoder.encode(next), user.role(),
                true, user.createdAt(), user.tokenVersion(), false));
        org.slf4j.LoggerFactory.getLogger(AuthService.class).info("PASSWORD_CHANGE id={}", id);
    }

    public record LoginResult(String accessToken, String tokenType, long expiresInSeconds, AppUser user) {
    }
}
