package com.geomine3d.service.modeling;

/** 建模任务状态，与 {@code modeling_tasks.status} 的 ENUM 对齐。 */
public enum ModelingTaskStatus {
    PENDING,
    RUNNING,
    SUCCEEDED,
    FAILED;

    /** 终态后不再接受进度写入，SSE 收到终态事件即可关闭。 */
    public boolean terminal() {
        return this == SUCCEEDED || this == FAILED;
    }
}
