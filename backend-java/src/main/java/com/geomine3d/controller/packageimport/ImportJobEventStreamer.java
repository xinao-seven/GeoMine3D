package com.geomine3d.controller.packageimport;

import com.geomine3d.controller.packageimport.dto.ImportJobEvent;
import com.geomine3d.service.packageimport.ImportRun;
import com.geomine3d.service.packageimport.ImportStatus;
import com.geomine3d.port.ImportRunRepository;
import com.geomine3d.config.AppProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.MediaType;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.RejectedExecutionException;

/**
 * W7-02 简单 SSE：轮询数据库中的任务快照并推送给浏览器。
 *
 * <p>设计取舍（Q07：不做持久事件投递）：数据库是唯一权威状态，事件只是
 * “当前状态的一次拷贝”。因此断线重连不需要 replay/Last-Event-ID，只要重新
 * 连接就会先收到当前快照，若任务已终态则紧接着收到终态事件并关闭。
 * 轮询间隔默认 300 ms，代价是每个打开的事件流周期性读一行
 * {@code import_runs}；首版任务数量有限，这比引入消息总线或 Redis Stream
 * 更简单，而且天然支持多实例（任何实例都能服务任何任务的 SSE）。</p>
 *
 * <p>SSE 连接有最长存活时间（默认 3 分钟），到期后正常关闭；客户端按
 * 上述重连语义继续订阅。</p>
 */
@Component
public class ImportJobEventStreamer {

    private static final Logger log = LoggerFactory.getLogger(ImportJobEventStreamer.class);
    private static final Duration DEFAULT_TIMEOUT = Duration.ofMinutes(3);
    private static final Duration DEFAULT_POLL = Duration.ofMillis(300);
    /** 代理/负载均衡常在 30–60 s 无数据时断开；定期注释行保活。 */
    private static final long KEEP_ALIVE_MILLIS = 15_000L;

    private final ImportRunRepository importRunRepository;
    private final AppProperties properties;
    private final ThreadPoolTaskExecutor executor;

    public ImportJobEventStreamer(ImportRunRepository importRunRepository,
                                  AppProperties properties,
                                  @Qualifier("importSseExecutor") ThreadPoolTaskExecutor executor) {
        this.importRunRepository = importRunRepository;
        this.properties = properties;
        this.executor = executor;
    }

    /**
     * 为指定任务打开事件流。调用方已完成项目归属与权限校验。
     * 线程池满时抛出 503（由统一异常处理器转换）。
     */
    public SseEmitter stream(long projectId, long jobId) {
        AppProperties.JobSettings settings = properties.jobs();
        long timeoutMillis = millis(settings == null ? null : settings.sseTimeout(), DEFAULT_TIMEOUT);
        long pollMillis = millis(settings == null ? null : settings.ssePollInterval(), DEFAULT_POLL);
        SseEmitter emitter = new SseEmitter(timeoutMillis);
        try {
            executor.execute(() -> pump(projectId, jobId, emitter, timeoutMillis, pollMillis));
        } catch (RejectedExecutionException e) {
            // 事件流线程池满：按依赖不可用处理，让调用方拿到统一的 503 信封。
            throw new com.geomine3d.common.domain.DomainException(
                    com.geomine3d.common.domain.ErrorCode.DEPENDENCY_UNAVAILABLE,
                    "SSE 连接数已达上限，请稍后重试");
        }
        return emitter;
    }

    private void pump(long projectId, long jobId, SseEmitter emitter, long timeoutMillis,
                      long pollMillis) {
        long deadline = System.currentTimeMillis() + timeoutMillis;
        long lastSend = System.currentTimeMillis();
        String lastSignature = null;
        try {
            while (true) {
                Optional<ImportRun> found = importRunRepository.findByProjectIdAndId(projectId, jobId);
                if (found.isEmpty()) {
                    emitter.send(SseEmitter.event().name("error")
                            .data("任务不存在或已被删除", MediaType.TEXT_PLAIN));
                    emitter.complete();
                    return;
                }
                ImportRun run = found.get();
                ImportJobEvent event = ImportJobEvent.from(run);
                String signature = signature(event);
                if (!signature.equals(lastSignature)) {
                    emitter.send(SseEmitter.event().name("progress")
                            .data(event, MediaType.APPLICATION_JSON));
                    lastSignature = signature;
                    lastSend = System.currentTimeMillis();
                } else if (System.currentTimeMillis() - lastSend >= KEEP_ALIVE_MILLIS) {
                    emitter.send(SseEmitter.event().comment("keep-alive"));
                    lastSend = System.currentTimeMillis();
                }
                if (run.status() == ImportStatus.SUCCESS) {
                    emitter.send(SseEmitter.event().name("done")
                            .data(event, MediaType.APPLICATION_JSON));
                    emitter.complete();
                    return;
                }
                if (run.terminal()) {
                    emitter.send(SseEmitter.event().name("failed")
                            .data(event, MediaType.APPLICATION_JSON));
                    emitter.complete();
                    return;
                }
                if (System.currentTimeMillis() >= deadline) {
                    // 超时不是错误：客户端按“重连读当前状态”的契约继续订阅。
                    emitter.complete();
                    return;
                }
                Thread.sleep(pollMillis);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            emitter.complete();
        } catch (IOException | IllegalStateException e) {
            // 客户端断开或 emitter 已结束：无需再写，安静收尾。
            log.debug("SSE 连接结束 (job={})：{}", jobId, e.getMessage());
            emitter.complete();
        }
    }

    private static String signature(ImportJobEvent event) {
        return event.status() + "|" + event.progress() + "|" + event.stage();
    }

    private static long millis(Duration duration, Duration fallback) {
        Duration effective = duration == null || duration.isZero() || duration.isNegative()
                ? fallback : duration;
        return effective.toMillis();
    }
}
