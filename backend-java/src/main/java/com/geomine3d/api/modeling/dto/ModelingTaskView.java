package com.geomine3d.api.modeling.dto;

import com.geomine3d.domain.modeling.ModelingParameters;
import com.geomine3d.domain.modeling.ModelingTask;
import com.geomine3d.domain.modeling.ModelingTaskDiagnostics;

import java.time.Instant;
import java.util.Map;

/**
 * 建模任务详情/列表项（M03 REST 契约）。
 *
 * <p>包含状态机快照、逐行/引擎诊断、日志摘要、engineProfile 与版本/导入关联，
 * 前端可据此展示进度、失败定位和“查看版本”入口。</p>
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
        String traceId,
        Instant createdAt,
        Instant updatedAt,
        Instant startedAt,
        Instant finishedAt
) {

    private static final int MAX_LOG_SUMMARY_CHARS = 8000;

    public static ModelingTaskView from(ModelingTask task) {
        return new ModelingTaskView(
                Long.toString(task.id()),
                Long.toString(task.projectId()),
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
                task.traceId(),
                task.createdAt(),
                task.updatedAt(),
                task.startedAt(),
                task.finishedAt());
    }

    private static String tail(String value, int max) {
        if (value == null || value.length() <= max) {
            return value;
        }
        return value.substring(value.length() - max);
    }
}
