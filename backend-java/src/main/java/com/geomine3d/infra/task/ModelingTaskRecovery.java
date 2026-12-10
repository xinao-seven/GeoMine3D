package com.geomine3d.infra.task;

import com.geomine3d.domain.modeling.ModelingTaskErrors;
import com.geomine3d.domain.modeling.ModelingTaskSettings;
import com.geomine3d.domain.port.ModelingTaskRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

/**
 * M03 启动补偿：把超过阈值仍为 PENDING/RUNNING 的建模任务标记 FAILED。
 *
 * <p>建模输入已持久化到对象存储，理论上可以自动重跑；但容器可能仍在其它实例
 * 正常运行，自动重跑会带来重复导入与资源争用。首版采用“超时标记 FAILED +
 * 用户显式重试”的保守策略，语义清晰且不会制造永远跑不完的任务。</p>
 *
 * <p>进度心跳会持续刷新 {@code updated_at}，因此只处理长时间无更新的行，
 * 多实例部署下不会误杀健康任务。</p>
 */
@Component
public class ModelingTaskRecovery {

    private static final Logger log = LoggerFactory.getLogger(ModelingTaskRecovery.class);

    private final ModelingTaskRepository taskRepository;
    private final ModelingTaskSettings settings;
    private final Clock clock;

    public ModelingTaskRecovery(ModelingTaskRepository taskRepository,
                                ModelingTaskSettings settings, Clock clock) {
        this.taskRepository = taskRepository;
        this.settings = settings;
        this.clock = clock;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void recoverStaleTasks() {
        Duration staleTimeout = settings.staleTimeout();
        Instant now = Instant.now(clock);
        int recovered = taskRepository.failStale(now.minus(staleTimeout), now,
                ModelingTaskErrors.TASK_INTERRUPTED,
                "建模任务超过 " + staleTimeout.toMinutes() + " 分钟未更新（服务重启或执行中断），已标记失败，可人工重试");
        if (recovered > 0) {
            log.warn("启动补偿：{} 个遗留建模任务已标记 FAILED（可人工重试）", recovered);
        }
    }
}
