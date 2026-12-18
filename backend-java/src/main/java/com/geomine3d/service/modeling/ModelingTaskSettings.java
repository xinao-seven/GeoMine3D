package com.geomine3d.service.modeling;

import java.time.Duration;

/**
 * 建模任务编排配置（domain 视角）。
 *
 * @param inputMaxBytes   单个上传文件字节上限（双表/支持表）
 * @param sseTimeout      SSE 连接最长存活时间
 * @param ssePollInterval SSE 轮询数据库间隔
 * @param staleTimeout    启动补偿阈值
 * @param engine          引擎容器执行配置
 */
public record ModelingTaskSettings(
        long inputMaxBytes,
        Duration sseTimeout,
        Duration ssePollInterval,
        Duration staleTimeout,
        ModelingEngineSettings engine
) {
}
