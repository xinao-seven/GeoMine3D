package com.geomine3d.service.identity;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.port.UserRepository;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;

/**
 * 账户管理用例（仅 ADMIN 可调用，权限在 api 层声明）。
 *
 * <p>W1 的初始化 ADMIN 由 {@code AdminBootstrapRunner} 在启动时按配置创建；
 * 本服务提供后续新增/禁用/改角色/重置密码的基础能力。</p>
 */
@Service
public class UserService {

    private static final int MIN_PASSWORD_LENGTH = 8;
    private static final int MAX_PASSWORD_LENGTH = 72; // BCrypt 只使用前 72 字节

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final Clock clock;

    public UserService(UserRepository userRepository, PasswordEncoder passwordEncoder, Clock clock) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.clock = clock;
    }

    public List<AppUser> list() {
        return userRepository.findAll();
    }

    public AppUser get(long id) {
        return userRepository.findById(id)
                .orElseThrow(() -> DomainException.notFound("账户不存在"));
    }

    public AppUser create(String username, String rawPassword, Role role) {
        String normalized = username == null ? "" : username.trim();
        if (normalized.isEmpty() || normalized.length() > 100) {
            throw DomainException.invalid("用户名长度必须在 1..100 之间",
                    List.of(FieldIssue.of("username", "1..100", normalized, "LENGTH_INVALID")));
        }
        if (role == null) {
            throw DomainException.invalid("角色不能为空", List.of(FieldIssue.of("role", "NOT_NULL")));
        }
        validatePassword(rawPassword);
        if (userRepository.findByUsername(normalized).isPresent()) {
            throw new DomainException(ErrorCode.USERNAME_EXISTS, "用户名已存在");
        }
        AppUser user = new AppUser(0, normalized, passwordEncoder.encode(rawPassword), role, true,
                Instant.now(clock));
        AppUser created = userRepository.insert(user);
        org.slf4j.LoggerFactory.getLogger(UserService.class).info("USER_CREATE id={}", created.id());
        return created;
    }

    public AppUser update(long id, Role role, Boolean enabled, String rawPassword) {
        AppUser current = get(id);
        Role newRole = role == null ? current.role() : role;
        boolean newEnabled = enabled == null ? current.enabled() : enabled;
        String newHash = current.passwordHash();
        if (rawPassword != null) {
            validatePassword(rawPassword);
            newHash = passwordEncoder.encode(rawPassword);
        }
        AppUser updated = new AppUser(current.id(), current.username(), newHash, newRole, newEnabled,
                current.createdAt(), current.tokenVersion(), current.mustChangePassword());
        userRepository.update(updated);
        org.slf4j.LoggerFactory.getLogger(UserService.class).info("USER_UPDATE id={}", id);
        return updated;
    }

    private void validatePassword(String rawPassword) {
        if (rawPassword == null
                || rawPassword.length() < MIN_PASSWORD_LENGTH
                || rawPassword.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > MAX_PASSWORD_LENGTH) {
            throw DomainException.invalid("密码长度必须在 " + MIN_PASSWORD_LENGTH + ".."
                            + MAX_PASSWORD_LENGTH + " 之间",
                    List.of(FieldIssue.of("password", "LENGTH_RANGE")));
        }
    }
}
