package com.geomine3d.infra.config;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.stereotype.Component;

/**
 * readiness 的 Flyway 就绪探针：必须已有成功迁移且不存在待应用迁移。
 * 应用启动时 Flyway 已执行；本探针用于持续反映迁移状态。
 */
@Component("schemaHealthIndicator")
public class SchemaHealthIndicator implements HealthIndicator {

    private final Flyway flyway;

    public SchemaHealthIndicator(Flyway flyway) {
        this.flyway = flyway;
    }

    @Override
    public Health health() {
        try {
            MigrationInfo current = flyway.info().current();
            MigrationInfo[] pending = flyway.info().pending();
            if (current == null) {
                return Health.down().withDetail("reason", "尚未应用任何 Flyway 迁移").build();
            }
            if (pending.length > 0) {
                return Health.down()
                        .withDetail("reason", "存在待应用迁移")
                        .withDetail("pending", pending.length)
                        .build();
            }
            return Health.up()
                    .withDetail("version", String.valueOf(current.getVersion()))
                    .withDetail("description", current.getDescription())
                    .build();
        } catch (Exception e) {
            return Health.down(e).build();
        }
    }
}
