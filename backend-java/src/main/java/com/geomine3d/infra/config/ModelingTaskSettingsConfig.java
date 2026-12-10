package com.geomine3d.infra.config;

import com.geomine3d.domain.modeling.ModelingEngineSettings;
import com.geomine3d.domain.modeling.ModelingTaskSettings;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.nio.file.Path;
import java.time.Duration;

/**
 * 把 {@code app.modeling.*} 绑定转换为 domain 配置记录。
 *
 * <p>domain 服务只依赖 {@link ModelingTaskSettings}/{@link ModelingEngineSettings}，
 * 不直接依赖 Spring 的 {@link AppProperties}。转换时集中补齐默认值，避免各调用点
 * 重复判空。</p>
 */
@Configuration
public class ModelingTaskSettingsConfig {

    private static final long DEFAULT_INPUT_MAX_BYTES = 64L * 1024 * 1024;
    private static final Duration DEFAULT_SSE_TIMEOUT = Duration.ofMinutes(3);
    private static final Duration DEFAULT_SSE_POLL = Duration.ofMillis(300);
    private static final Duration DEFAULT_STALE_TIMEOUT = Duration.ofMinutes(35);
    private static final Duration DEFAULT_ENGINE_TIMEOUT = Duration.ofMinutes(30);

    @Bean
    public ModelingTaskSettings modelingTaskSettings(AppProperties properties) {
        AppProperties.ModelingSettings modeling = properties.modeling();
        AppProperties.EngineSettings engine = modeling == null ? null : modeling.engine();
        return new ModelingTaskSettings(
                positive(modeling == null ? null : modeling.inputMaxBytes(), DEFAULT_INPUT_MAX_BYTES),
                duration(modeling == null ? null : modeling.sseTimeout(), DEFAULT_SSE_TIMEOUT),
                duration(modeling == null ? null : modeling.ssePollInterval(), DEFAULT_SSE_POLL),
                duration(modeling == null ? null : modeling.staleTimeout(), DEFAULT_STALE_TIMEOUT),
                new ModelingEngineSettings(
                        text(engine == null ? null : engine.image(), "geomine3d/modeling-engine:0.1.0"),
                        duration(engine == null ? null : engine.timeout(), DEFAULT_ENGINE_TIMEOUT),
                        text(engine == null ? null : engine.cpus(), "2"),
                        text(engine == null ? null : engine.memory(), "4g"),
                        engine == null || engine.pidsLimit() == null || engine.pidsLimit() < 16
                                ? 256 : engine.pidsLimit(),
                        text(engine == null ? null : engine.network(), "none"),
                        workRoot(engine == null ? null : engine.workRoot()),
                        engine != null && Boolean.TRUE.equals(engine.keepWork())));
    }

    private static long positive(Long value, long fallback) {
        return value == null || value <= 0 ? fallback : value;
    }

    private static Duration duration(Duration value, Duration fallback) {
        return value == null || value.isZero() || value.isNegative() ? fallback : value;
    }

    private static String text(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.trim();
    }

    private static Path workRoot(String value) {
        if (value == null || value.isBlank()) {
            return Path.of(System.getProperty("java.io.tmpdir"), "geomine3d-modeling");
        }
        return Path.of(value.trim());
    }
}
