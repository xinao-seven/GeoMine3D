package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.FieldIssue;

import java.util.List;
import java.util.Optional;

/**
 * 双表校验结果。
 *
 * <p>校验器不直接抛异常，而是把可继续的告警和阻断性错误一起返回，便于
 * M03 在任务详情里展示完整诊断；只有调用方决定写入规范化输入时才通过
 * {@link #toException()} 转成现有 REST 错误信封。</p>
 *
 * <p>{@code errorCount}/{@code warningCount} 是完整计数；{@code diagnostics}
 * 受限额影响可能被截断，此时 {@code diagnosticsTruncated=true}。</p>
 *
 * @param tables 校验通过时的规范化结果；存在错误时为空
 */
public record ModelingValidation(
        List<ModelingDiagnostic> diagnostics,
        int errorCount,
        int warningCount,
        boolean diagnosticsTruncated,
        Optional<NormalizedTables> tables
) {

    public ModelingValidation {
        diagnostics = List.copyOf(diagnostics);
        tables = tables == null ? Optional.empty() : tables;
    }

    public boolean hasErrors() {
        return errorCount > 0;
    }

    /** 已保留的错误明细；明细被截断时可能少于 {@link #errorCount()}。 */
    public List<ModelingDiagnostic> errors() {
        return diagnostics.stream()
                .filter(diagnostic -> diagnostic.severity() == DiagnosticSeverity.ERROR)
                .toList();
    }

    /** 已保留的告警明细。 */
    public List<ModelingDiagnostic> warnings() {
        return diagnostics.stream()
                .filter(diagnostic -> diagnostic.severity() == DiagnosticSeverity.WARNING)
                .toList();
    }

    /**
     * 转成统一错误信封：{@code MODELING_INPUT_INVALID} + 逐项 FieldIssue。
     * 未通过校验时调用；没有错误时属于调用方逻辑错误。
     */
    public DomainException toException() {
        if (!hasErrors()) {
            throw new IllegalStateException("校验没有错误，不应转换为异常");
        }
        String message = "建模输入校验失败：共 " + errorCount + " 个错误"
                + (diagnosticsTruncated ? "（诊断明细已截断）" : "");
        List<FieldIssue> issues = errors().stream()
                .map(ModelingDiagnostic::toFieldIssue)
                .toList();
        if (issues.isEmpty()) {
            // 极端情况下前 N 条明细全是告警，错误明细被截断；仍给出可定位提示
            issues = List.of(new FieldIssue(null, null, null, null, null,
                    "DIAGNOSTICS_TRUNCATED"));
        }
        return new DomainException(com.geomine3d.common.domain.ErrorCode.MODELING_INPUT_INVALID,
                message, issues);
    }
}
