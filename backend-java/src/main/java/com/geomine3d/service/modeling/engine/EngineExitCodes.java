package com.geomine3d.service.modeling.engine;

import com.geomine3d.service.modeling.ModelingTaskErrors;

/**
 * M02 引擎退出码到任务错误码的映射（单一事实来源，便于单测）。
 *
 * <p>引擎约定（modeling-engine/README §4）：</p>
 * <ul>
 *   <li>0 成功；</li>
 *   <li>2 params.json 缺失/非法/越界；3 任务输入或冻结资产缺失/不合法；</li>
 *   <li>4 论文管线执行异常；5 产物契约不符；6 vendor provenance 不符；
 *       7 输出目录已有完成产物。</li>
 * </ul>
 *
 * <p>M03 口径：2/3 属于“输入问题”，返回 {@code MODELING_INPUT_INVALID} 并带引擎
 * 诊断，用户需修表；其余非零退出与超时统一 {@code MODELING_ENGINE_FAILED}。</p>
 */
public final class EngineExitCodes {

    private EngineExitCodes() {
    }

    public static boolean inputInvalid(int exitCode) {
        return exitCode == 2 || exitCode == 3;
    }

    public static String taskErrorCode(int exitCode, boolean timedOut) {
        if (timedOut) {
            return ModelingTaskErrors.ENGINE_FAILED;
        }
        return inputInvalid(exitCode) ? ModelingTaskErrors.INPUT_INVALID
                : ModelingTaskErrors.ENGINE_FAILED;
    }

    /** 稳定原因码，写入诊断的 reason 字段。 */
    public static String reason(int exitCode, boolean timedOut) {
        if (timedOut) {
            return "ENGINE_TIMEOUT";
        }
        return switch (exitCode) {
            case 0 -> "OK";
            case 2 -> "ENGINE_PARAMS_INVALID";
            case 3 -> "ENGINE_INPUT_INVALID";
            case 4 -> "ENGINE_PIPELINE_FAILED";
            case 5 -> "ENGINE_OUTPUT_CONTRACT";
            case 6 -> "ENGINE_PROVENANCE_MISMATCH";
            case 7 -> "ENGINE_OUTPUT_EXISTS";
            default -> "ENGINE_EXIT_" + exitCode;
        };
    }
}
