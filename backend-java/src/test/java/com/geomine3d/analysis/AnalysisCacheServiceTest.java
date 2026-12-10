package com.geomine3d.analysis;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.domain.analysis.AnalysisCacheKey;
import com.geomine3d.domain.analysis.AnalysisCacheService;
import com.geomine3d.domain.analysis.AnalysisModels.Point2;
import com.geomine3d.domain.port.AnalysisCache;
import com.geomine3d.domain.port.AnalysisResultStore;
import com.geomine3d.domain.port.JsonPayloadCodec;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * W4-04 缓存编排：热层/冷层命中、回填、关闭开关与同键单飞。
 *
 * <p>不启动 Spring/Redis，用内存实现验证编排逻辑，保证测试快速且可重复。</p>
 */
class AnalysisCacheServiceTest {

    private static final Point2 A = new Point2(1.0, 2.0);
    private static final Point2 B = new Point2(3.0, 4.0);
    private static final AnalysisCacheKey.Key KEY =
            AnalysisCacheKey.section(9L, A, B, 300.0, "alg-v1", "impl-2026-12-10");
    private static final AnalysisResultStore.Entry ENTRY = new AnalysisResultStore.Entry(
            KEY.fingerprint(), 9L, "alg-v1", A.x(), A.y(), B.x(), B.y(), 300.0, null,
            Instant.parse("2026-12-10T00:00:00Z"));

    private final InMemoryCache cache = new InMemoryCache();
    private final InMemoryStore store = new InMemoryStore();
    private final ObjectMapper objectMapper = new ObjectMapper();

    private AnalysisCacheService service(boolean enabled, boolean dbEnabled) {
        return new AnalysisCacheService(cache, store, new JacksonCodec(objectMapper),
                enabled, dbEnabled, Duration.ofHours(1));
    }

    @Test
    void redisHitAvoidsLoading() {
        String payload = new JacksonCodec(objectMapper).encode(new Sample(42));
        cache.values.put(KEY.fingerprint(), payload);
        AtomicInteger loads = new AtomicInteger();

        Sample result = service(true, true).getOrCompute(KEY, Sample.class, ENTRY,
                () -> new Sample(loads.incrementAndGet()));

        assertThat(result.value()).isEqualTo(42);
        assertThat(loads).hasValue(0);
        assertThat(cache.gets).hasValue(1);
    }

    @Test
    void dbColdLayerHitAvoidsLoadingAndBackfillsRedis() {
        store.values.put(KEY.fingerprint(), new JacksonCodec(objectMapper).encode(new Sample(7)));
        AtomicInteger loads = new AtomicInteger();

        Sample result = service(true, true).getOrCompute(KEY, Sample.class, ENTRY,
                () -> new Sample(loads.incrementAndGet()));

        assertThat(result.value()).isEqualTo(7);
        assertThat(loads).hasValue(0);
        assertThat(cache.values).containsKey(KEY.fingerprint());
    }

    @Test
    void oldImplementationRevisionKeyIsNotReused() {
        // 模拟升级前写入的 Redis + DB 旧键：算法名相同，实现版本不同。
        AnalysisCacheKey.Key previous =
                AnalysisCacheKey.section(9L, A, B, 300.0, "alg-v1", "impl-2026-12-09");
        AnalysisCacheKey.Key current =
                AnalysisCacheKey.section(9L, A, B, 300.0, "alg-v1", "impl-2026-12-10");
        assertThat(current.fingerprint()).isNotEqualTo(previous.fingerprint());
        String stalePayload = new JacksonCodec(objectMapper).encode(new Sample(-1));
        cache.values.put(previous.fingerprint(), stalePayload);
        store.values.put(previous.fingerprint(), stalePayload);
        AtomicInteger loads = new AtomicInteger();

        Sample result = service(true, true).getOrCompute(current, Sample.class, ENTRY,
                () -> new Sample(loads.incrementAndGet()));

        // 旧缓存不命中：重新计算，并把新键写入两层；旧键保持原样，便于回滚排查。
        assertThat(result.value()).isEqualTo(1);
        assertThat(loads).hasValue(1);
        assertThat(cache.values).containsKeys(previous.fingerprint(), current.fingerprint());
        assertThat(store.values).containsKeys(previous.fingerprint(), current.fingerprint());
    }

