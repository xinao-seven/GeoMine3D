package com.geomine3d.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.service.analysis.AnalysisAlgorithmRevision;
import com.geomine3d.service.analysis.AnalysisCacheKey;
import com.geomine3d.service.analysis.AnalysisModels.Point2;
import com.geomine3d.support.AbstractWebTest;
import com.geomine3d.support.RedisTestContainer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W4-04 性能取证（默认跳过，显式 {@code -Dgeomine3d.perf=true} 运行）。
 *
 * <p>口径：同一进程内通过 MockMvc 调用分析接口，排除网络与容器差异；
 * 每个“未缓存”样本都先删除 Redis 键与 {@code section_results} 行，确保是真实重算；
 * 每个“缓存”样本直接命中 Redis。n=30，统计 P50/P95/mean。数字写入
 * {@code docs/java-backend/W4-04_CACHE.md}。</p>
 */
@EnabledIfSystemProperty(named = "geomine3d.perf", matches = "true")
@TestPropertySource(properties = {
        "app.analysis-cache.enabled=true",
        "app.analysis-cache.db-enabled=true",
        "spring.data.redis.connect-timeout=500ms",
        "spring.data.redis.timeout=500ms"
})
class AnalysisCachePerformanceIT extends AbstractWebTest {

    private static final String DEFAULT_PACKAGE = "E:/thesis/experiments/models/deliveries/"
            + "hybrid_five_unit_gpr_engineering_20261204/hybrid";
    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";
    private static final double AX = 37421672.485, AY = 4300144.085;
    private static final double BX = 37434472.485, BY = 4300144.085;
    private static final double CORRIDOR_WIDTH = 300.0;
    private static final int WARMUP = 5;
    private static final int N = 30;

    @Autowired
    private StringRedisTemplate redis;

    /** 实现版本参与指纹；性能测试删除的键必须与接口写入的一致。 */
    @Autowired
    private AnalysisAlgorithmRevision algorithmRevision;

