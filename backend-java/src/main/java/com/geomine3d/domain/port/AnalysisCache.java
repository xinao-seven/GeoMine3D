package com.geomine3d.domain.port;

import java.time.Duration;
import java.util.Optional;

/**
 * 分析结果热缓存端口（W4-04）。
 *
 * <p>值统一为 JSON 文本，domain 不感知 Redis 的序列化细节。实现必须是
 * “不抛异常”的：缓存故障只允许退化为未命中，不能影响分析请求本身
 * （BREAKDOWN §1.3：Redis 不可用时剖面接口降级为直接计算并正常响应）。</p>
 */
public interface AnalysisCache {

    /** 读取缓存；未命中、已禁用或依赖不可用时返回空。 */
    Optional<String> get(String fingerprint);

    /** 写入缓存；失败静默（记录日志），不向调用方抛出。 */
    void put(String fingerprint, String payload, Duration ttl);

    /** 缓存是否参与读取；用于文档/诊断，不影响业务分支。 */
    boolean enabled();
}
