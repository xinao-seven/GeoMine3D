package com.geomine3d.infra.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * 应用自有配置（app.*）。密钥、管理员初始密码等敏感项一律通过环境变量注入。
 */
@ConfigurationProperties(prefix = "app")
public record AppProperties(Security security, Bootstrap bootstrap, ObjectStoreSettings objectStore,
                            PackageImportSettings packageImport, AnalysisCacheSettings analysisCache,
                            JobSettings jobs, ModelingSettings modeling) {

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
     * @param enabled         总开关；关闭后完全不碰 Redis/DB，直接计算
     * @param dbEnabled       是否启用 {@code section_results} 冷层
     * @param ttl             Redis 值过期时间；版本隔离靠指纹，不依赖过期
     * @param failureBackoff  Redis 故障后的抑制窗口，避免每个请求都等待连接超时
     * @param keyPrefix       Redis 键前缀，默认与其它环境隔离
     * @param algorithmRevision 实现版本；参与指纹，算法实现/常量变化时必须更换，
     *                          否则旧缓存可能跨代码版本复用（W4-05 的 1 ULP 问题）
     */
    public record AnalysisCacheSettings(Boolean enabled, Boolean dbEnabled, Duration ttl,
                                        Duration failureBackoff, String keyPrefix,
                                        String algorithmRevision) {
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

    /**
     * M03 建模任务编排策略。
     *
     * @param executorThreads  同时执行的建模任务数（默认 1，长任务避免打满机器）
     * @param queueCapacity    等待队列；满后任务立即 FAILED 并返回 503
     * @param sseTimeout       SSE 连接最长存活时间
     * @param ssePollInterval  SSE 轮询数据库状态的间隔
     * @param staleTimeout     启动补偿阈值：超过该时长未更新仍为 PENDING/RUNNING 的任务标记 FAILED
     * @param inputMaxBytes    单个上传文件字节上限（默认 64 MB，与 M01 限额一致）
     * @param engine           引擎容器执行配置
     */
    public record ModelingSettings(Integer executorThreads, Integer queueCapacity, Duration sseTimeout,
                                   Duration ssePollInterval, Duration staleTimeout,
                                   Long inputMaxBytes, EngineSettings engine) {
    }

    /**
     * 建模引擎容器配置。
     *
     * @param enabled          是否启用真实 Docker 执行器；测试可关闭并注入假实现
     * @param dockerExecutable docker CLI（默认 docker）
     * @param image            引擎镜像（默认 geomine3d/modeling-engine:0.1.0）
     * @param cpus             CPU 限额
     * @param memory           内存限额
     * @param pidsLimit        PID 限额
     * @param timeout          单次执行超时（默认 30 分钟）
     * @param workRoot         本地工作根目录；为空时用系统临时目录
     * @param keepWork         是否保留任务目录便于排错
     * @param network          Docker 网络模式；引擎不需要外网，默认 none
     */
    public record EngineSettings(Boolean enabled, String dockerExecutable, String image,
                                 String cpus, String memory, Integer pidsLimit, Duration timeout,
                                 String workRoot, Boolean keepWork, String network) {
    }
}
