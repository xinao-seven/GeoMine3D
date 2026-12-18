package com.geomine3d.service.packageimport;

import com.geomine3d.common.domain.FieldIssue;

import java.time.Instant;
import java.util.List;

/**
 * 一次导入运行记录（{@code import_runs}）。
 *
 * <p>W2 的同步导入：成功记录与版本/资产同事务提交；校验失败先回滚业务写入，
 * 再单独持久化 FAILED 记录，保证失败诊断可查且不留下部分可见版本。</p>
 *
 * <p>W7-02 起同一张表也承载异步导入任务：
 * {@code PENDING → RUNNING → SUCCESS/FAILED}。{@code progress}/{@code stage}
 * 是进度快照（百分比 + 阶段名），随每次阶段推进写回 diagnostics JSON，
 * SSE 断线重连时直接读当前已提交状态，不需要持久事件流。</p>
 */
public record ImportRun(
        long id,
        long projectId,
        Long modelVersionId,
        long actorId,
        ImportStatus status,
        String traceId,
        List<String> warnings,
        List<FieldIssue> errors,
        Integer progress,
        String stage,
        Instant createdAt,
        Instant updatedAt
) {
    public ImportRun {
        warnings = warnings == null ? List.of() : List.copyOf(warnings);
        errors = errors == null ? List.of() : List.copyOf(errors);
    }

    /** SUCCESS/FAILED/CANCELED 为终态；SSE 收到终态后关闭连接。 */
    public boolean terminal() {
        return status == ImportStatus.SUCCESS || status == ImportStatus.FAILED
                || status == ImportStatus.CANCELED;
    }
}
