package com.geomine3d.analysis;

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

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W4 HTTP Golden：真实 12-04 交付包经导入、发布后，再通过 HTTP MockMvc 调用三个分析路由。
 * 依赖外部正式包时跳过；用 -Dgeomine3d.package 指向包目录可在本机复跑。
 */
class AnalysisGoldenApiIT extends AbstractApiTest {
    private static final String DEFAULT_PACKAGE = "src/test/resources/packages/"
            + "hybrid_five_unit_gpr_engineering_20261204/hybrid";
    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";
    private static final double AX = 37421672.485, AY = 4300144.085;
    private static final double BX = 37434472.485, BY = 4300144.085;

    @Test
    void officialPackageAnalysisMatchesGolden() throws Exception {
        Path root = Path.of(System.getProperty("geomine3d.package", DEFAULT_PACKAGE));
        Assumptions.assumeTrue(Files.isRegularFile(root.resolve("catalog.json")),
                "缺少 12-04 正式包 catalog.json，已跳过：" + root);
        Assumptions.assumeTrue(Files.isRegularFile(root.resolve("shells/U04F2_shell.glb")),
                "缺少 12-04 正式包壳文件，已跳过：" + root);

        String admin = adminToken();
        String projectId = createProject(admin, "w4-golden", "Gauss-Kruger").path("id").asText();
        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports", projectId);
        List<MockMultipartFile> parts = packageParts(root);
        assertThat(parts).hasSize(35);
        parts.forEach(builder::file);
        builder.file(new MockMultipartFile("boreholeSnapshot", "boreholes.json",
                MediaType.APPLICATION_JSON_VALUE, snapshot()));
        JsonNode imported = json(mockMvc.perform(builder.header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isCreated()).andReturn()).path("data");
        String versionId = imported.path("version").path("id").asText();
        long revision = getJson("/api/v1/projects/{p}", admin, projectId).path("data").path("revision").asLong();
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());

