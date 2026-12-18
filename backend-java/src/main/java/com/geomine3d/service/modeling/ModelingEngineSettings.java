package com.geomine3d.service.modeling;

import java.nio.file.Path;
import java.time.Duration;

/**
 * 建模引擎执行配置（domain 视角）。
 *
 * <p>由 infra 的配置绑定从 {@code app.modeling.engine.*} 转换而来，避免 domain
 * 直接依赖 Spring 配置类；默认值在转换时补齐。</p>
 */
public record ModelingEngineSettings(
        String image,
        Duration timeout,
        String cpus,
        String memory,
        int pidsLimit,
        String network,
        Path workRoot,
        boolean keepWork
) {
}
