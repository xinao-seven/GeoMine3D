package com.geomine3d.service.modeling;

import java.time.Instant;

/**
 * 新建 PENDING 建模任务的参数集合。
 *
 * <p>repository 只做持久化，不生成业务字段；调用方负责输入哈希、去重键、
 * 任务标签和 traceId。</p>
 */
public record ModelingTaskCreate(
        long projectId,
        long actorId,
        String label,
        int attemptNo,
        Long retryOf,
        Long inputRefTaskId,
        String inputSha256,
        String dedupeKey,
        String contractVersion,
        String crsKey,
        String depthConvention,
        ModelingParameters parameters,
        ModelingTaskDiagnostics diagnostics,
        String traceId,
        Instant now
) {
}
