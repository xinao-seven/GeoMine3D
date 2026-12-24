package com.geomine3d.security;

import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.Role;
import com.geomine3d.port.UserRepository;
import com.geomine3d.config.AppProperties;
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
 * <p>幂等：仅轮换一次迁移前的启用管理员，禁止提权。
 * 生产环境应通过 ADMIN_USERNAME / ADMIN_PASSWORD 环境变量注入。</p>
 */
@Component
public class AdminBootstrapRunner implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(AdminBootstrapRunner.class);

    @org.springframework.beans.factory.annotation.Value("${app.bootstrap.require-change:true}")
    private boolean requireChange = true;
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
        boolean production = requireChange;
        AppUser existing = userRepository.findByUsername(username).orElse(null);
        if (existing != null && (!production || existing.tokenVersion() != 0)) return;
        if (admin.password() == null || admin.password().length() < (production ? 32 : 8)) {
            throw new IllegalStateException("Invalid bootstrap password");
        }
        String hash = passwordEncoder.encode(admin.password());
        if (existing == null) {
            userRepository.insert(new AppUser(0, username, hash, Role.ADMIN, true, Instant.now(clock),
                    1, production));
        } else {
            if (existing.role() != Role.ADMIN || !existing.enabled()) {
                throw new IllegalStateException("Check bootstrap administrator account");
            }
            userRepository.update(new AppUser(existing.id(), username, hash, Role.ADMIN, true,
                    existing.createdAt(), existing.tokenVersion(), true));
        }
        log.info("ADMIN_BOOTSTRAP completed");
    }
}
