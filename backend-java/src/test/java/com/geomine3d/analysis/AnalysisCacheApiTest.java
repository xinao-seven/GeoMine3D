package com.geomine3d.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.analysis.AnalysisAlgorithmRevision;
import com.geomine3d.domain.analysis.AnalysisCacheKey;
import com.geomine3d.domain.analysis.AnalysisModels.Point2;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import com.geomine3d.support.RedisTestContainer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W4-04 端到端缓存：真实 Redis Testcontainers + MySQL。
 *
 * <p>用 {@link ObjectStore} 探针证明命中不重新读取 GLB：第一次请求会读取壳文件，
 * 命中热层或冷层时 {@code objectStore.get(...)} 不再被调用。同时检查
 * {@code section_results} 行数、Redis 键存在性，以及任一参数变化都会换键重算。</p>
 */
@TestPropertySource(properties = {
        "app.analysis-cache.enabled=true",
        "app.analysis-cache.db-enabled=true",
        "spring.data.redis.connect-timeout=500ms",
        "spring.data.redis.timeout=500ms"
})
class AnalysisCacheApiTest extends AbstractApiTest {

    /** 合成包三角形位于局部 (0,0)-(1,0)-(0,1)，这条水平线穿过两条边。 */
    private static final double AX = PackageFixtures.ORIGIN_X + 0.1;
    private static final double AY = PackageFixtures.ORIGIN_Y + 0.25;
    private static final double BX = PackageFixtures.ORIGIN_X + 0.9;
    private static final double BY = PackageFixtures.ORIGIN_Y + 0.25;
    private static final String SECTION_ALGORITHM = "frozen-python-section-v1";
    private static final String REDIS_KEY_PREFIX = "geomine3d:analysis:";

    @Autowired
    private StringRedisTemplate redis;

    /** 与运行时一致的实现版本；测试构造的键必须与接口写入的键相同。 */
    @Autowired
    private AnalysisAlgorithmRevision algorithmRevision;

    @SpyBean
    private ObjectStore objectStore;

