package com.geomine3d.infra.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * 应用自有配置（app.*）。密钥、管理员初始密码等敏感项一律通过环境变量注入。
 */
@ConfigurationProperties(prefix = "app")
public record AppProperties(Security security, Bootstrap bootstrap, ObjectStoreSettings objectStore,
                            PackageImportSettings packageImport, AnalysisCacheSettings analysisCache,
                            JobSettings jobs) {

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

    /**
     * 交付包导入上限（BREAKDOWN §2.4 裁决：10 GB / 500 文件）。
     * 测试可通过 {@code app.package-import.max-bytes/max-files} 调小以覆盖限额分支。
     */
    public record PackageImportSettings(long maxBytes, int maxFiles) {
    }

    /**
     * W4-04 分析缓存策略。
     *
     * @param enabled        总开关；关闭后完全不碰 Redis/DB，直接计算
     * @param dbEnabled      是否启用 {@code section_results} 冷层
     * @param ttl            Redis 值过期时间；版本隔离靠指纹，不依赖过期
     * @param failureBackoff Redis 故障后的抑制窗口，避免每个请求都等待连接超时
     * @param keyPrefix      Redis 键前缀，默认与其它环境隔离
     */
    public record AnalysisCacheSettings(Boolean enabled, Boolean dbEnabled, Duration ttl,
                                        Duration failureBackoff, String keyPrefix) {
    }

    /**
     * W7-02 异步导入与 SSE 策略。
     *
     * @param executorThreads 同时执行的导入任务数
     * @param queueCapacity   等待队列长度；满后任务立即 FAILED 并返回 503
     * @param sseTimeout      SSE 连接最长存活时间；到期客户端按当前状态重连
     * @param ssePollInterval SSE 轮询数据库状态的间隔
     * @param staleTimeout    启动补偿扫描阈值：超过该时长仍为 PENDING/RUNNING 的任务标记 FAILED
     */
    public record JobSettings(Integer executorThreads, Integer queueCapacity, Duration sseTimeout,
                              Duration ssePollInterval, Duration staleTimeout) {
    }
}
