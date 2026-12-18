package com.geomine3d.controller.packageimport.dto;

import com.geomine3d.common.web.ErrorDetail;
import com.geomine3d.controller.version.dto.VersionView;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.packageimport.ImportRun;
import com.geomine3d.service.project.ModelVersion;

import java.time.Instant;
import java.util.List;

/**
 * 导入运行视图（BREAKDOWN P0-2）。
 *
 * <p>{@code version} 只在成功时出现；{@code reused=true} 表示同包清单+钻孔快照
 * 已经登记过，本次返回既有版本而不新建。失败记录通过 {@code GET} 查询时
 * {@code errors} 给出可定位诊断。</p>
 *
 * <p>W7-02 异步任务额外返回 {@code progress}（0–100）与 {@code stage}
 * （QUEUED/RUNNING/…/SUCCESS/FAILED）；同步导入的成功记录固定为 100/SUCCESS。</p>
 */
public record ImportRunView(
        String id,
        String projectId,
        String status,
        VersionView version,
        boolean reused,
        List<String> warnings,
        List<ErrorDetail> errors,
        Integer progress,
        String stage,
        Instant createdAt,
        Instant completedAt,
        String traceId
) {
    public static ImportRunView from(ImportRun run, ModelVersion version, String crsKey,
                                     boolean reused) {
        VersionView versionView = version == null ? null : VersionView.from(version, crsKey);
        List<ErrorDetail> errorDetails = run.errors().stream()
                .map(ImportRunView::toDetail)
                .toList();
        return new ImportRunView(
                Long.toString(run.id()),
                Long.toString(run.projectId()),
                run.status().name(),
                versionView,
                reused,
                run.warnings(),
                errorDetails,
                run.progress(),
                run.stage(),
                run.createdAt(),
                run.updatedAt(),
                run.traceId());
    }

    private static ErrorDetail toDetail(FieldIssue issue) {
        return new ErrorDetail(issue.objectCode(), issue.field(), issue.path(),
                issue.expected(), issue.actual(), issue.reason());
    }
}
