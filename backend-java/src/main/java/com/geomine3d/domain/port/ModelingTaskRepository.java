package com.geomine3d.domain.port;

import com.geomine3d.domain.modeling.ModelingTask;
import com.geomine3d.domain.modeling.ModelingTaskCreate;
import com.geomine3d.domain.modeling.ModelingTaskDiagnostics;
import com.geomine3d.domain.modeling.ModelingTaskStatus;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * 建模任务仓储端口（M03）。
 *
 * <p>状态机为 {@code PENDING → RUNNING → SUCCEEDED/FAILED}。所有状态推进都用
 * 带状态条件的 UPDATE（CAS），避免“先查后写”的竞态；进度写入只允许作用于
 * RUNNING 行，终态不会被迟到的进度覆盖。</p>
 */
public interface ModelingTaskRepository {

    /** 插入 PENDING 任务；dedupe_key 冲突时抛 {@code DuplicateKeyException}。 */
    ModelingTask insertPending(ModelingTaskCreate create);

    Optional<ModelingTask> findById(long id);

    Optional<ModelingTask> findByProjectIdAndId(long projectId, long id);

    /** 进行中任务去重：同项目 + 同输入哈希只允许一个 PENDING/RUNNING。 */
    Optional<ModelingTask> findActiveByDedupeKey(String dedupeKey);

    /**
     * 同项目 + 同输入哈希的最近一次成功任务（M05 回收链）。
     *
     * <p>终态成功后同输入可以再次提交；详情用它给出“已有同输入成功任务”的
     * 任务/版本链接。{@code excludeTaskId} 用于排除任务自身。</p>
     */
    Optional<ModelingTask> findLatestSucceededByInputSha(long projectId, String inputSha256,
                                                        long excludeTaskId);

    List<ModelingTask> findPage(long projectId, ModelingTaskStatus status, int offset, int limit);

    long count(long projectId, ModelingTaskStatus status);

    /** CAS 认领：只有把 PENDING 改成 RUNNING 的那一个执行者返回 true。 */
    boolean claimPending(long id, Instant now);

    /** 进度只允许写 RUNNING 行；百分比单调不回退。 */
    void updateProgress(long id, int percent, String stage, String message, Instant now);

    /** 写入规范化输入/支持表哈希；执行器据此组装 engineProfile。 */
    void updateInputProfile(long id, Map<String, Object> inputProfile, Instant now);

    /**
     * RUNNING → SUCCEEDED，并绑定 READY 版本与导入记录。
     * 若任务已离开 RUNNING，原样返回当前记录（不覆盖终态）。
     */
    ModelingTask completeSuccess(long id, long modelVersionId, long importRunId,
                                 Map<String, Object> engineProfile, String logText, Instant now);

    /** PENDING/RUNNING → FAILED；若已终态则原样返回当前记录。 */
    ModelingTask completeFailure(long id, String errorCode, String errorMessage,
                                 ModelingTaskDiagnostics diagnostics, String logText, Instant now);

    /**
     * 启动补偿扫描：把超过阈值未更新且仍为 PENDING/RUNNING 的任务标记 FAILED。
     *
     * @return 受影响行数
     */
    int failStale(Instant staleBefore, Instant now, String errorCode, String errorMessage);
}
