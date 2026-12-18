package com.geomine3d.controller.modeling.dto;

import com.geomine3d.service.modeling.ModelingTask;

import java.time.Instant;

/** M03 SSE 推送的任务快照；字段只包含绘制进度条与跳转所需信息。 */
public record ModelingTaskEvent(
        String id,
        String projectId,
        String status,
        String stage,
        int progress,
        String message,
        int attemptNo,
        boolean retryable,
        String versionId,
        String importRunId,
        String traceId,
        Instant updatedAt
) {

    public static ModelingTaskEvent from(ModelingTask task) {
        return new ModelingTaskEvent(
                Long.toString(task.id()),
                Long.toString(task.projectId()),
                task.status().name(),
                task.stage(),
                task.progress(),
                task.message(),
                task.attemptNo(),
                task.retryable(),
                task.modelVersionId() == null ? null : Long.toString(task.modelVersionId()),
                task.importRunId() == null ? null : Long.toString(task.importRunId()),
                task.traceId(),
                task.updatedAt());
    }
}
