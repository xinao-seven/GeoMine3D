package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.FieldIssue;

/**
 * 一条逐行/文件级诊断（BREAKDOWN_PHASE2 §2.1 的 diagnostics 元素）。
 *
 * <p>与现有 REST 错误信封的 {@link FieldIssue} 保持一一对应：</p>
 * <ul>
 *   <li>{@code objectCode} ← {@code holeCode}</li>
 *   <li>{@code field} ← {@code column}</li>
 *   <li>{@code path} ← {@code file}（有行号时追加 {@code #L行号}）</li>
 *   <li>{@code expected}/{@code actual} 原样传递</li>
 *   <li>{@code reason} ← {@code code}</li>
 * </ul>
 *
 * @param severity ERROR 或 WARNING
 * @param code     稳定诊断码，见 {@link ModelingDiagnosticCodes}
 * @param file     逻辑文件：locationFile / strataFile；请求级问题为 null
 * @param row      1 起的物理行号（表头为第 1 行）；文件级问题为 null
 * @param column   字段名；行级结构问题可为 null
 * @param holeCode 原始孔号（已去首尾空白）；文件级问题为 null
 * @param expected 期望值/格式
 * @param actual   实际值
 * @param message  中文说明，供界面直接展示
 */
public record ModelingDiagnostic(
        DiagnosticSeverity severity,
        String code,
        String file,
        Integer row,
        String column,
        String holeCode,
        String expected,
        String actual,
        String message
) {

    /** 转换为 REST 错误信封的字段级明细，沿用现有 traceId/错误码体系。 */
    public FieldIssue toFieldIssue() {
        String path = row == null ? file : file + "#L" + row;
        return new FieldIssue(holeCode, column, path, expected, actual, code);
    }
}