    @Test
    void missComputesAndWritesBothLayers() {
        Sample result = service(true, true).getOrCompute(KEY, Sample.class, ENTRY,
                () -> new Sample(11));

        assertThat(result.value()).isEqualTo(11);
        assertThat(cache.values).containsKey(KEY.fingerprint());
        assertThat(store.values).containsKey(KEY.fingerprint());
    }

    @Test
    void virtualKeyWithoutDbEntryOnlyUsesRedis() {
        AnalysisCacheKey.Key virtual =
                AnalysisCacheKey.virtualBorehole(9L, A, "alg-v1", "impl-2026-12-10");
        Sample result = service(true, true).getOrCompute(virtual, Sample.class, null,
                () -> new Sample(3));

        assertThat(result.value()).isEqualTo(3);
        assertThat(cache.values).containsKey(virtual.fingerprint());
        assertThat(store.values).isEmpty();
    }

    @Test
    void disabledCacheAlwaysLoads() {
        AtomicInteger loads = new AtomicInteger();
        AnalysisCacheService service = service(false, true);
        service.getOrCompute(KEY, Sample.class, ENTRY, () -> new Sample(loads.incrementAndGet()));
        service.getOrCompute(KEY, Sample.class, ENTRY, () -> new Sample(loads.incrementAndGet()));

        assertThat(loads).hasValue(2);
        assertThat(cache.gets).hasValue(0);
        assertThat(cache.values).isEmpty();
        assertThat(store.values).isEmpty();
    }

    @Test
    void corruptedPayloadIsTreatedAsMiss() {
        cache.values.put(KEY.fingerprint(), "not-json");
        AtomicInteger loads = new AtomicInteger();

        Sample result = service(true, true).getOrCompute(KEY, Sample.class, ENTRY,
                () -> new Sample(loads.incrementAndGet()));

        assertThat(result.value()).isEqualTo(1);
        assertThat(loads).hasValue(1);
    }

    @Test
    void concurrentSameKeyComputesOnlyOnce() throws Exception {
        int threads = 16;
        AtomicInteger loads = new AtomicInteger();
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            AnalysisCacheService service = service(true, true);
            @SuppressWarnings("unchecked")
            Future<Sample>[] futures = new Future[threads];
            for (int i = 0; i < threads; i++) {
                futures[i] = pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return service.getOrCompute(KEY, Sample.class, ENTRY, () -> {
                        loads.incrementAndGet();
                        sleep(50);
                        return new Sample(99);
                    });
                });
            }
            start.countDown();
            for (Future<Sample> future : futures) {
                assertThat(future.get(10, TimeUnit.SECONDS).value()).isEqualTo(99);
            }
        } finally {
            pool.shutdownNow();
        }
        // 本地分段锁保证同 JVM 内同键只计算一次。
        assertThat(loads).hasValue(1);
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    public record Sample(int value) {
    }

    private static final class JacksonCodec implements JsonPayloadCodec {
        private final ObjectMapper mapper;

        private JacksonCodec(ObjectMapper mapper) {
            this.mapper = mapper;
        }

        @Override
        public String encode(Object value) {
            try {
                return mapper.writeValueAsString(value);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        @Override
        public <T> Optional<T> decode(String payload, Class<T> type) {
            try {
                return Optional.ofNullable(mapper.readValue(payload, type));
            } catch (Exception e) {
                return Optional.empty();
            }
        }
    }

    private static final class InMemoryCache implements AnalysisCache {
        private final Map<String, String> values = new ConcurrentHashMap<>();
        private final AtomicInteger gets = new AtomicInteger();

        @Override
        public Optional<String> get(String fingerprint) {
            gets.incrementAndGet();
            return Optional.ofNullable(values.get(fingerprint));
        }

        @Override
        public void put(String fingerprint, String payload, Duration ttl) {
            values.put(fingerprint, payload);
        }

        @Override
        public boolean enabled() {
            return true;
        }
    }

    private static final class InMemoryStore implements AnalysisResultStore {
        private final Map<String, String> values = new ConcurrentHashMap<>();

        @Override
        public Optional<String> find(String fingerprint) {
            return Optional.ofNullable(values.get(fingerprint));
        }

        @Override
        public void save(Entry entry) {
            values.putIfAbsent(entry.fingerprint(), entry.payload());
        }
    }
}