    @DynamicPropertySource
    static void redisProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.data.redis.host", RedisTestContainer::host);
        registry.add("spring.data.redis.port", RedisTestContainer::port);
    }

    @BeforeEach
    void clearRedis() {
        redis.execute((RedisCallback<Void>) connection -> {
            connection.serverCommands().flushDb();
            return null;
        });
    }

    @Test
    void secondIdenticalRequestIsServedFromRedisWithoutReadingGlb() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "cache-hit", "Gauss-Kruger").path("id").asText();
        long versionId = importVersion(admin, projectId);
        AnalysisCacheKey.Key key = sectionKey(versionId, AX, AY, BX, BY, 300.0);

        JsonNode first = section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, true);
        assertThat(first.path("objectCount").asInt()).isEqualTo(2);
        // 计算路径确实读过壳文件（每个对象一次）
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());
        assertThat(redis.hasKey(REDIS_KEY_PREFIX + key.fingerprint())).isTrue();
        assertThat(sectionRows(versionId)).isEqualTo(1);

        Mockito.clearInvocations(objectStore);
        JsonNode second = section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, true);

        assertThat(second).isEqualTo(first);
        verify(objectStore, never()).get(anyString());
        assertThat(sectionRows(versionId)).isEqualTo(1);
    }

    @Test
    void coldLayerServesAfterRedisEntryIsEvicted() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "cache-cold", "Gauss-Kruger").path("id").asText();
        long versionId = importVersion(admin, projectId);
        JsonNode first = section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, true);

        redis.execute((RedisCallback<Void>) connection -> {
            connection.serverCommands().flushDb();
            return null;
        });
        Mockito.clearInvocations(objectStore);
        JsonNode second = section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, true);

        assertThat(second).isEqualTo(first);
        // 冷层命中：不仅不读 GLB，也不会新增结果行。
        verify(objectStore, never()).get(anyString());
        assertThat(sectionRows(versionId)).isEqualTo(1);
    }

    @Test
    void changingEndpointWidthOrOrderChangesFingerprintAndRecomputes() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "cache-keys", "Gauss-Kruger").path("id").asText();
        long versionId = importVersion(admin, projectId);

        section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, true);
        assertThat(sectionRows(versionId)).isEqualTo(1);

        // 宽度变化
        Mockito.clearInvocations(objectStore);
        section(admin, projectId, versionId, AX, AY, BX, BY, 301.0, true);
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());
        assertThat(sectionRows(versionId)).isEqualTo(2);

        // A/B 交换
        Mockito.clearInvocations(objectStore);
        section(admin, projectId, versionId, BX, BY, AX, AY, 300.0, true);
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());
        assertThat(sectionRows(versionId)).isEqualTo(3);

        // 端点平移
        Mockito.clearInvocations(objectStore);
        section(admin, projectId, versionId, AX, AY, BX, BY + 0.01, 300.0, true);
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());
        assertThat(sectionRows(versionId)).isEqualTo(4);
    }

    @Test
    void corridorAndVirtualHoleResultsAreCachedInRedis() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "cache-kinds", "Gauss-Kruger").path("id").asText();
        long versionId = importVersion(admin, projectId);

        section(admin, projectId, versionId, AX, AY, BX, BY, 300.0, false);
        corridor(admin, projectId, versionId);
        virtual(admin, projectId, versionId);

        assertThat(redis.hasKey(REDIS_KEY_PREFIX + sectionKey(versionId, AX, AY, BX, BY, 300.0)
                .fingerprint())).isTrue();
        assertThat(redis.hasKey(REDIS_KEY_PREFIX + AnalysisCacheKey.corridor(versionId,
                new Point2(AX, AY), new Point2(BX, BY), 300.0, "corridor-projection-v1",
                algorithmRevision.value())
                .fingerprint())).isTrue();
        assertThat(redis.hasKey(REDIS_KEY_PREFIX + AnalysisCacheKey.virtualBorehole(versionId,
                new Point2(PackageFixtures.ORIGIN_X + 0.25, PackageFixtures.ORIGIN_Y + 0.25),
                "analysis_service.virtual_borehole@9bbdca6d", algorithmRevision.value())
                .fingerprint())).isTrue();
    }

    // ------------------------------------------------------------------

    private long importVersion(String admin, String projectId) throws Exception {
        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.twoLayers("cache"), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        return json(result).path("data").path("version").path("id").asLong();
    }

    private JsonNode section(String admin, String projectId, long versionId, double ax, double ay,
                             double bx, double by, double width, boolean assertObjects)
            throws Exception {
        JsonNode data = analyze("/section", admin, projectId,
                Map.of("modelVersionId", versionId,
                        "a", Map.of("x", ax, "y", ay),
                        "b", Map.of("x", bx, "y", by),
                        "corridorHalfWidthM", width));
        if (assertObjects) {
            assertThat(data.path("modelVersionId").asText()).isEqualTo(Long.toString(versionId));
            assertThat(data.path("algorithmVersion").asText()).isEqualTo(SECTION_ALGORITHM);
        }
        return data;
    }

    private JsonNode corridor(String admin, String projectId, long versionId) throws Exception {
        return analyze("/section-boreholes", admin, projectId,
                Map.of("modelVersionId", versionId,
                        "a", Map.of("x", AX, "y", AY),
                        "b", Map.of("x", BX, "y", BY),
                        "corridorHalfWidthM", 300.0));
    }

    private JsonNode virtual(String admin, String projectId, long versionId) throws Exception {
        return analyze("/virtual-borehole", admin, projectId,
                Map.of("modelVersionId", versionId,
                        "point", Map.of("x", PackageFixtures.ORIGIN_X + 0.25,
                                "y", PackageFixtures.ORIGIN_Y + 0.25)));
    }

    private JsonNode analyze(String path, String token, String projectId, Object body)
            throws Exception {
        MvcResult result = mockMvc.perform(
                        post("/api/v1/projects/{p}/analysis" + path, projectId)
                                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).path("data");
    }

    private long sectionRows(long versionId) {
        return count("SELECT COUNT(*) FROM section_results WHERE model_version_id = ? "
                + "AND algorithm_version = ?", versionId, SECTION_ALGORITHM);
    }

    private AnalysisCacheKey.Key sectionKey(long versionId, double ax, double ay,
                                            double bx, double by, double width) {
        return AnalysisCacheKey.section(versionId, new Point2(ax, ay), new Point2(bx, by), width,
                SECTION_ALGORITHM, algorithmRevision.value());
    }
}
