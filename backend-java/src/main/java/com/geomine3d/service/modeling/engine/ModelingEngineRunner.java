package com.geomine3d.service.modeling.engine;

/**
 * 引擎执行端口。
 *
 * <p>生产实现用 Docker（{@code geomine3d/modeling-engine:0.1.0}）运行固定镜像；
 * 单元测试与契约测试可用假实现直接写出合成产物，从而不依赖本机 Docker。
 * 领域层只关心“任务目录 + 产出目录 + 进度 + 退出码”。</p>
 */
public interface ModelingEngineRunner {

    EngineRunResult run(EngineRunRequest request, EngineProgressListener listener);
}
