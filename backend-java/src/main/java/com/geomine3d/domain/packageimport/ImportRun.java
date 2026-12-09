package com.geomine3d.domain.packageimport;

import com.geomine3d.domain.common.FieldIssue;

import java.time.Instant;
import java.util.List;

/**
 * 一次同步导入运行记录（{@code import_runs}）。
 *
 * <p>W2 只做同步导入：成功记录与版本/资产同事务提交；校验失败先回滚业务写入，
 * 再单独持久化 FAILED 记录，保证失败诊断可查且不留下部分可见版本。</p>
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
        Instant createdAt,
        Instant updatedAt
) {
    public ImportRun {
        warnings = warnings == null ? List.of() : List.copyOf(warnings);
        errors = errors == null ? List.of() : List.copyOf(errors);
    }
}
