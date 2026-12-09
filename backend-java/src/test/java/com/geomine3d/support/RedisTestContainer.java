package com.geomine3d.support;

import org.testcontainers.containers.GenericContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * 缓存专项测试使用的 Redis 7 Testcontainers 实例。
 *
 * <p>只有引用本类的测试才启动容器；其余测试在 {@code application-test.yml}
 * 中关闭缓存，不需要 Redis。镜像与生产 Compose 保持一致（redis:7-alpine）。</p>
 */
public final class RedisTestContainer {

    public static final int REDIS_PORT = 6379;

    public static final GenericContainer<?> INSTANCE =
            new GenericContainer<>(DockerImageName.parse("redis:7-alpine"))
                    .withExposedPorts(REDIS_PORT)
                    .withCommand("redis-server", "--appendonly", "no");

    static {
        INSTANCE.start();
    }

    private RedisTestContainer() {
    }

    public static String host() {
        return INSTANCE.getHost();
    }

    public static int port() {
        return INSTANCE.getMappedPort(REDIS_PORT);
    }
}
