package com.geomine3d.service.modeling;

/**
 * 建模输入诊断级别。
 *
 * <p>ERROR 会阻断建模任务（不写规范化表）；WARNING 允许继续，但必须随任务
 * 结果返回并在界面可见。</p>
 */
public enum DiagnosticSeverity {
    ERROR,
    WARNING
}
