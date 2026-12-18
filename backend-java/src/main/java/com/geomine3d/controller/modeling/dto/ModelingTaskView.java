package com.geomine3d.controller.modeling.dto;

import com.geomine3d.service.modeling.ModelingParameters;
import com.geomine3d.service.modeling.ModelingTask;
import com.geomine3d.service.modeling.ModelingTaskDetail;
import com.geomine3d.service.modeling.ModelingTaskDiagnostics;

import java.time.Instant;
import java.util.Map;

/**
 * 建模任务详情/列表项（M03 REST 契约，M05 补回收与发布衔接字段）。
 *
 * <p>包含状态机快照、逐行/引擎诊断、日志摘要、engineProfile 与版本/导入关联；
 * M05 追加：</p>
 * <ul>
 *   <li>{@code sameInputSuccess}：已有同输入成功任务的链接（任务/版本/导入记录），
 *       用于“直接查看上次结果”；</li>
 *   <li>{@code versionReused}：本次导入是否按内容寻址复用了既有 READY 版本，
 *       前端据此提示“相同产物已存在，未重复建版本”；</li>
 *   <li>{@code versionUrl}/{@code publishUrl}/{@code rollbackUrl}：打开版本与
 *       发布/回滚入口（权限仍由既有 PUBLISH/ROLLBACK 权限点控制）；</li>
 *   <li>{@code versionActive}/{@code versionPublished}/{@code projectRevision}：
 *       发布所需的状态与乐观锁修订号；</li>
 *   <li>{@code retryUrl}：整任务重试入口（仅失败且可重试时给出）；</li>
 *   <li>{@code auditUrl}：提交→终态→导入→发布/回滚的审计链入口。</li>
 * </ul>
 */
public record ModelingTaskView(
        String id,
        String projectId,
        String label,
        String status,
        String stage,
        int progress,
        String message,
        int attemptNo,
        String retryOf,
        boolean retryable,
        String inputSha256,
        String contractVersion,
        String crsKey,
        String depthConvention,
        ModelingParameters parameters,
        ModelingTaskDiagnostics diagnostics,
        String logSummary,
        Map<String, Object> engineProfile,
        String errorCode,
        String errorMessage,
        String versionId,
        String importRunId,
        boolean versionReused,
        Boolean versionActive,
        Boolean versionPublished,
        Long projectRevision,
        String retryUrl,
        String versionUrl,
        String publishUrl,
        String rollbackUrl,
        String taskUrl,
        String auditUrl,
        SameInputSuccessView sameInputSuccess,
        String traceId,
        Instant createdAt,
        Instant updatedAt,
        Instant startedAt,
        Instant finishedAt
) {

    private static final int MAX_LOG_SUMMARY_CHARS = 8000;

    /** 列表/提交响应：不额外查询同输入成功任务与发布状态。 */
    public static ModelingTaskView from(ModelingTask task) {
        return build(task, null, null, null, null);
    }

    /** 提交响应：带上同输入成功任务，便于前端立即提示“已有结果”。 */
    public static ModelingTaskView from(ModelingTask task, ModelingTask sameInputSuccess) {
        return build(task, sameInputSuccess, null, null, null);
    }

    /** 详情响应：带同输入成功任务、版本发布状态与项目修订号。 */
    public static ModelingTaskView from(ModelingTaskDetail detail) {
        return build(detail.task(), detail.sameInputSuccess(), detail.versionActive(),
                detail.versionPublished(), detail.projectRevision());
    }

    private static ModelingTaskView build(ModelingTask task, ModelingTask sameInputSuccess,
                                          Boolean versionActive, Boolean versionPublished,
                                          Long projectRevision) {
        long projectId = task.projectId();
        String base = "/api/v1/projects/" + projectId;
        String taskUrl = base + "/modeling-tasks/" + task.id();
        String versionUrl = versionApiUrl(projectId, task.modelVersionId());
        return new ModelingTaskView(
                Long.toString(task.id()),
                Long.toString(projectId),
                task.label(),
                task.status().name(),
                task.stage(),
                task.progress(),
                task.message(),
                task.attemptNo(),
                task.retryOf() == null ? null : Long.toString(task.retryOf()),
                task.retryable(),
                task.inputSha256(),
                task.contractVersion(),
                task.crsKey(),
                task.depthConvention(),
                task.parameters(),
                task.diagnostics(),
                tail(task.logText(), MAX_LOG_SUMMARY_CHARS),
                task.engineProfile(),
                task.errorCode(),
                task.errorMessage(),
                task.modelVersionId() == null ? null : Long.toString(task.modelVersionId()),
                task.importRunId() == null ? null : Long.toString(task.importRunId()),
                Boolean.TRUE.equals(task.engineProfile().get("packageReused")),
                versionActive,
                versionPublished,
                projectRevision,
                task.retryable() ? taskUrl + "/retry" : null,
                versionUrl,
                versionUrl == null ? null : versionUrl + "/publish",
                versionUrl == null ? null : versionUrl + "/rollback",
                taskUrl,
                taskUrl + "/audit",
                sameInputSuccess == null ? null
                        : SameInputSuccessView.from(projectId, sameInputSuccess),
                task.traceId(),
                task.createdAt(),
                task.updatedAt(),
                task.startedAt(),
                task.finishedAt());
    }

    private static String versionApiUrl(long projectId, Long versionId) {
        return versionId == null ? null
                : "/api/v1/projects/" + projectId + "/versions/" + versionId;
    }

    private static String tail(String value, int max) {
        if (value == null || value.length() <= max) {
            return value;
        }
        return value.substring(value.length() - max);
    }

    /**
     * 同输入成功任务链接（M05）。
     *
     * <p>字段只含定位信息与时间，不复制任务详情；前端可据此跳转或提示
     * “该输入已有成功结果，可直接查看版本”。</p>
     */
    public record SameInputSuccessView(
            String taskId,
            String versionId,
            String importRunId,
            Instant finishedAt,
            String taskUrl,
            String versionUrl
    ) {
        static SameInputSuccessView from(long projectId, ModelingTask task) {
            return new SameInputSuccessView(
                    Long.toString(task.id()),
                    task.modelVersionId() == null ? null : Long.toString(task.modelVersionId()),
                    task.importRunId() == null ? null : Long.toString(task.importRunId()),
                    task.finishedAt(),
                    "/api/v1/projects/" + projectId + "/modeling-tasks/" + task.id(),
                    versionApiUrl(projectId, task.modelVersionId()));
        }
    }
}
