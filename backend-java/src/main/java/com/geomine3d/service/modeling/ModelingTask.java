package com.geomine3d.service.modeling;

import java.time.Instant;
import java.util.Map;

/**
 * 一次建模任务（{@code modeling_tasks}）。
 *
 * <p>任务由“不可变输入哈希 + 引擎参数”定义。重试创建新行并通过
 * {@code retryOf} 关联原任务；{@code inputRefTaskId} 指向真正保存规范化输入
 * 对象键的任务，重试沿用同一份输入，不重新解析用户上传。</p>
 *
 * <p>{@code engineProfile} 是引擎完成后写入的追溯信息（镜像 digest、4 个几何
 * 参数、外部修正、支持表 SHA、论文管线 provenance），同时回写到对应版本。</p>
 */
public record ModelingTask(
        long id,
        long projectId,
        long actorId,
        String label,
        ModelingTaskStatus status,
        String stage,
        int progress,
        String message,
        int attemptNo,
        Long retryOf,
        Long inputRefTaskId,
        String inputSha256,
        String dedupeKey,
        String contractVersion,
        String crsKey,
        String depthConvention,
        ModelingParameters parameters,
        Map<String, Object> inputProfile,
        Map<String, Object> engineProfile,
        ModelingTaskDiagnostics diagnostics,
        String logText,
        String errorCode,
        String errorMessage,
        Long importRunId,
        Long modelVersionId,
        String traceId,
        Instant createdAt,
        Instant updatedAt,
        Instant startedAt,
        Instant finishedAt
) {

    public ModelingTask {
        parameters = parameters == null ? ModelingParameters.defaults() : parameters;
        // 这些 map 的 value 允许为 null（例如未提供巷道支持表、镜像 inspect 失败）；
        // Map.copyOf 会拒绝 null，改用不可变 LinkedHashMap 保留真实语义。
        inputProfile = inputProfile == null ? Map.of()
                : java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(inputProfile));
        engineProfile = engineProfile == null ? Map.of()
                : java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(engineProfile));
        diagnostics = diagnostics == null ? ModelingTaskDiagnostics.empty() : diagnostics;
    }

    public boolean terminal() {
        return status.terminal();
    }

    /**
     * 是否允许人工重试。
     *
     * <p>输入校验类失败（422）重试同一输入不会变好，必须先修表重新提交；
     * 引擎失败、超时、队列拒绝、导入失败都可以沿用原输入开新尝试。</p>
     */
    public boolean retryable() {
        return status == ModelingTaskStatus.FAILED
                && !ModelingTaskErrors.INPUT_INVALID.equals(errorCode);
    }

    /** 实际提供规范化输入的任务 ID：首跑指向自己，重试指向原任务。 */
    public long effectiveInputRefTaskId() {
        return inputRefTaskId == null ? id : inputRefTaskId;
    }
}
