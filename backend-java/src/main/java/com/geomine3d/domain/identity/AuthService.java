package com.geomine3d.domain.identity;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.TokenIssuer;
import com.geomine3d.domain.port.UserRepository;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * 登录与当前用户用例。
 *
 * <p>错误凭据与禁用账号统一返回 {@code INVALID_CREDENTIALS}，避免账户枚举。
 * JWT 有效期由 {@code app.security.jwt.ttl} 决定（W1 业主决策：24 小时、不续期）。</p>
 */
@Service
public class AuthService {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final TokenIssuer tokenIssuer;

    public AuthService(UserRepository userRepository,
                       PasswordEncoder passwordEncoder,
                       TokenIssuer tokenIssuer) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.tokenIssuer = tokenIssuer;
    }

    public LoginResult login(String username, String password) {
        AppUser user = userRepository.findByUsername(username == null ? "" : username.trim())
                .orElse(null);
        if (user == null
                || !user.enabled()
                || password == null
                || !passwordEncoder.matches(password, user.passwordHash())) {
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

    public record LoginResult(String accessToken, String tokenType, long expiresInSeconds, AppUser user) {
    }
}
