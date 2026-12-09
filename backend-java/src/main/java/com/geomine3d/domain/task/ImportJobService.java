package com.geomine3d.domain.task;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.ImportRun;
import com.geomine3d.domain.packageimport.PackageImportService;
import com.geomine3d.domain.packageimport.ProgressListener;
import com.geomine3d.domain.packageimport.StagedPackage;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.domain.port.PackageStager;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.domain.port.TraceContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/**
 * W7-02 异步导入任务调度。
 *
 * <p>请求线程只做两件事：把上传流式暂存到本机临时目录、插入 PENDING 任务行。
 * 真正的校验与登记提交给有界线程池，执行前用
 * {@code UPDATE ... WHERE status='PENDING'} 做 CAS 认领——并发认领只有一个
 * 调用者能把状态推进到 RUNNING，因此同一任务不会被重复执行。</p>
 *
 * <p><b>部署边界：</b>暂存包是请求节点的本地临时目录，因此“认领后执行”与
 * “上传落在同一实例”绑定（节点亲和）。CAS 仍防止同节点重复派发/重试造成的
 * 重复执行；跨实例接管需要把包放到共享对象存储，属于 W7-01 孤儿回收与
 * 持久事件投递的后续范围（Q07 明确首版不做）。</p>
 *
 * <p><b>重启策略：</b>临时目录与内存中的待执行队列都不跨进程存活，因此不尝试
 * 补偿重跑，而是由启动扫描把超时仍为 PENDING/RUNNING 的任务标记 FAILED，
 * 用户重新上传即可重试（见 {@link ImportJobRecovery}）。</p>
 */
@Service
public class ImportJobService {

    private static final Logger log = LoggerFactory.getLogger(ImportJobService.class);

    private final ImportRunRepository importRunRepository;
    private final PackageImportService packageImportService;
    private final PackageStager packageStager;
    private final TraceContext traceContext;
    private final Executor executor;
    private final Clock clock;

    /** 仅保存“本节点已暂存、等待执行”的任务；运行结束即移除，不参与跨实例协调。 */
    private final Map<Long, PreparedImport> preparedImports = new ConcurrentHashMap<>();

    public ImportJobService(ImportRunRepository importRunRepository,
                            PackageImportService packageImportService,
                            PackageStager packageStager,
                            TraceContext traceContext,
                            @Qualifier("importJobExecutor") Executor executor,
                            Clock clock) {
        this.importRunRepository = importRunRepository;
        this.packageImportService = packageImportService;
        this.packageStager = packageStager;
        this.traceContext = traceContext;
        this.executor = executor;
        this.clock = clock;
    }

    /**
     * 提交异步导入。
     *
     * <p>暂存失败（路径穿越、超限等）在请求线程内直接抛出可定位错误，不会留下
     * 任务行；暂存成功后才创建 PENDING 行并返回 202。</p>
     */
    public ImportRun submit(long projectId, String label, List<PackageUpload> folderFiles,
                            PendingUpload archive, byte[] boreholeSnapshotBytes, long actorId) {
        String traceId = traceContext.currentTraceId();
        StagedPackage staged = packageImportService.stagePackage(projectId, folderFiles, archive);
        ImportRun job;
        try {
            job = importRunRepository.insertPending(projectId, actorId, traceId, Instant.now(clock));
        } catch (RuntimeException e) {
            packageStager.cleanup(staged);
            throw e;
        }
        PreparedImport prepared = new PreparedImport(projectId, label, staged,
                boreholeSnapshotBytes, actorId, traceId);
        preparedImports.put(job.id(), prepared);
        try {
            executor.execute(() -> run(job.id()));
        } catch (RejectedExecutionException e) {
            preparedImports.remove(job.id());
            packageStager.cleanup(staged);
            importRunRepository.completeFailure(job.id(), List.of(new FieldIssue(null,
                    "queue", null, "有空闲执行槽位", "队列已满", "JOB_QUEUE_FULL")),
                    Instant.now(clock));
            throw new DomainException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    "异步导入队列已满，请稍后重试");
        }
        return job;
    }

    /** 公开给测试与诊断：当前本节点排队的任务数。 */
    public int pendingOnThisNode() {
        return preparedImports.size();
    }

    private void run(long jobId) {
        PreparedImport prepared = preparedImports.remove(jobId);
        if (prepared == null) {
            // 不是本节点提交的任务（或已被处理），交给持有暂存包的实例。
            return;
        }
        boolean claimed = false;
        try {
            claimed = importRunRepository.claimPending(jobId, Instant.now(clock));
            if (!claimed) {
                log.info("导入任务 {} 已被其它执行者认领，本节点跳过", jobId);
                return;
            }
            importRunRepository.updateProgress(jobId, 5, "RUNNING", Instant.now(clock));
            ProgressListener listener = (percent, stage) ->
                    importRunRepository.updateProgress(jobId, percent, stage, Instant.now(clock));
            packageImportService.importStaged(prepared.projectId(), prepared.label(),
                    prepared.stagedPackage(), prepared.snapshotBytes(), prepared.actorId(),
                    prepared.traceId(), jobId, listener);
        } catch (com.geomine3d.domain.common.DomainException e) {
            // 校验失败属于可预期的业务结果，诊断已写入任务行；只记一行摘要避免刷栈。
            log.warn("异步导入任务 {} 失败：{}", jobId, e.getMessage());
            if (claimed) {
                try {
                    importRunRepository.completeFailure(jobId, List.of(new FieldIssue(null,
                            null, null, null, e.getMessage(), "JOB_FAILED")),
                            Instant.now(clock));
                } catch (RuntimeException ignored) {
                    // 终态写入失败时保持 RUNNING，由下次启动补偿扫描收敛。
                }
            }
        } catch (RuntimeException e) {
            log.error("异步导入任务 {} 异常", jobId, e);
            if (claimed) {
                // importStaged 通常已把可定位诊断写入任务行；这里兜底保证终态可达。
                try {
                    importRunRepository.completeFailure(jobId, List.of(new FieldIssue(null,
                            null, null, null, e.getClass().getSimpleName(), "JOB_FAILED")),
                            Instant.now(clock));
                } catch (RuntimeException ignored) {
                    // 终态写入失败时保持 RUNNING，由下次启动补偿扫描收敛。
                }
            }
        } finally {
            packageStager.cleanup(prepared.stagedPackage());
        }
    }

    private record PreparedImport(long projectId, String label, StagedPackage stagedPackage,
                                  byte[] snapshotBytes, long actorId, String traceId) {
    }
}
