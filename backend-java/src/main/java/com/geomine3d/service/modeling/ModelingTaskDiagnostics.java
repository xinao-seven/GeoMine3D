package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.FieldIssue;

import java.util.List;

/**
 * 建模任务诊断（M03）。
 *
 * <p>两类诊断分开保存，便于前端按来源展示：</p>
 * <ul>
 *   <li>{@code validation}：M01 双表逐行诊断（提交时已通过，通常只含告警）；</li>
 *   <li>{@code engineCode}/{@code engineMessage}/{@code engineDetails}：引擎退出码
 *       非 0 时从 {@code engine/result.json} 与 stderr 提取的可定位信息。</li>
 * </ul>
 *
 * <p>{@code stderrTail} 只保留尾部，避免把整段进程日志塞进 JSON 列。</p>
 */
public record ModelingTaskDiagnostics(
        List<ModelingDiagnostic> validation,
        String engineCode,
        String engineMessage,
        List<FieldIssue> engineDetails,
        String stderrTail
) {

    public ModelingTaskDiagnostics {
        validation = validation == null ? List.of() : List.copyOf(validation);
        engineDetails = engineDetails == null ? List.of() : List.copyOf(engineDetails);
    }

    public static ModelingTaskDiagnostics empty() {
        return new ModelingTaskDiagnostics(List.of(), null, null, List.of(), null);
    }

    public static ModelingTaskDiagnostics ofValidation(List<ModelingDiagnostic> validation) {
        return new ModelingTaskDiagnostics(validation, null, null, List.of(), null);
    }

    /** 保留双表告警，追加一次引擎失败诊断。 */
    public ModelingTaskDiagnostics withEngineFailure(String code, String message,
                                                     List<FieldIssue> details, String stderrTail) {
        return new ModelingTaskDiagnostics(validation, code, message, details, stderrTail);
    }
}
