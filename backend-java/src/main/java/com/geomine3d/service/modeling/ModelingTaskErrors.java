package com.geomine3d.service.modeling;

/** 建模任务稳定错误码（写入 {@code modeling_tasks.error_code}，不是 HTTP 错误码）。 */
public final class ModelingTaskErrors {

    /** 双表行级/引擎输入错误；需要修表后重新提交。 */
    public static final String INPUT_INVALID = "MODELING_INPUT_INVALID";

    /** 容器非零退出、产物契约不符、导入失败或超时。 */
    public static final String ENGINE_FAILED = "MODELING_ENGINE_FAILED";

    /** 执行器队列已满（任务尚未开始）。 */
    public static final String QUEUE_FULL = "MODELING_QUEUE_FULL";

    /** 服务重启时超过阈值仍未更新，由启动补偿标记。 */
    public static final String TASK_INTERRUPTED = "MODELING_TASK_INTERRUPTED";

    private ModelingTaskErrors() {
    }
}
