package com.geomine3d.domain.modeling;

import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditEvent;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.common.PageResult;
import com.geomine3d.domain.common.Validators;
import com.geomine3d.domain.port.JsonPayloadCodec;
import com.geomine3d.domain.port.ModelingTaskRepository;
import com.geomine3d.domain.port.PublicationRepository;
import com.geomine3d.domain.port.TraceContext;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/**
 * 建模任务用例（M03）。
 *
 * <p>提交阶段同步完成双表校验（422 直接返回可定位诊断），随后登记 PENDING 并
 * 交给独立线程池执行。任务去重键为“项目 + 输入哈希”，只约束进行中的任务；
 * 终态任务不会阻止用户修表后重新提交或重试。</p>
 */
@Service
public class ModelingTaskService {

    private static final Logger log = LoggerFactory.getLogger(ModelingTaskService.class);
    private static final int MAX_PAGE_SIZE = 100;
    private static final int MAX_LABEL_LENGTH = 120;
    private static final int MAX_AUDIT_CHAIN = 200;
    private static final String DEFAULT_LABEL = "建模任务";

    private final ProjectService projectService;
    private final ModelingTaskRepository taskRepository;
    private final ModelingTaskInputService inputService;
    private final ModelingTaskRunner runner;
    private final AuditService auditService;
    private final PublicationRepository publicationRepository;
    private final JsonPayloadCodec codec;
    private final ModelingTaskSettings settings;
    private final TraceContext traceContext;
    private final Executor executor;
    private final Clock clock;

    public ModelingTaskService(ProjectService projectService,
                               ModelingTaskRepository taskRepository,
                               ModelingTaskInputService inputService,
                               ModelingTaskRunner runner,
                               AuditService auditService,
                               PublicationRepository publicationRepository,
                               JsonPayloadCodec codec,
                               ModelingTaskSettings settings,
                               TraceContext traceContext,
                               @Qualifier("modelingTaskExecutor") Executor executor,
                               Clock clock) {
        this.projectService = projectService;
        this.taskRepository = taskRepository;
        this.inputService = inputService;
        this.runner = runner;
        this.auditService = auditService;
        this.publicationRepository = publicationRepository;
        this.codec = codec;
        this.settings = settings;
        this.traceContext = traceContext;
        this.executor = executor;
        this.clock = clock;
    }

    /**
     * 提交建模任务。
     *
     * <p>校验失败不落任务行，直接抛 {@code MODELING_INPUT_INVALID}（422）；
     * 相同输入的进行中任务直接复用并返回 {@code reused=true}。终态成功后再次
     * 提交同一输入会创建新任务重跑（允许），并在返回值中带回同输入成功任务的
     * 链接（M05 回收链）。</p>
     */
    public SubmitResult submit(long projectId, String label, String contractVersion,
                               String depthConvention, byte[] locationCsv, byte[] strataCsv,
                               byte[] terrainSupport, byte[] roadSupport,
                               ModelingParameters parameters, long actorId) {
        Project project = projectService.requireWritable(projectId);
        String contractCrs = ModelingCrsMapping.requireContractCrs(project.crsKey());
        ModelingValidation validation = inputService.validate(locationCsv, strataCsv,
                contractVersion, depthConvention, contractCrs);
        if (validation.hasErrors()) {
            throw validation.toException();
        }

        ModelingParameters effectiveParameters = parameters == null
                ? ModelingParameters.defaults() : parameters;
        String inputSha = ModelingInputHash.compute(locationCsv, strataCsv,
                terrainSupport, roadSupport,
                codec.encode(effectiveParameters.toMap()).getBytes(StandardCharsets.UTF_8));
        String dedupeKey = projectId + ":" + inputSha;
        var active = taskRepository.findActiveByDedupeKey(dedupeKey);
        if (active.isPresent()) {
            ModelingTask reused = active.get();
            return new SubmitResult(reused, true, sameInputSuccess(projectId, reused));
        }

        String traceId = traceContext.currentTraceId();
        Instant now = Instant.now(clock);
        String normalizedLabel = label(label);
        ModelingTaskCreate create = new ModelingTaskCreate(projectId, actorId, normalizedLabel,
                1, null, null, inputSha, dedupeKey,
                contractVersion == null ? ModelingContract.VERSION : contractVersion,
                contractCrs,
                depthConvention == null ? ModelingContract.DEPTH_CONVENTION : depthConvention,
                effectiveParameters,
                ModelingTaskDiagnostics.ofValidation(validation.diagnostics()),
                traceId, now);

        ModelingTask task;
        try {
            task = taskRepository.insertPending(create);
        } catch (DuplicateKeyException e) {
            // 并发提交同输入：唯一索引只允许一个 PENDING/RUNNING，复用已登记任务
            ModelingTask reused = taskRepository.findActiveByDedupeKey(dedupeKey)
                    .orElseThrow(() -> e);
            return new SubmitResult(reused, true, sameInputSuccess(projectId, reused));
        }

        try {
            StoredModelingInput stored = inputService.store(task.id(), inputSha, validation,
                    effectiveParameters, terrainSupport, roadSupport, project.crsKey());
            taskRepository.updateInputProfile(task.id(), stored.toProfile(), Instant.now(clock));
            task = taskRepository.findById(task.id()).orElse(task);
        } catch (RuntimeException e) {
            taskRepository.completeFailure(task.id(), ModelingTaskErrors.ENGINE_FAILED,
                    "保存建模输入失败：" + e.getMessage(),
                    task.diagnostics().withEngineFailure(null,
                            "保存建模输入失败：" + e.getMessage(),
                            List.of(new FieldIssue(null, null, null, null,
                                    e.getClass().getSimpleName(), "INPUT_STORE_FAILED")), null),
                    null, Instant.now(clock));
            throw e;
        }

        audit(projectId, actorId, AuditAction.MODELING_TASK_SUBMIT, traceId, task, null);
        task = enqueue(task);
        return new SubmitResult(task, false, sameInputSuccess(projectId, task));
    }

