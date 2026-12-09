package com.geomine3d.domain.analysis;

import com.geomine3d.domain.analysis.AnalysisCacheKey.Key;
import com.geomine3d.domain.port.AnalysisCache;
import com.geomine3d.domain.port.AnalysisResultStore;
import com.geomine3d.domain.port.JsonPayloadCodec;

import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;

/**
 * 分析结果缓存编排（W4-04）。
 *
 * <p>读取顺序：Redis（热层）→ {@code section_results}（冷层）→ 计算。
 * 只有计算成功的结果才回填两层；异常不会被缓存。版本发布不清缓存，
 * 因为指纹已包含模型版本与算法版本，旧版本结果天然隔离。</p>
 *
 * <p><b>同键单飞与取舍：</b>同指纹的并发请求在 JVM 内按 64 条分段锁串行，
 * 拿到锁后二次检查缓存，只有第一个请求真正计算。这里明确选择<b>本地锁</b>
 * 而不是 Redis 租约：分析计算是确定性的幂等操作，多实例并发最多重复计算一次，
 * 结果一致且 DB 主键会收敛为一行；而分布式租约需要续期、按所有者释放和
 * 故障接管，与 Q07“Redis 不可用时直算可用”的最小实现目标不成比例。
 * 代价是多实例下偶发的重复计算，收益是缓存层故障绝不影响正确性。</p>
 */
public class AnalysisCacheService {

    /** 分段锁数量：兼顾冲突概率与内存占用；按指纹哈希取模，天然打散热点。 */
    private static final int LOCK_STRIPES = 64;

    private final AnalysisCache cache;
    private final AnalysisResultStore store;
    private final JsonPayloadCodec codec;
    private final boolean enabled;
    private final boolean dbEnabled;
    private final Duration ttl;
    private final ReentrantLock[] locks = new ReentrantLock[LOCK_STRIPES];

    public AnalysisCacheService(AnalysisCache cache, AnalysisResultStore store,
                                JsonPayloadCodec codec, boolean enabled, boolean dbEnabled,
                                Duration ttl) {
        this.cache = cache;
        this.store = store;
        this.codec = codec;
        this.enabled = enabled;
        this.dbEnabled = dbEnabled;
        this.ttl = ttl == null || ttl.isZero() || ttl.isNegative() ? Duration.ofHours(1) : ttl;
        for (int i = 0; i < LOCK_STRIPES; i++) {
            locks[i] = new ReentrantLock();
        }
    }

    /**
     * 读取或计算一个分析结果。
     *
     * @param key     缓存键（含指纹与种类）
     * @param type    结果 DTO 类型，用于反序列化
     * @param dbEntry 冷层写入所需的输入元数据；虚拟孔没有对应表，传 null
     * @param loader  真正执行几何/钻孔计算的回调
     */
    public <T> T getOrCompute(Key key, Class<T> type, AnalysisResultStore.Entry dbEntry,
                              Supplier<T> loader) {
        if (!enabled) {
            return loader.get();
        }
        T hit = read(key, type, dbEntry != null);
        if (hit != null) {
            return hit;
        }
        ReentrantLock lock = locks[Math.floorMod(key.fingerprint().hashCode(), LOCK_STRIPES)];
        lock.lock();
        try {
            // 双重检查：等锁期间同键请求可能已经算完并回填。
            hit = read(key, type, dbEntry != null);
            if (hit != null) {
                return hit;
            }
            T computed = loader.get();
            if (computed != null) {
                write(key, computed, dbEntry);
            }
            return computed;
        } finally {
            lock.unlock();
        }
    }

    private <T> T read(Key key, Class<T> type, boolean useDb) {
        Optional<String> payload = cache.get(key.fingerprint());
        if (payload.isPresent()) {
            T decoded = decode(payload.get(), type);
            if (decoded != null) {
                return decoded;
            }
        }
        if (useDb && dbEnabled) {
            Optional<String> stored = store.find(key.fingerprint());
            if (stored.isPresent()) {
                T decoded = decode(stored.get(), type);
                if (decoded != null) {
                    // 冷层命中顺手回填热层；Redis 不可用时这一步静默失败。
                    cache.put(key.fingerprint(), stored.get(), ttl);
                    return decoded;
                }
            }
        }
        return null;
    }

    private <T> T decode(String payload, Class<T> type) {
        try {
            return codec.decode(payload, type).orElse(null);
        } catch (RuntimeException e) {
            // 缓存内容损坏（例如升级后 DTO 字段变化）按未命中处理，不影响请求。
            return null;
        }
    }

    private void write(Key key, Object value, AnalysisResultStore.Entry dbEntry) {
        String payload;
        try {
            payload = codec.encode(value);
        } catch (RuntimeException e) {
            // 序列化失败属于程序错误：不缓存，但正确的结果仍返回给调用方。
            return;
        }
        if (dbEntry != null && dbEnabled) {
            store.save(new AnalysisResultStore.Entry(key.fingerprint(), dbEntry.modelVersionId(),
                    dbEntry.algorithmVersion(), dbEntry.axM(), dbEntry.ayM(), dbEntry.bxM(),
                    dbEntry.byM(), dbEntry.corridorHalfWidthM(), payload, dbEntry.createdAt()));
        }
        cache.put(key.fingerprint(), payload, ttl);
    }
}
