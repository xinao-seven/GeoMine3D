package com.geomine3d.infra.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * 应用自有配置（app.*）。密钥、管理员初始密码等敏感项一律通过环境变量注入。
 */
@ConfigurationProperties(prefix = "app")
public record AppProperties(Security security, Bootstrap bootstrap, ObjectStoreSettings objectStore) {

    public record Security(Jwt jwt) {
        public record Jwt(String secret, Duration ttl) {
        }
    }

    public record Bootstrap(Admin admin) {
        public record Admin(boolean enabled, String username, String password) {
        }
    }

    public record ObjectStoreSettings(String type, String endpoint, String accessKey,
                                      String secretKey, String bucket) {
    }
}
