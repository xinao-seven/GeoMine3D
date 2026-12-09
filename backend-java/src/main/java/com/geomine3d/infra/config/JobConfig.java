package com.geomine3d.infra.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * W7-02 线程池。
 *
 * <ul>
 *   <li>{@code importJobExecutor}：执行异步导入；有界队列，满后由
 *       {@code ImportJobService} 把任务标记 FAILED 并返回 503，而不是无限堆积。</li>
 *   <li>{@code importSseExecutor}：SSE 连接的轮询泵；与导入执行隔离，
 *       避免大量打开的事件流占满任务线程。</li>
 * </ul>
 */
@Configuration
public class JobConfig {

    @Bean(name = "importJobExecutor")
    public ThreadPoolTaskExecutor importJobExecutor(AppProperties properties) {
        AppProperties.JobSettings settings = properties.jobs();
        int threads = settings == null || settings.executorThreads() == null
                ? 2 : Math.max(1, settings.executorThreads());
        int queue = settings == null || settings.queueCapacity() == null
                ? 16 : Math.max(0, settings.queueCapacity());
        return executor("import-job-", threads, threads, queue);
    }

    @Bean(name = "importSseExecutor")
    public ThreadPoolTaskExecutor importSseExecutor() {
        // SSE 连接是长任务，但绝大多数时间在 sleep；小核心数 + 较大队列即可。
        return executor("import-sse-", 2, 16, 128);
    }

    private static ThreadPoolTaskExecutor executor(String prefix, int core, int max, int queue) {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setThreadNamePrefix(prefix);
        executor.setCorePoolSize(core);
        executor.setMaxPoolSize(max);
        executor.setQueueCapacity(queue);
        executor.setWaitForTasksToCompleteOnShutdown(false);
        // 初始化交给 Spring 生命周期（afterPropertiesSet），避免重复创建线程池。
        return executor;
    }
}
