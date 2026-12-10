package com.geomine3d.infra.config;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.modeling.ModelingTaskErrors;
import com.geomine3d.domain.modeling.engine.ModelingEngineRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * M03 建模任务线程池。
 *
 * <ul>
 *   <li>{@code modelingTaskExecutor}：执行 30 分钟级容器建模任务。默认单并发，
 *       避免占满导入/分析线程；队列满时任务立即 FAILED 并返回 503。</li>
 *   <li>{@code modelingSseExecutor}：SSE 轮询泵，与执行线程隔离。</li>
 * </ul>
 */
@Configuration
public class ModelingConfig {

    @Bean(name = "modelingTaskExecutor")
    public ThreadPoolTaskExecutor modelingTaskExecutor(AppProperties properties) {
        AppProperties.ModelingSettings settings = properties.modeling();
        int threads = settings == null || settings.executorThreads() == null
                ? 1 : Math.max(1, settings.executorThreads());
        int queue = settings == null || settings.queueCapacity() == null
                ? 8 : Math.max(0, settings.queueCapacity());
        return executor("modeling-task-", threads, threads, queue);
    }

    @Bean(name = "modelingSseExecutor")
    public ThreadPoolTaskExecutor modelingSseExecutor() {
        // SSE 连接绝大多数时间在 sleep，小核心数 + 较大队列即可
        return executor("modeling-sse-", 2, 16, 128);
    }

    /**
     * 关闭真实 Docker 执行器（测试/无容器部署）时的兜底实现。
     *
     * <p>保证应用上下文仍能启动；真正执行任务时会以可定位原因失败。测试可用
     * {@code @Primary} 假实现覆盖本 Bean。</p>
     */
    @Bean
    @ConditionalOnProperty(name = "app.modeling.engine.enabled", havingValue = "false")
    public ModelingEngineRunner disabledModelingEngineRunner() {
        return (request, listener) -> {
            throw new DomainException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    ModelingTaskErrors.ENGINE_FAILED + "：建模引擎未启用（app.modeling.engine.enabled=false）");
        };
    }

    private static ThreadPoolTaskExecutor executor(String prefix, int core, int max, int queue) {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setThreadNamePrefix(prefix);
        executor.setCorePoolSize(core);
        executor.setMaxPoolSize(max);
        executor.setQueueCapacity(queue);
        executor.setWaitForTasksToCompleteOnShutdown(false);
        return executor;
    }
}
