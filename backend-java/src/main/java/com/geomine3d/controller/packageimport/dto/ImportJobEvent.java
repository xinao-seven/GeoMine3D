package com.geomine3d.controller.packageimport.dto;

import com.geomine3d.service.packageimport.ImportRun;

import java.time.Instant;

/**
 * SSE 推送的任务快照（W7-02）。
 *
 * <p>只包含客户端绘制进度条所需字段；成功后附带 {@code versionId}，
 * 客户端随后可调用版本详情接口。断线重连时服务端会先发当前快照，
 * 终态任务也会立即收到终态事件并关闭连接。</p>
 */
public record ImportJobEvent(
        String id,
        String projectId,
        String status,
        Integer progress,
        String stage,
        String versionId,
        String traceId,
        Instant updatedAt
) {
    public static ImportJobEvent from(ImportRun run) {
        return new ImportJobEvent(
                Long.toString(run.id()),
                Long.toString(run.projectId()),
                run.status().name(),
                run.progress(),
                run.stage(),
                run.modelVersionId() == null ? null : Long.toString(run.modelVersionId()),
                run.traceId(),
                run.updatedAt());
    }
}
