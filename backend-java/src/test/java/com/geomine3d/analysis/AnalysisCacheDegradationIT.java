package com.geomine3d.analysis;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W4-04 Redis 停机降级：热层与冷层都不可用时，分析接口必须直算且正常返回。
 *
 * <p>通过把 Redis 指向一个不可达端口（127.0.0.1:1）模拟停机，并关闭 DB 冷层。
 * 使用对象存储探针验证两次请求都真正重新读取了 GLB，而不是命中任何缓存。</p>
 */
@TestPropertySource(properties = {
        "app.analysis-cache.enabled=true",
        "app.analysis-cache.db-enabled=false",
        "spring.data.redis.host=127.0.0.1",
        "spring.data.redis.port=1",
        "spring.data.redis.connect-timeout=200ms",
        "spring.data.redis.timeout=200ms"
})
class AnalysisCacheDegradationIT extends AbstractApiTest {

    private static final double AX = PackageFixtures.ORIGIN_X + 0.1;
    private static final double AY = PackageFixtures.ORIGIN_Y + 0.25;
    private static final double BX = PackageFixtures.ORIGIN_X + 0.9;
    private static final double BY = PackageFixtures.ORIGIN_Y + 0.25;

    @SpyBean
    private ObjectStore objectStore;

    @Test
    void analysisStillComputesDirectlyWhenRedisIsDown() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "cache-down", "Gauss-Kruger").path("id").asText();
        MvcResult imported = importPackage(admin, projectId, PackageFixtures.twoLayers("down"), null);
        long versionId = json(imported).path("data").path("version").path("id").asLong();

        JsonNode first = section(admin, projectId, versionId);
        // 第一次必须直算：对象存储读取了每个壳文件。
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());

        Mockito.clearInvocations(objectStore);
        JsonNode second = section(admin, projectId, versionId);
        // 故障抑制窗口内不再尝试 Redis；冷层关闭，因此仍然直算且结果一致。
        verify(objectStore, Mockito.atLeastOnce()).get(anyString());
        assertThat(second).isEqualTo(first);
        // 冷层关闭时不应留下 section_results 行。
        assertThat(count("SELECT COUNT(*) FROM section_results WHERE model_version_id = ?",
                versionId)).isZero();
    }

    private JsonNode section(String admin, String projectId, long versionId) throws Exception {
        MvcResult result = mockMvc.perform(
                        post("/api/v1/projects/{p}/analysis/section", projectId)
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(objectMapper.writeValueAsString(Map.of(
                                        "modelVersionId", versionId,
                                        "a", Map.of("x", AX, "y", AY),
                                        "b", Map.of("x", BX, "y", BY),
                                        "corridorHalfWidthM", 300.0))))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).path("data");
    }
}
