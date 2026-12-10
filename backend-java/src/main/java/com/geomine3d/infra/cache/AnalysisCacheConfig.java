package com.geomine3d.infra.cache;

import com.geomine3d.domain.analysis.AnalysisAlgorithmRevision;
import com.geomine3d.domain.analysis.AnalysisCacheService;
import com.geomine3d.domain.port.AnalysisCache;
import com.geomine3d.domain.port.AnalysisResultStore;
import com.geomine3d.domain.port.JsonPayloadCodec;
import com.geomine3d.infra.config.AppProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;

/**
 * W4-04 缓存装配。
 *
 * <p>开关、TTL、故障抑制窗口全部来自 {@code app.analysis-cache.*}。关闭开关时
 * 仍然装配 {@link AnalysisCacheService}，但它会短路成直接计算，避免业务层出现
 * 可选依赖分支。Redis 本身不参与装配条件判断——启动时不连 Redis，首次访问
 * 才建立连接，这样 Redis 宕机不会阻止服务启动（Q07）。</p>
 */
@Configuration
public class AnalysisCacheConfig {

    private static final Duration DEFAULT_TTL = Duration.ofHours(1);
    private static final Duration DEFAULT_BACKOFF = Duration.ofSeconds(10);

    /**
     * 实现版本参与缓存指纹。默认值来自 {@code app.analysis-cache.algorithm-revision}
     * （application.yml 取应用版本号），便于发布新代码时统一换键。
     */
    @Bean
    public AnalysisAlgorithmRevision analysisAlgorithmRevision(AppProperties properties) {
        AppProperties.AnalysisCacheSettings settings = properties.analysisCache();
        return new AnalysisAlgorithmRevision(settings == null ? null : settings.algorithmRevision());
    }

    @Bean
    public AnalysisCache analysisCache(StringRedisTemplate redisTemplate, AppProperties properties) {
        AppProperties.AnalysisCacheSettings settings = properties.analysisCache();
        boolean enabled = settings != null && Boolean.TRUE.equals(settings.enabled());
        String prefix = settings == null ? RedisAnalysisCache.DEFAULT_KEY_PREFIX : settings.keyPrefix();
        Duration backoff = settings == null || settings.failureBackoff() == null
                ? DEFAULT_BACKOFF : settings.failureBackoff();
        return new RedisAnalysisCache(redisTemplate, enabled, prefix, backoff);
    }

    @Bean
    public AnalysisCacheService analysisCacheService(AnalysisCache analysisCache,
                                                     AnalysisResultStore resultStore,
                                                     JsonPayloadCodec codec,
                                                     AppProperties properties) {
        AppProperties.AnalysisCacheSettings settings = properties.analysisCache();
        boolean enabled = settings != null && Boolean.TRUE.equals(settings.enabled());
        boolean dbEnabled = settings == null || !Boolean.FALSE.equals(settings.dbEnabled());
        Duration ttl = settings == null || settings.ttl() == null ? DEFAULT_TTL : settings.ttl();
        return new AnalysisCacheService(analysisCache, resultStore, codec, enabled, dbEnabled, ttl);
    }
}
