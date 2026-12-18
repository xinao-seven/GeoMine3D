package com.geomine3d.service.packageimport;

/**
 * 导入进度回调：同步导入使用 {@link #NOOP}，异步任务把阶段写回 {@code import_runs}。
 *
 * <p>百分比只是面向用户的阶段提示，不参与业务判断；同一步骤重复上报是幂等的。</p>
 */
@FunctionalInterface
public interface ProgressListener {

    void report(int percent, String stage);

    ProgressListener NOOP = (percent, stage) -> {
    };
}
