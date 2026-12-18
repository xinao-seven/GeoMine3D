package com.geomine3d.packageimport;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 12-04 正式融合包实机导入验收（W2-01/W2-03/W2-02/W2-04）。
 *
 * <p>直接读取 {@code hybrid_five_unit_gpr_engineering_20261204/hybrid/} 的 35 个文件
 * （含首版不消费的 VTU/z20/合并场景），验证：8 对象全部登记、八对轨道 shared_geometry 提示、
 * 12 孔 268 段、发布成功、审计可查。真实包不在本机时跳过，保持测试可移植。</p>
 */
class RealPackageImportIT extends AbstractApiTest {

    private static final Path HYBRID = Path.of(System.getProperty("geomine3d.package",
            "src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid"));
    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";
    private static final String CATALOG_SHA =
            "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa";

    @Test
    void importsOfficial1204FusionPackage() throws Exception {
        Assumptions.assumeTrue(Files.isDirectory(HYBRID),
                "12-04 正式包不在本机，跳过实机导入");

        String admin = adminToken();
        String projectId = createProject(admin, "1204-formal", "Gauss-Kruger")
                .path("id").asText();

        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports", projectId);
        List<MockMultipartFile> parts = packageParts();
        assertThat(parts).hasSize(35);
        for (MockMultipartFile part : parts) {
            builder.file(part);
        }
        builder.file(new MockMultipartFile("boreholeSnapshot", "boreholes.json",
                MediaType.APPLICATION_JSON_VALUE, snapshot()));

        MvcResult imported = mockMvc.perform(
                        builder.header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isCreated()).andReturn();
        JsonNode data = json(imported).path("data");
        assertThat(data.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(data.path("reused").asBoolean()).isFalse();

        JsonNode version = data.path("version");
        assertThat(version.path("state").asText()).isEqualTo("READY");
        assertThat(version.path("versionNo").asLong()).isEqualTo(1);
        assertThat(version.path("displayZScale").asDouble()).isEqualTo(20.0d);
        assertThat(version.path("catalogSha256").asText()).isEqualTo(CATALOG_SHA);
        assertThat(version.path("originM").path("x").asDouble()).isEqualTo(37428072.48500001d);
        assertThat(version.path("originM").path("y").asDouble()).isEqualTo(4300144.084999999d);
        assertThat(version.path("originM").path("z").asDouble()).isEqualTo(1149.6585127075148d);

        String versionId = version.path("id").asText();
        JsonNode assets = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, projectId, versionId).path("data");
        assertThat(assets).hasSize(8);
        Set<String> codes = new HashSet<>();
        Set<Integer> indices = new HashSet<>();
        for (JsonNode asset : assets) {
            codes.add(asset.path("code").asText());
            indices.add(asset.path("layerIndex").asInt());
            assertThat(asset.path("sharedGeometry").asBoolean()).isTrue();
            assertThat(asset.path("renderSha256").asText())
                    .isEqualTo(asset.path("shellSha256").asText());
            assertThat(asset.has("vtuSha256")).isFalse();
        }
        assertThat(codes).containsExactlyInAnyOrder(
                "L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07");
        assertThat(indices).containsExactlyInAnyOrder(1, 2, 3, 4, 5, 6, 7, 8);

        // 八对轨道 shared_geometry + 一条未消费辅助文件提示
        assertThat(data.path("warnings")).hasSize(9);
        assertThat(data.path("warnings").toString()).contains("未消费");

        JsonNode holes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                admin, projectId, versionId).path("data");
        assertThat(holes).hasSize(12);
        int segments = 0;
        for (JsonNode hole : holes) {
            segments += hole.path("segments").size();
        }
        assertThat(segments).isEqualTo(268);

        long revision = getJson("/api/v1/projects/{p}", admin, projectId)
                .path("data").path("revision").asLong();
        assertThat(revision).isEqualTo(1);
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());
        assertThat(getJson("/api/v1/projects/{p}", admin, projectId)
                .path("data").path("activeVersionId").asText()).isEqualTo(versionId);

        JsonNode audit = getJson("/api/v1/projects/{p}/audit-events", admin, projectId)
                .path("data");
        assertThat(audit).hasSize(2);
        assertThat(audit.get(0).path("action").asText()).isEqualTo("VERSION_PUBLISH");
        assertThat(audit.get(1).path("action").asText()).isEqualTo("PACKAGE_IMPORT");
        assertThat(audit.get(1).path("detail").path("assetCount").asInt()).isEqualTo(8);
        assertThat(audit.get(1).path("detail").path("holeCount").asInt()).isEqualTo(12);
        assertThat(audit.get(1).path("detail").path("segmentCount").asInt()).isEqualTo(268);
    }

    // ------------------------------------------------------------------

    private List<MockMultipartFile> packageParts() throws IOException {
        List<MockMultipartFile> parts = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(HYBRID)) {
            for (Path file : walk.filter(Files::isRegularFile).sorted().toList()) {
                String relative = HYBRID.relativize(file).toString().replace('\\', '/');
                parts.add(new MockMultipartFile("files", relative,
                        relative.endsWith(".json")
                                ? MediaType.APPLICATION_JSON_VALUE
                                : MediaType.APPLICATION_OCTET_STREAM_VALUE,
                        Files.readAllBytes(file)));
            }
        }
        return parts;
    }

    private byte[] snapshot() throws Exception {
        try (InputStream in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            return in.readAllBytes();
        }
    }

    @SuppressWarnings("unused")
    private static String sha256Hex(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }
}
