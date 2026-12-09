package com.geomine3d.infra.task;

import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.infra.config.AppProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;

/**
 * W7-02 启动补偿扫描：把遗留的 PENDING/RUNNING 导入任务标记为 FAILED。
 *
 * <p><b>为什么选“标记 FAILED 可重试”而不是自动补偿重跑：</b>异步导入的输入是
 * 上传时落在本机临时目录的交付包，进程重启后临时目录已不可依赖；在共享对象
 * 存储落地之前，任何自动重跑都要么找不到输入，要么需要把 10 GB 级包持久化，
 * 这超出 Q07 的首版范围。标记 FAILED 让用户显式重新上传，语义清晰且不会
 * 在后台制造“看起来在跑、其实永远跑不完”的任务。</p>
 *
 * <p><b>为什么按时间阈值而不是“启动时把所有 RUNNING 都置 FAILED”：</b>
 * 多实例部署下，另一个实例可能正在正常执行任务；只处理超过阈值未更新
 * （进度写回会刷新 {@code updated_at}）的行，避免误杀健康任务。</p>
 */
@Component
public class ImportJobRecovery {

    private static final Logger log = LoggerFactory.getLogger(ImportJobRecovery.class);
    private static final Duration DEFAULT_STALE_TIMEOUT = Duration.ofMinutes(10);

    private final ImportRunRepository importRunRepository;
    private final AppProperties properties;
    private final Clock clock;

    public ImportJobRecovery(ImportRunRepository importRunRepository, AppProperties properties,
                             Clock clock) {
        this.importRunRepository = importRunRepository;
        this.properties = properties;
        this.clock = clock;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void recoverStaleJobs() {
        AppProperties.JobSettings settings = properties.jobs();
        Duration staleTimeout = settings == null || settings.staleTimeout() == null
                ? DEFAULT_STALE_TIMEOUT : settings.staleTimeout();
        Instant now = Instant.now(clock);
        int recovered = importRunRepository.failStale(now.minus(staleTimeout), now,
                List.of(new FieldIssue(null, "status", null,
                        "PENDING/RUNNING 且持续更新", "超过 " + staleTimeout.toMinutes() + " 分钟未更新",
                        "JOB_INTERRUPTED")));
        if (recovered > 0) {
            log.warn("启动补偿：{} 个遗留导入任务已标记 FAILED（可重新上传重试）", recovered);
        }
    }
}
