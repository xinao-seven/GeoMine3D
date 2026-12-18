package com.geomine3d.service.modeling.engine;

/**
 * 引擎进度回调。
 *
 * <p>实现方通常把进度写回 {@code modeling_tasks}，由 SSE 轮询数据库推送；
 * 回调必须快速返回，不能阻塞 stdout 读取线程。</p>
 */
@FunctionalInterface
public interface EngineProgressListener {

    EngineProgressListener NOOP = (stage, percent, message) -> {
    };

    void onProgress(String stage, double percent, String message);
}
