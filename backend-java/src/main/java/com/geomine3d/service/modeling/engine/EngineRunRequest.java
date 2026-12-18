package com.geomine3d.service.modeling.engine;

import java.nio.file.Path;
import java.time.Duration;

/**
 * 一次建模引擎执行的输入。
 *
 * <p>执行器只负责准备任务目录和产物目录；容器/进程细节由
 * {@link ModelingEngineRunner} 的实现负责。任务目录以只读方式挂载，
 * 产物目录可写，两者都在本次任务的工作根目录下。</p>
 *
 * @param taskId     任务 ID，用于容器名与日志追溯
 * @param label      任务标签，写入容器 label 便于运维定位
 * @param image      引擎镜像（repository:tag）
 * @param taskDir    引擎输入目录（location.csv / strata.csv / params.json / 支持表）
 * @param outDir     引擎产物目录（explicit/ hybrid/ engine/ ...）
 * @param timeout    最长执行时间；超时后必须强制结束容器
 * @param cpus       Docker CPU 限额（例如 "2"）
 * @param memory     Docker 内存限额（例如 "4g"）
 * @param pidsLimit  Docker PID 限额
 * @param network    Docker 网络模式；引擎不需要外网，默认 none
 */
public record EngineRunRequest(
        long taskId,
        String label,
        String image,
        Path taskDir,
        Path outDir,
        Duration timeout,
        String cpus,
        String memory,
        int pidsLimit,
        String network
) {
}
