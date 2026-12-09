package com.geomine3d.analysis;

import com.geomine3d.infra.cache.RedisAnalysisCache;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.time.Duration;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * W4-04 Redis 热层：正常读写、停机和故障抑制。
 */
class RedisAnalysisCacheTest {

    private StringRedisTemplate redis;
    private ValueOperations<String, String> values;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        redis = mock(StringRedisTemplate.class);
        values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
    }

    @Test
    void readsValueFromNamespacedKey() {
        when(values.get("geomine3d:analysis:abc")).thenReturn("{\"value\":1}");
        RedisAnalysisCache cache = cache(true, Duration.ofSeconds(10));

        Optional<String> payload = cache.get("abc");

        assertThat(payload).contains("{\"value\":1}");
        assertThat(cache.redisKey("abc")).isEqualTo("geomine3d:analysis:abc");
    }

    @Test
    void writesValueWithTtl() {
        RedisAnalysisCache cache = cache(true, Duration.ofSeconds(10));

        cache.put("abc", "{\"value\":1}", Duration.ofMinutes(5));

        verify(values).set("geomine3d:analysis:abc", "{\"value\":1}", Duration.ofMinutes(5));
    }

    @Test
    void redisDownDegradesToMissWithoutThrowingAndSuppressesRetries() {
        when(values.get(anyString())).thenThrow(new RedisConnectionFailureException("down"));
        RedisAnalysisCache cache = cache(true, Duration.ofSeconds(30));

        assertThat(cache.get("abc")).isEmpty();
        assertThat(cache.suppressed()).isTrue();
        // 抑制窗口内不再访问 Redis：每个请求都等连接超时会拖慢直算降级。
        assertThat(cache.get("abc")).isEmpty();
        verify(values, times(1)).get(anyString());
    }

    @Test
    void writeFailureIsSwallowed() {
        doThrow(new RedisConnectionFailureException("down"))
                .when(values).set(anyString(), anyString(), any(Duration.class));
        RedisAnalysisCache cache = cache(true, Duration.ofSeconds(30));

        assertThatCode(() -> cache.put("abc", "{}", Duration.ofMinutes(1)))
                .doesNotThrowAnyException();
        assertThat(cache.suppressed()).isTrue();
    }

    @Test
    void disabledCacheDoesNotTouchRedis() {
        RedisAnalysisCache cache = cache(false, Duration.ofSeconds(10));

        assertThat(cache.get("abc")).isEmpty();
        cache.put("abc", "{}", Duration.ofMinutes(1));

        assertThat(cache.enabled()).isFalse();
        verifyNoInteractions(redis);
    }

    private RedisAnalysisCache cache(boolean enabled, Duration backoff) {
        return new RedisAnalysisCache(redis, enabled, "geomine3d", backoff);
    }

    @Test
    void customPrefixIsUsed() {
        RedisAnalysisCache cache = new RedisAnalysisCache(redis, true, "w4", Duration.ofSeconds(1));
        assertThat(cache.redisKey("ff")).isEqualTo("w4:analysis:ff");
    }

    @Test
    void nullPayloadDoesNotHitRedis() {
        RedisAnalysisCache cache = cache(true, Duration.ofSeconds(10));
        cache.put("abc", null, Duration.ofMinutes(1));
        verify(values, times(0)).set(anyString(), anyString(), any(Duration.class));
    }
}