    /**
     * 人工重试：仅失败且可重试的任务；创建新 attempt，沿用原输入对象键。
     */
    public ModelingTask retry(long projectId, long taskId, long actorId) {
        projectService.requireWritable(projectId);
        ModelingTask original = taskRepository.findByProjectIdAndId(projectId, taskId)
                .orElseThrow(() -> DomainException.notFound("建模任务不存在或不属于该项目"));
        if (original.status() != ModelingTaskStatus.FAILED) {
            throw new DomainException(ErrorCode.CONFLICT, "只有失败任务可以重试");
        }
        if (!original.retryable()) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "输入校验失败的任务需要修表后重新提交，不能沿用同一输入重试");
        }
        String dedupeKey = projectId + ":" + original.inputSha256();
        if (taskRepository.findActiveByDedupeKey(dedupeKey).isPresent()) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该项目下已有相同输入的进行中任务，请等待其完成");
        }

        Instant now = Instant.now(clock);
        String traceId = traceContext.currentTraceId();
        ModelingTaskCreate create = new ModelingTaskCreate(projectId, actorId, original.label(),
                original.attemptNo() + 1, original.id(), original.effectiveInputRefTaskId(),
                original.inputSha256(), dedupeKey, original.contractVersion(), original.crsKey(),
                original.depthConvention(), original.parameters(),
                ModelingTaskDiagnostics.ofValidation(original.diagnostics().validation()),
                traceId, now);
        ModelingTask retried;
        try {
            retried = taskRepository.insertPending(create);
        } catch (DuplicateKeyException e) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该项目下已有相同输入的进行中任务，请等待其完成");
        }
        taskRepository.updateInputProfile(retried.id(), original.inputProfile(), Instant.now(clock));
        retried = taskRepository.findById(retried.id()).orElse(retried);
        audit(projectId, actorId, AuditAction.MODELING_TASK_RETRY, traceId, retried,
                Map.of("retryOf", Long.toString(original.id())));
        return enqueue(retried);
    }

    public ModelingTask get(long projectId, long taskId) {
        projectService.get(projectId);
        return taskRepository.findByProjectIdAndId(projectId, taskId)
                .orElseThrow(() -> DomainException.notFound("建模任务不存在或不属于该项目"));
    }

    /**
     * 任务详情（M05）：在任务快照之外补“同输入成功任务”与版本发布状态。
     *
     * <p>发布/回滚本身仍走既有 {@code /versions/{id}/publish|rollback} 接口，
     * 权限不变；这里只提供可跳转的版本与项目当前修订号，避免前端额外拼装。</p>
     */
    public ModelingTaskDetail detail(long projectId, long taskId) {
        Project project = projectService.get(projectId);
        ModelingTask task = taskRepository.findByProjectIdAndId(projectId, taskId)
                .orElseThrow(() -> DomainException.notFound("建模任务不存在或不属于该项目"));
        Boolean versionActive = null;
        Boolean versionPublished = null;
        if (task.modelVersionId() != null) {
            versionActive = task.modelVersionId().equals(project.activeVersionId());
            versionPublished = publicationRepository.wasPublished(projectId, task.modelVersionId());
        }
        return new ModelingTaskDetail(task, sameInputSuccess(projectId, task),
                versionActive, versionPublished, project.revision());
    }

    /**
     * 任务审计链（M05）：提交/重试 → 终态 → 导入 → 发布/回滚。
     *
     * <p>只读；任务不存在或不属于该项目时 404。事件按发生顺序返回。</p>
     */
    public List<AuditEvent> auditChain(long projectId, long taskId) {
        ModelingTask task = get(projectId, taskId);
        return auditService.modelingTaskChain(projectId, task.traceId(), task.modelVersionId(),
                MAX_AUDIT_CHAIN);
    }

    public PageResult<ModelingTask> list(long projectId, String status, int page, int pageSize) {
        projectService.get(projectId);
        if (page < 1) {
            throw DomainException.invalid("page 必须 >= 1");
        }
        if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
            throw DomainException.invalid("pageSize 必须在 1.." + MAX_PAGE_SIZE + " 之间");
        }
        ModelingTaskStatus filter = parseStatus(status);
        long total = taskRepository.count(projectId, filter);
        long offset = (long) (page - 1) * pageSize;
        List<ModelingTask> items = offset >= total ? List.of()
                : taskRepository.findPage(projectId, filter, (int) offset, pageSize);
        return new PageResult<>(items, page, pageSize, total);
    }

    public ModelingTaskSettings settings() {
        return settings;
    }

    // ------------------------------------------------------------------

    /** 同项目 + 同输入哈希的最近一次成功任务（排除自身）；无则返回 null。 */
    private ModelingTask sameInputSuccess(long projectId, ModelingTask task) {
        return taskRepository.findLatestSucceededByInputSha(projectId, task.inputSha256(), task.id())
                .orElse(null);
    }

    private ModelingTask enqueue(ModelingTask task) {
        try {
            executor.execute(() -> runner.run(task.id()));
            return task;
        } catch (RejectedExecutionException e) {
            ModelingTask failed = taskRepository.completeFailure(task.id(),
                    ModelingTaskErrors.QUEUE_FULL, "建模执行队列已满，请稍后重试",
                    task.diagnostics().withEngineFailure(null, "建模执行队列已满",
                            List.of(new FieldIssue(null, "queue", null, "有空闲执行槽位",
                                    "队列已满", "QUEUE_FULL")), null),
                    null, Instant.now(clock));
            audit(task.projectId(), task.actorId(), AuditAction.MODELING_TASK_FINISHED,
                    task.traceId(), failed, Map.of("errorCode", ModelingTaskErrors.QUEUE_FULL));
            throw new DomainException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    "建模执行队列已满，请稍后重试");
        }
    }

    private void audit(long projectId, long actorId, String action, String traceId,
                       ModelingTask task, Map<String, Object> extra) {
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("taskId", Long.toString(task.id()));
        detail.put("attemptNo", task.attemptNo());
        detail.put("inputSha256", task.inputSha256());
        detail.put("contractVersion", task.contractVersion());
        detail.put("crsKey", task.crsKey());
        detail.put("parameters", task.parameters().toMap());
        if (extra != null) {
            detail.putAll(extra);
        }
        try {
            if (ModelingTaskErrors.QUEUE_FULL.equals(detail.get("errorCode"))) {
                auditService.recordFailure(projectId, null, actorId, action, traceId, detail);
            } else {
                auditService.recordSuccess(projectId, null, actorId, action, traceId, detail);
            }
        } catch (RuntimeException e) {
            log.warn("建模任务 {} 审计写入失败：{}", task.id(), e.getMessage());
        }
    }

    private static String label(String label) {
        if (label == null || label.isBlank()) {
            return DEFAULT_LABEL;
        }
        return Validators.requireText(label, "label", MAX_LABEL_LENGTH);
    }

    private static ModelingTaskStatus parseStatus(String status) {
        if (status == null || status.isBlank()) {
            return null;
        }
        try {
            return ModelingTaskStatus.valueOf(status.trim().toUpperCase());
        } catch (IllegalArgumentException e) {
            throw DomainException.invalid("status 必须是 PENDING/RUNNING/SUCCEEDED/FAILED",
                    List.of(FieldIssue.of("status", "PENDING|RUNNING|SUCCEEDED|FAILED",
                            status, "FORMAT_INVALID")));
        }
    }

    /**
     * 提交结果。
     *
     * @param reused           true 表示命中了同输入的进行中任务
     * @param sameInputSuccess 同输入最近一次成功任务（可为 null），供“已有结果”提示
     */
    public record SubmitResult(ModelingTask task, boolean reused,
                               ModelingTask sameInputSuccess) {
    }
}
