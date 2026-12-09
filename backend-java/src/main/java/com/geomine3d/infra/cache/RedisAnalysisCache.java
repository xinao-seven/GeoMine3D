package com.geomine3d.infra.cache;

import com.geomine3d.domain.port.AnalysisCache;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 基于 Redis 的分析结果热缓存（W4-04）。
 *
 * <p><b>降级策略：</b>所有 Redis 异常都在本类内部吞掉，向上只表现为“未命中”。
 * 连接失败后进入一个短暂抑制窗口（默认 10 s），窗口内不再尝试 Redis，
 * 避免每个请求都等 2 s 连接超时——这是“Redis 不可用时直算且不报错”
 * 能够保持低延迟的关键。窗口结束后的第一次访问会重试，成功则恢复正常缓存，
 * 日志只记录一次故障与一次恢复，避免刷屏。</p>
 */
public class RedisAnalysisCache implements AnalysisCache {

    private static final Logger log = LoggerFactory.getLogger(RedisAnalysisCache.class);
    /** 与其它服务的键空间隔离；后接 {@code :analysis:<sha256>}。 */
    public static final String DEFAULT_KEY_PREFIX = "geomine3d";

    private final StringRedisTemplate redis;
    private final boolean enabled;
    private final String redisPrefix;
    private final long backoffMillis;
    private final AtomicLong suppressedUntil = new AtomicLong(0L);
    private final AtomicBoolean failureLogged = new AtomicBoolean(false);

    public RedisAnalysisCache(StringRedisTemplate redis, boolean enabled, String keyPrefix,
                              Duration failureBackoff) {
        this.redis = redis;
        this.enabled = enabled;
        String prefix = keyPrefix == null || keyPrefix.isBlank() ? DEFAULT_KEY_PREFIX : keyPrefix.trim();
        this.redisPrefix = prefix + ":analysis:";
        this.backoffMillis = failureBackoff == null || failureBackoff.isNegative()
                ? Duration.ofSeconds(10).toMillis() : failureBackoff.toMillis();
    }

    @Override
    public Optional<String> get(String fingerprint) {
        if (!enabled || suppressed()) {
            return Optional.empty();
        }
        try {
            String payload = redis.opsForValue().get(redisKey(fingerprint));
            recovered();
            return Optional.ofNullable(payload);
        } catch (RuntimeException e) {
            degraded("读取", e);
            return Optional.empty();
        }
    }

    @Override
    public void put(String fingerprint, String payload, Duration ttl) {
        if (!enabled || payload == null || suppressed()) {
            return;
        }
        try {
            redis.opsForValue().set(redisKey(fingerprint), payload, ttl);
            recovered();
        } catch (RuntimeException e) {
            degraded("写入", e);
        }
    }

    @Override
    public boolean enabled() {
        return enabled;
    }

    /** Redis 物理键：{@code <prefix>:analysis:<sha256 指纹>}。 */
    public String redisKey(String fingerprint) {
        return redisPrefix + fingerprint;
    }

    /** 当前是否处于故障抑制窗口（测试与诊断用）。 */
    public boolean suppressed() {
        return System.currentTimeMillis() < suppressedUntil.get();
    }

    private void degraded(String action, RuntimeException e) {
        long now = System.currentTimeMillis();
        suppressedUntil.set(now + backoffMillis);
        if (failureLogged.compareAndSet(false, true)) {
            log.warn("Redis 分析缓存{}失败，{} ms 内降级为直算：{}",
                    action, backoffMillis, e.getMessage());
        }
    }

    private void recovered() {
        if (failureLogged.compareAndSet(true, false)) {
            log.info("Redis 分析缓存已恢复");
        }
    }
}