        JsonNode goldenSection = golden("golden/section-bb-prime-planar-v2.json");
        JsonNode section = analysis("/section", projectId, admin, Map.of(
                "modelVersionId", versionId, "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY), "corridorHalfWidthM", 300.0));
        JsonNode sectionData = section.path("data");
        assertThat(sectionData.path("objectCount").asInt()).isEqualTo(8);
        assertThat(sectionData.path("algorithmVersion").asText()).isEqualTo("planar-section-v2");
        assertThat(sectionData.path("ringCount").asInt()).isEqualTo(26);
        Map<String, JsonNode> expectedObjects = byCode(goldenSection.path("objects"));
        Map<String, JsonNode> actualObjects = byCode(sectionData.path("objects"));
        assertThat(actualObjects.keySet()).containsExactlyInAnyOrderElementsOf(expectedObjects.keySet());
        int roundedDifferingPoints = 0;
        for (String code : expectedObjects.keySet()) {
            double expectedArea = expectedObjects.get(code).path("netAreaM2").asDouble();
            double actualArea = actualObjects.get(code).path("netAreaM2").asDouble();
            double relative = Math.abs(actualArea - expectedArea) / Math.abs(expectedArea);
            assertThat(relative).as("section object %s relative area diff", code)
                    .isLessThanOrEqualTo(1e-6);
            JsonNode expectedRings = canonicalRings(expectedObjects.get(code).path("rings"));
            JsonNode actualRings = canonicalRings(actualObjects.get(code).path("rings"));
            assertThat(actualRings.size())
                    .as("section object %s rings", code)
                    .isEqualTo(expectedObjects.get(code).path("ringCount").asInt())
                    .isEqualTo(expectedRings.size());
            // Q04 双精度契约：vertices 必须与 Golden 全精度点逐点一致；
            // verticesRounded 才允许是两位小数，且必须是同一批点的 round(.,2)。
            double fullArea = 0;
            for (int ringIndex = 0; ringIndex < expectedRings.size(); ringIndex++) {
                String role = actualRings.get(ringIndex).path("role").asText();
                assertThat(role).isEqualTo(expectedRings.get(ringIndex).path("role").asText());
                JsonNode expectedVertices = expectedRings.get(ringIndex).path("vertices");
                JsonNode fullVertices = actualRings.get(ringIndex).path("vertices");
                JsonNode roundedVertices = actualRings.get(ringIndex).path("verticesRounded");
                assertThat(fullVertices.size())
                        .as("%s ring %d full vertex count", code, ringIndex)
                        .isEqualTo(expectedVertices.size());
                assertThat(roundedVertices.size())
                        .as("%s ring %d rounded vertex count", code, ringIndex)
                        .isEqualTo(expectedVertices.size());
                double twiceArea = 0;
                for (int pointIndex = 0; pointIndex < expectedVertices.size(); pointIndex++) {
                    double expectedS = expectedVertices.get(pointIndex).get(0).asDouble();
                    double expectedZ = expectedVertices.get(pointIndex).get(1).asDouble();
                    double actualS = fullVertices.get(pointIndex).get(0).asDouble();
                    double actualZ = fullVertices.get(pointIndex).get(1).asDouble();
                    JsonNode next = fullVertices.get((pointIndex + 1) % fullVertices.size());
                    twiceArea += actualS * next.get(1).asDouble() - actualZ * next.get(0).asDouble();
                    assertThat(relativeDiff(actualS, expectedS))
                            .as("%s ring %d point %d s full precision", code, ringIndex, pointIndex)
                            .isLessThanOrEqualTo(1e-9);
                    assertThat(relativeDiff(actualZ, expectedZ))
                            .as("%s ring %d point %d z full precision", code, ringIndex, pointIndex)
                            .isLessThanOrEqualTo(1e-9);
                    // 两位小数副本必须由全精度点 ties-to-even 舍入得到，且与 Golden 的
                    // verticesRounded 同值（同一批点、同一舍入口径）。
                    assertThat(roundedVertices.get(pointIndex).get(0).asDouble())
                            .isEqualTo(Math.rint(actualS * 100.0) / 100.0)
                            .isEqualTo(expectedRings.get(ringIndex).path("verticesRounded")
                                    .get(pointIndex).get(0).asDouble());
                    assertThat(roundedVertices.get(pointIndex).get(1).asDouble())
                            .isEqualTo(Math.rint(actualZ * 100.0) / 100.0)
                            .isEqualTo(expectedRings.get(ringIndex).path("verticesRounded")
                                    .get(pointIndex).get(1).asDouble());
                    if (roundedVertices.get(pointIndex).get(0).asDouble() != actualS
                            || roundedVertices.get(pointIndex).get(1).asDouble() != actualZ) {
                        roundedDifferingPoints++;
                    }
                }
                fullArea += ("HOLE".equals(role) ? -1 : 1) * Math.abs(twiceArea) / 2;
            }
            // 源壳扫描线积分独立于 JTS 组环和报表舍入，防止自交抵消或共享边重复计入。
            assertThat(fullArea).as("%s source area", code).isCloseTo(
                    expectedObjects.get(code).path("sourceAreaM2").asDouble(),
                    org.assertj.core.data.Offset.offset(1e-5));
        }
        // 若 vertices 又被舍入成 0.01 m，几乎所有点都会与 verticesRounded 相同；
        // 这里要求存在大量“全精度与两位小数不同”的实际证据。
        assertThat(roundedDifferingPoints)
                .as("full-precision vertices distinct from rounded vertices")
                .isGreaterThan(1000);

        JsonNode goldenCorridor = golden("golden/boreholes-corridor.json");
        JsonNode corridor = analysis("/section-boreholes", projectId, admin, Map.of(
                "modelVersionId", versionId, "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY), "corridorHalfWidthM", 300.0));
        JsonNode corridorData = corridor.path("data");
        assertThat(corridorData.path("holeCount").asInt()).isEqualTo(12);
        assertThat(corridorData.path("segmentCount").asInt()).isEqualTo(268);
        // 论文口径：偏距绝对值落在 113.96~293.57 m；offsetM 本身按左法向带符号。
        assertThat(Math.abs(corridorData.path("holes").get(0).path("offsetM").asDouble()))
                .isBetween(113.96, 293.57);
        assertThat(Math.abs(corridorData.path("holes").get(corridorData.path("holes").size() - 1)
                .path("offsetM").asDouble())).isBetween(113.96, 293.57);
        Map<String, JsonNode> expectedHoles = byCode(goldenCorridor.path("holes"));
        for (JsonNode actual : corridorData.path("holes")) {
            JsonNode expected = expectedHoles.get(actual.path("code").asText());
            assertThat(expected).as("golden corridor hole").isNotNull();
            assertThat(actual.path("offsetM").asDouble()).isCloseTo(expected.path("offsetM").asDouble(),
                    org.assertj.core.data.Offset.offset(1e-6));
            assertThat(actual.path("sM").asDouble()).isCloseTo(expected.path("sM").asDouble(),
                    org.assertj.core.data.Offset.offset(1e-6));
        }

        JsonNode goldenVirtual = golden("golden/virtual-borehole-midpoint.json");
        JsonNode virtual = analysis("/virtual-borehole", projectId, admin, Map.of(
                "modelVersionId", versionId, "point", Map.of("x", 37428072.485, "y", 4300144.085)));
        JsonNode virtualData = virtual.path("data");
        assertThat(virtualData.path("usedNeighbors").asInt())
                .isEqualTo(goldenVirtual.path("usedNeighbors").asInt()).isEqualTo(8);
        assertThat(virtualData.path("nearestDistanceM").asDouble()).isCloseTo(
                goldenVirtual.path("nearestDistanceM").asDouble(), org.assertj.core.data.Offset.offset(1e-6));
        // 最近邻必须是 J707（golden neighbors[0]），距离 186.95 m。
        assertThat(virtualData.path("neighbors").get(0).path("code").asText())
                .isEqualTo(goldenVirtual.path("neighbors").get(0).path("code").asText())
                .isEqualTo("J707");
        JsonNode goldenCoal = goldenLayer(goldenVirtual, "煤3-1");
        JsonNode coal = goldenLayer(virtualData, "煤3-1");
        assertThat(coal).as("煤3-1 layer").isNotNull();
        assertThat(coal.path("topDepthM").asDouble()).isCloseTo(
                goldenCoal.path("topDepthM").asDouble(), org.assertj.core.data.Offset.offset(1e-6))
                .isCloseTo(104.80, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(coal.path("bottomDepthM").asDouble()).isCloseTo(
                goldenCoal.path("bottomDepthM").asDouble(), org.assertj.core.data.Offset.offset(1e-6))
                .isCloseTo(108.04, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(coal.path("thicknessM").asDouble()).isCloseTo(
                goldenCoal.path("thicknessM").asDouble(), org.assertj.core.data.Offset.offset(1e-6))
                .isCloseTo(3.23, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(coal.path("sampleCount").asInt()).isEqualTo(goldenCoal.path("sampleCount").asInt());
    }

    /** 相对差；附近零时退化为绝对差，避免 s≈0 端点被除零放大。 */
    private static double relativeDiff(double actual, double expected) {
        double denominator = Math.max(Math.abs(expected), 1e-12);
        return Math.abs(actual - expected) / denominator;
    }

    private JsonNode goldenLayer(JsonNode result, String layerName) {
        for (JsonNode layer : result.path("layers")) {
            if (layerName.equals(layer.path("layerName").asText())) return layer;
        }
        return null;
    }

    private JsonNode analysis(String path, String projectId, String token, Object body) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/v1/projects/{p}/analysis" + path, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isOk()).andReturn();
        return json(result);
    }

    private List<MockMultipartFile> packageParts(Path root) throws Exception {
        List<MockMultipartFile> parts = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path file : walk.filter(Files::isRegularFile).sorted().toList()) {
                String relative = root.relativize(file).toString().replace('\\', '/');
                parts.add(new MockMultipartFile("files", relative,
                        relative.endsWith(".json") ? MediaType.APPLICATION_JSON_VALUE : MediaType.APPLICATION_OCTET_STREAM_VALUE,
                        Files.readAllBytes(file)));
            }
        }
        return parts;
    }

    private byte[] snapshot() throws Exception {
        try (var in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) { return in.readAllBytes(); }
    }
    // 多边形的起点和面枚举顺序不属于几何语义。只循环平移，不反转、不增删点。
    // 全精度和两位小数坐标同步移动，后续仍逐点校验两条序列。
    private JsonNode canonicalRings(JsonNode rings) {
        List<JsonNode> ordered = new ArrayList<>();
        for (JsonNode item : rings) {
            com.fasterxml.jackson.databind.node.ObjectNode ring = item.deepCopy();
            JsonNode points = item.path("vertices");
            int n = points.size() - 1;
            assertThat(points.get(n)).isEqualTo(points.get(0));
            int start = 0;
            for (int j = 1; j < n; j++) {
                int cmp = Double.compare(points.get(j).get(0).asDouble(), points.get(start).get(0).asDouble());
                if (cmp < 0 || (cmp == 0 && points.get(j).get(1).asDouble() < points.get(start).get(1).asDouble())) start = j;
            }
            for (String field : List.of("vertices", "verticesRounded")) {
                JsonNode source = item.path(field);
                assertThat(source.size()).isEqualTo(n + 1);
                assertThat(source.get(n)).isEqualTo(source.get(0));
                var target = ring.putArray(field);
                for (int j = 0; j <= n; j++) target.add(source.get((start + j) % n));
            }
            ordered.add(ring);
        }
        ordered.sort(java.util.Comparator.comparingDouble((JsonNode r) -> r.at("/vertices/0/0").asDouble())
                .thenComparingDouble(r -> r.at("/vertices/0/1").asDouble()).thenComparingInt(r -> r.path("vertices").size()));
        return objectMapper.createArrayNode().addAll(ordered);
    }

    private JsonNode golden(String path) throws Exception {
        try (var in = new ClassPathResource(path).getInputStream()) { return objectMapper.readTree(in); }
    }
    private Map<String, JsonNode> byCode(JsonNode rows) {
        Map<String, JsonNode> result = new HashMap<>();
        rows.forEach(row -> result.put(row.path("objectCode").asText(row.path("code").asText()), row));
        return result;
    }
}
