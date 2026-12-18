package com.geomine3d.service.modeling.engine;

import java.util.Map;

/**
 * 一次引擎执行的原始结果。
 *
 * @param exitCode       进程退出码；超时为 -1
 * @param timedOut       是否被 Java 侧强制超时结束
 * @param durationMillis 墙钟耗时
 * @param stdoutTail     stdout 尾部（含 [progress] 协议行），用于详情排错
 * @param stderrTail     stderr 尾部（论文管线诊断在这里）
 * @param result         {@code engine/result.json} 解析结果；不存在时为 null
 * @param manifest       {@code engine/manifest.json} 解析结果；不存在时为 null
 * @param image          镜像身份（inspect 失败时 imageId 可为 null）
 */
public record EngineRunResult(
        int exitCode,
        boolean timedOut,
        long durationMillis,
        String stdoutTail,
        String stderrTail,
        Map<String, Object> result,
        Map<String, Object> manifest,
        ImageIdentity image
) {

    public EngineRunResult {
        // result/manifest 可能含 null 值（例如引擎未写出某字段），不能用 Map.copyOf
        result = result == null ? Map.of()
                : java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(result));
        manifest = manifest == null ? Map.of()
                : java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(manifest));
        image = image == null ? ImageIdentity.unavailable(null) : image;
    }

    /** 引擎是否声明成功（退出码 0 且 result-json.ok=true）。 */
    public boolean ok() {
        return !timedOut && exitCode == 0 && Boolean.TRUE.equals(result.get("ok"));
    }
}
