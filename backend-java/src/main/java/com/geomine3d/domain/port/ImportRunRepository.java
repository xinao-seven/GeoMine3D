package com.geomine3d.domain.port;

import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.ImportRun;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/** 导入运行记录仓储端口；同步运行与 W7-02 异步任务共用 {@code import_runs}。 */
public interface ImportRunRepository {

    ImportRun insertSuccess(long projectId, long modelVersionId, long actorId, String traceId,
                            List<String> warnings, Instant now);

    ImportRun insertFailure(long projectId, Long modelVersionId, long actorId, String traceId,
                            List<FieldIssue> errors, Instant now);

    Optional<ImportRun> findByProjectIdAndId(long projectId, long id);

    // ------------------------------------------------------------------
    // W7-02 异步任务状态机
    // ------------------------------------------------------------------

    /** 新建 PENDING 任务；真正的执行由调度器认领。 */
    ImportRun insertPending(long projectId, long actorId, String traceId, Instant now);

    /**
     * CAS 认领：{@code UPDATE ... SET status='RUNNING' WHERE id=? AND status='PENDING'}。
     *
     * @return true 表示本调用者是唯一认领成功的执行者；false 表示任务不存在或已被认领
     */
    boolean claimPending(long id, Instant now);

    /** RUNNING → SUCCESS，并绑定 READY 版本；若任务已离开 RUNNING 则原样返回当前记录。 */
    ImportRun completeSuccess(long id, long modelVersionId, List<String> warnings, Instant now);

    /** PENDING/RUNNING → FAILED；若任务已终态则原样返回当前记录。 */
    ImportRun completeFailure(long id, List<FieldIssue> errors, Instant now);

    /** 写入阶段进度；只在 RUNNING 状态生效，避免覆盖终态。 */
    void updateProgress(long id, int percent, String stage, Instant now);

    Optional<ImportRun> findById(long id);

    /**
     * 启动补偿扫描：把 {@code updated_at < staleBefore} 且仍为 PENDING/RUNNING 的任务
     * 批量标记 FAILED。返回受影响行数。
     */
    int failStale(Instant staleBefore, Instant now, List<FieldIssue> errors);
}
