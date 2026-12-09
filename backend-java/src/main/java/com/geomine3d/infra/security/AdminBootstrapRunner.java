package com.geomine3d.infra.security;

import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.identity.Role;
import com.geomine3d.domain.port.UserRepository;
import com.geomine3d.infra.config.AppProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Instant;

/**
 * 启动时创建初始 ADMIN（对应 Q08 业主决策：由配置/启动脚本创建）。
 *
 * <p>幂等：若同名账户已存在则不改动（不会重置密码、不会提权已有账户）。
 * 生产环境应通过 ADMIN_USERNAME / ADMIN_PASSWORD 环境变量注入。</p>
 */
@Component
public class AdminBootstrapRunner implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(AdminBootstrapRunner.class);

    private final AppProperties properties;
    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final Clock clock;

    public AdminBootstrapRunner(AppProperties properties, UserRepository userRepository,
                                PasswordEncoder passwordEncoder, Clock clock) {
        this.properties = properties;
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.clock = clock;
    }

    @Override
    public void run(ApplicationArguments args) {
        AppProperties.Bootstrap.Admin admin = properties.bootstrap() == null
                ? null : properties.bootstrap().admin();
        if (admin == null || !admin.enabled()) {
            return;
        }
        String username = admin.username() == null || admin.username().isBlank()
                ? "admin" : admin.username().trim();
        if (userRepository.findByUsername(username).isPresent()) {
            log.info("初始 ADMIN 账户已存在，跳过创建: {}", username);
            return;
        }
        if (admin.password() == null || admin.password().length() < 8) {
            throw new IllegalStateException("ADMIN_PASSWORD 至少需要 8 个字符");
        }
        userRepository.insert(new AppUser(0, username,
                passwordEncoder.encode(admin.password()), Role.ADMIN, true, Instant.now(clock)));
        log.info("已创建初始 ADMIN 账户: {}", username);
    }
}
