package com.geomine3d.service.modeling;

/**
 * 写入任务目录后的规范化输入引用。
 *
 * <p>对象键供 Python 引擎/导入适配层读取，SHA-256 供任务幂等与审计追溯。</p>
 */
public record PreparedModelingInput(
        String taskId,
        String locationObjectKey,
        String strataObjectKey,
        String summaryObjectKey,
        String locationSha256,
        String strataSha256,
        String summarySha256,
        ModelingSummary summary
) {
}
