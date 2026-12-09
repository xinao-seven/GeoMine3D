package com.geomine3d.infra.config;

import com.geomine3d.domain.port.ObjectStore;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.stereotype.Component;

/**
 * readiness 的对象存储探针：MinIO 桶是否存在且可访问；内存实现恒为 UP（测试环境）。
 */
@Component("objectStoreHealthIndicator")
public class ObjectStoreHealthIndicator implements HealthIndicator {

    private final ObjectStore objectStore;

    public ObjectStoreHealthIndicator(ObjectStore objectStore) {
        this.objectStore = objectStore;
    }

    @Override
    public Health health() {
        try {
            return objectStore.healthy()
                    ? Health.up().build()
                    : Health.down().withDetail("store", "unavailable").build();
        } catch (Exception e) {
            return Health.down(e).build();
        }
    }
}
