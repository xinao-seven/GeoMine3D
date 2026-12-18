package com.geomine3d.controller.modeling;

import com.geomine3d.controller.modeling.dto.ModelingTaskEvent;
import com.geomine3d.service.modeling.ModelingTask;
import com.geomine3d.service.modeling.ModelingTaskSettings;
import com.geomine3d.service.modeling.ModelingTaskStatus;
import com.geomine3d.port.ModelingTaskRepository;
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
 * M03 简单 SSE：轮询数据库中的建模任务快照并推送。
 *
 * <p>复用 W7-02 的形式：数据库是唯一权威状态，事件只是“当前状态的一次拷贝”，
 * 断线重连无需 Last-Event-ID；先发当前快照，终态发 {@code done}/{@code failed}
 * 后关闭。连接最长存活 3 分钟，到期由客户端按当前状态重连。</p>
 */
@Component
public class ModelingTaskEventStreamer {

    private static final Logger log = LoggerFactory.getLogger(ModelingTaskEventStreamer.class);
    private static final long KEEP_ALIVE_MILLIS = 15_000L;

    private final ModelingTaskRepository taskRepository;
    private final ModelingTaskSettings settings;
    private final ThreadPoolTaskExecutor executor;

    public ModelingTaskEventStreamer(ModelingTaskRepository taskRepository,
                                     ModelingTaskSettings settings,
                                     @Qualifier("modelingSseExecutor") ThreadPoolTaskExecutor executor) {
        this.taskRepository = taskRepository;
        this.settings = settings;
        this.executor = executor;
    }

    public SseEmitter stream(long projectId, long taskId) {
        Duration timeout = settings.sseTimeout();
        SseEmitter emitter = new SseEmitter(timeout.toMillis());
        try {
            executor.execute(() -> pump(projectId, taskId, emitter, timeout));
        } catch (RejectedExecutionException e) {
            throw new com.geomine3d.common.domain.DomainException(
                    com.geomine3d.common.domain.ErrorCode.DEPENDENCY_UNAVAILABLE,
                    "SSE 连接数已达上限，请稍后重试");
        }
        return emitter;
    }

    private void pump(long projectId, long taskId, SseEmitter emitter, Duration timeout) {
        long deadline = System.currentTimeMillis() + timeout.toMillis();
        long pollMillis = Math.max(50L, settings.ssePollInterval().toMillis());
        long lastSend = System.currentTimeMillis();
        String lastSignature = null;
        try {
            while (true) {
                Optional<ModelingTask> found = taskRepository.findByProjectIdAndId(projectId, taskId);
                if (found.isEmpty()) {
                    emitter.send(SseEmitter.event().name("error")
                            .data("建模任务不存在或已被删除", MediaType.TEXT_PLAIN));
                    emitter.complete();
                    return;
                }
                ModelingTask task = found.get();
                ModelingTaskEvent event = ModelingTaskEvent.from(task);
                String signature = event.status() + "|" + event.progress() + "|"
                        + event.stage() + "|" + event.message();
                if (!signature.equals(lastSignature)) {
                    emitter.send(SseEmitter.event().name("progress")
                            .data(event, MediaType.APPLICATION_JSON));
                    lastSignature = signature;
                    lastSend = System.currentTimeMillis();
                } else if (System.currentTimeMillis() - lastSend >= KEEP_ALIVE_MILLIS) {
                    emitter.send(SseEmitter.event().comment("keep-alive"));
                    lastSend = System.currentTimeMillis();
                }
                if (task.status() == ModelingTaskStatus.SUCCEEDED) {
                    emitter.send(SseEmitter.event().name("done")
                            .data(event, MediaType.APPLICATION_JSON));
                    emitter.complete();
                    return;
                }
                if (task.status() == ModelingTaskStatus.FAILED) {
                    emitter.send(SseEmitter.event().name("failed")
                            .data(event, MediaType.APPLICATION_JSON));
                    emitter.complete();
                    return;
                }
                if (System.currentTimeMillis() >= deadline) {
                    // 超时不是错误：客户端重连读取当前状态即可
                    emitter.complete();
                    return;
                }
                Thread.sleep(pollMillis);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            emitter.complete();
        } catch (IOException | IllegalStateException e) {
            log.debug("建模 SSE 连接结束 (task={})：{}", taskId, e.getMessage());
            emitter.complete();
        }
    }
}
