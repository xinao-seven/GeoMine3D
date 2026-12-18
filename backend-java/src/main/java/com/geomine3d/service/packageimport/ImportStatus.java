package com.geomine3d.service.packageimport;

/** 导入运行状态，与 {@code import_runs.status} 的 ENUM 对齐。 */
public enum ImportStatus {
    PENDING,
    RUNNING,
    SUCCESS,
    FAILED,
    CANCELED
}