    @DynamicPropertySource
    static void redisProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.data.redis.host", RedisTestContainer::host);
        registry.add("spring.data.redis.port", RedisTestContainer::port);
    }

    @Test
    void compareDirectComputeAgainstCache() throws Exception {
        Path root = Path.of(System.getProperty("geomine3d.package", DEFAULT_PACKAGE));
        org.junit.jupiter.api.Assumptions.assumeTrue(
                Files.isRegularFile(root.resolve("catalog.json")),
                "缺少正式包，跳过性能取证：" + root);

        String admin = adminToken();
        String projectId = createProject(admin, "perf-" + UUID.randomUUID(), "Gauss-Kruger")
                .path("id").asText();
        MvcResult imported = importRealPackage(admin, projectId, root);
        assertThat(imported.getResponse().getStatus()).isEqualTo(201);
        long versionId = json(imported).path("data").path("version").path("id").asLong();

        Point2 a = new Point2(AX, AY);
        Point2 b = new Point2(BX, BY);
        String sectionKey = redisKey(AnalysisCacheKey.section(versionId, a, b, CORRIDOR_WIDTH,
                "frozen-python-section-v1", algorithmRevision.value()).fingerprint());
        String corridorKey = redisKey(AnalysisCacheKey.corridor(versionId, a, b, CORRIDOR_WIDTH,
                "corridor-projection-v1", algorithmRevision.value()).fingerprint());
        Point2 point = new Point2(37428072.485, 4300144.085);
        String virtualKey = redisKey(AnalysisCacheKey.virtualBorehole(versionId, point,
                "analysis_service.virtual_borehole@9bbdca6d", algorithmRevision.value())
                .fingerprint());

        // 预热 JIT 与连接池。
        for (int i = 0; i < WARMUP; i++) {
            evictSection(versionId, sectionKey, corridorKey);
            section(admin, projectId, versionId);
            evictCorridor(versionId, corridorKey);
            corridor(admin, projectId, versionId);
            redis.delete(virtualKey);
            virtual(admin, projectId, versionId);
        }

        List<Long> directSection = new ArrayList<>();
        List<Long> directCorridor = new ArrayList<>();
        List<Long> directVirtual = new ArrayList<>();
        for (int i = 0; i < N; i++) {
            evictSection(versionId, sectionKey, corridorKey);
            directSection.add(time(() -> section(admin, projectId, versionId)));

            evictCorridor(versionId, corridorKey);
            directCorridor.add(time(() -> corridor(admin, projectId, versionId)));

            redis.delete(virtualKey);
            directVirtual.add(time(() -> virtual(admin, projectId, versionId)));
        }

        // 重新填满缓存，再测命中延迟。
        evictSection(versionId, sectionKey, corridorKey);
        section(admin, projectId, versionId);
        evictCorridor(versionId, corridorKey);
        corridor(admin, projectId, versionId);
        redis.delete(virtualKey);
        virtual(admin, projectId, versionId);
        List<Long> cachedSection = new ArrayList<>();
        List<Long> cachedCorridor = new ArrayList<>();
        List<Long> cachedVirtual = new ArrayList<>();
        for (int i = 0; i < N; i++) {
            cachedSection.add(time(() -> section(admin, projectId, versionId)));
            cachedCorridor.add(time(() -> corridor(admin, projectId, versionId)));
            cachedVirtual.add(time(() -> virtual(admin, projectId, versionId)));
        }

        report("section", directSection, cachedSection);
        report("corridor", directCorridor, cachedCorridor);
        report("virtual", directVirtual, cachedVirtual);
    }

    /** 剖面重算需要同时清掉内嵌走廊；DB 冷层按版本整表清除。 */
    private void evictSection(long versionId, String sectionKey, String corridorKey) {
        redis.delete(sectionKey);
        redis.delete(corridorKey);
        jdbcTemplate.update("DELETE FROM section_results WHERE model_version_id = ?", versionId);
    }

    private void evictCorridor(long versionId, String corridorKey) {
        redis.delete(corridorKey);
        jdbcTemplate.update("DELETE FROM section_results WHERE model_version_id = ? "
                + "AND algorithm_version = ?", versionId, "corridor-projection-v1");
    }

    private long time(ThrowingRunnable action) {
        long start = System.nanoTime();
        try {
            action.run();
        } catch (Exception e) {
            throw new IllegalStateException("性能样本调用失败", e);
        }
        return (System.nanoTime() - start) / 1_000_000L;
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private void report(String endpoint, List<Long> direct, List<Long> cached) {
        System.out.printf("PERF %s direct %s%n", endpoint, stats(direct));
        System.out.printf("PERF %s cached %s%n", endpoint, stats(cached));
    }

    private String stats(List<Long> values) {
        List<Long> sorted = new ArrayList<>(values);
        sorted.sort(Long::compareTo);
        double mean = sorted.stream().mapToLong(Long::longValue).average().orElse(0);
        return String.format("n=%d mean=%.1fms p50=%dms p95=%dms min=%dms max=%dms",
                sorted.size(), mean, percentile(sorted, 50), percentile(sorted, 95),
                sorted.get(0), sorted.get(sorted.size() - 1));
    }

    private long percentile(List<Long> sorted, int p) {
        int rank = Math.max(1, (int) Math.ceil(p / 100.0 * sorted.size()));
        return sorted.get(rank - 1);
    }

    private String redisKey(String fingerprint) {
        return "geomine3d:analysis:" + fingerprint;
    }

    private JsonNode section(String admin, String projectId, long versionId) throws Exception {
        return analyze("/section", admin, projectId, Map.of(
                "modelVersionId", versionId,
                "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY),
                "corridorHalfWidthM", CORRIDOR_WIDTH));
    }

    private JsonNode corridor(String admin, String projectId, long versionId) throws Exception {
        return analyze("/section-boreholes", admin, projectId, Map.of(
                "modelVersionId", versionId,
                "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY),
                "corridorHalfWidthM", CORRIDOR_WIDTH));
    }

    private JsonNode virtual(String admin, String projectId, long versionId) throws Exception {
        return analyze("/virtual-borehole", admin, projectId, Map.of(
                "modelVersionId", versionId,
                "point", Map.of("x", 37428072.485, "y", 4300144.085)));
    }

    private JsonNode analyze(String path, String token, String projectId, Object body)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/v1/projects/{p}/analysis" + path, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).path("data");
    }

    private MvcResult importRealPackage(String admin, String projectId, Path root) throws Exception {
        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports", projectId);
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path file : walk.filter(Files::isRegularFile).sorted().toList()) {
                String relative = root.relativize(file).toString().replace('\\', '/');
                builder.file(new MockMultipartFile("files", relative,
                        relative.endsWith(".json") ? MediaType.APPLICATION_JSON_VALUE
                                : MediaType.APPLICATION_OCTET_STREAM_VALUE,
                        Files.readAllBytes(file)));
            }
        }
        try (var in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            builder.file(new MockMultipartFile("boreholeSnapshot", "boreholes.json",
                    MediaType.APPLICATION_JSON_VALUE, in.readAllBytes()));
        }
        return mockMvc.perform(builder.header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andReturn();
    }
}
