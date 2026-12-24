package com.geomine3d.e2e;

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
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W7-01 主链端到端：ADMIN 登录 → 导入 12-04 正式包 → 发布 →
 * 剖面（8 对象 / 26 环）→ 走廊（12 孔 / 268 段）→ 虚拟孔（煤3-1 104.80/108.04/3.23）→
 * 书签保存/读取往返。
 *
 * <p>使用 Testcontainers MySQL + 内存对象存储，与其它 HTTP 契约测试同源；
 * 真实 12-04 包不存在时通过 Assumptions 跳过，保持可移植。成功后在 stdout 打印
 * 可核验摘要，并写 {@code target/w7-e2e-main-chain-report.json}。</p>
 */
class MainChainE2EIT extends AbstractApiTest {

    private static final String DEFAULT_PACKAGE = "src/test/resources/packages/"
            + "hybrid_five_unit_gpr_engineering_20261204/hybrid";
    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";
    private static final double AX = 37421672.485, AY = 4300144.085;
    private static final double BX = 37434472.485, BY = 4300144.085;
    private static final double MIDX = 37428072.485, MIDY = 4300144.085;

    @Test
    void adminImportPublishAnalyseAndBookmarkRoundTrip() throws Exception {
        Path root = Path.of(System.getProperty("geomine3d.package", DEFAULT_PACKAGE));
        Assumptions.assumeTrue(Files.isRegularFile(root.resolve("catalog.json")),
                "缺少 12-04 正式包 catalog.json，已跳过：" + root);
        Assumptions.assumeTrue(Files.isRegularFile(root.resolve("shells/U04F2_shell.glb")),
                "缺少 12-04 正式包壳文件，已跳过：" + root);

        Map<String, Object> report = new LinkedHashMap<>();
        report.put("kind", "W7-01 main chain E2E");
        report.put("startedAt", Instant.now().toString());
        report.put("packageRoot", root.toString());
        List<String> checks = new ArrayList<>();
        report.put("checks", checks);

        // 1. ADMIN 登录
        JsonNode login = loginBody("admin", "FixtureOnly-Account-4242");
        String token = login.path("data").path("accessToken").asText();
        JsonNode user = login.path("data").path("user");
        assertThat(user.path("role").asText()).isEqualTo("ADMIN");
        check(checks, "login ADMIN", "userId=" + user.path("id").asText()
                + " role=" + user.path("role").asText());
        JsonNode me = json(mockMvc.perform(get("/api/v1/auth/me")
                .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn());
        assertThat(me.path("data").path("username").asText()).isEqualTo("admin");

        // 2. 建项目
        JsonNode project = createProject(token, "w7-e2e-main-chain", "Gauss-Kruger");
        String projectId = project.path("id").asText();
        report.put("projectId", projectId);
        check(checks, "create project", "id=" + projectId
                + " revision=" + project.path("revision").asInt());

        // 3. 导入 12-04 正式包（35 文件 + 冻结钻孔快照）
        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports", projectId);
        List<MockMultipartFile> parts = packageParts(root);
        assertThat(parts).as("12-04 package file count").hasSize(35);
        parts.forEach(builder::file);
        builder.file(new MockMultipartFile("boreholeSnapshot", "boreholes.json",
                MediaType.APPLICATION_JSON_VALUE, snapshot()));
        MvcResult importResult = mockMvc.perform(builder
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isCreated()).andReturn();
        JsonNode imported = json(importResult).path("data");
        assertThat(imported.path("status").asText()).isEqualTo("SUCCESS");
        JsonNode version = imported.path("version");
        String versionId = version.path("id").asText();
        assertThat(version.path("state").asText()).isEqualTo("READY");
        assertThat(version.path("displayZScale").asDouble()).isEqualTo(20.0);
        JsonNode assets = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                token, projectId, versionId).path("data");
        assertThat(assets.size()).isEqualTo(8);
        JsonNode boreholes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                token, projectId, versionId).path("data");
        assertThat(boreholes.size()).isEqualTo(12);
        int snapshotSegments = 0;
        for (JsonNode hole : boreholes) snapshotSegments += hole.path("segments").size();
        assertThat(snapshotSegments).isEqualTo(268);
        report.put("versionId", versionId);
        report.put("catalogSha256", version.path("catalogSha256").asText());
        report.put("packageManifestSha256", version.path("packageManifestSha256").asText());
        report.put("boreholeSnapshotSha256", version.path("boreholeSnapshotSha256").asText());
        report.put("assetCount", assets.size());
        report.put("snapshotHoles", boreholes.size());
        report.put("snapshotSegments", snapshotSegments);
        check(checks, "import 12-04 package", "version=" + versionId
                + " assets=" + assets.size() + " holes=" + boreholes.size()
                + " segments=" + snapshotSegments);

        // 4. 发布
        long revision = getJson("/api/v1/projects/{p}", token, projectId)
                .path("data").path("revision").asLong();
        JsonNode publication = json(mockMvc.perform(post(
                        "/api/v1/projects/{p}/versions/{v}/publish", projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", revision))))
                .andExpect(status().isOk()).andReturn()).path("data");
        assertThat(publication.path("action").asText()).isEqualTo("PUBLISH");
        assertThat(publication.path("toVersionId").asText()).isEqualTo(versionId);
        report.put("publication", Map.of(
                "action", publication.path("action").asText(),
                "fromVersionId", publication.path("fromVersionId").asText(),
                "toVersionId", publication.path("toVersionId").asText(),
                "projectRevision", publication.path("projectRevision").asLong()));
        check(checks, "publish version", "action=" + publication.path("action").asText()
                + " to=" + versionId);

        // 5. 剖面 B—B′
        JsonNode section = analysis("/section", projectId, token, Map.of(
                "modelVersionId", versionId, "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY), "corridorHalfWidthM", 300.0)).path("data");
        assertThat(section.path("objectCount").asInt()).isEqualTo(8);
        assertThat(section.path("algorithmVersion").asText()).isEqualTo("planar-section-v2");
        assertThat(section.path("ringCount").asInt()).isEqualTo(26);
        assertThat(ringCounts(section.path("objects"))).containsExactlyInAnyOrderEntriesOf(
                Map.of("L01", 1, "L02", 2, "U04F1", 8, "U04F2", 5,
                        "U04F3", 6, "C22", 2, "L06", 1, "L07", 1));
        assertThat(section.path("lengthM").asDouble()).isEqualTo(12800.0);
        assertThat(section.path("zRangeM").get(0).asDouble()).isEqualTo(1041.0);
        assertThat(section.path("zRangeM").get(1).asDouble()).isEqualTo(1293.34);
        assertThat(section.path("skipped").size()).isZero();
        report.put("section", Map.of(
                "objectCount", section.path("objectCount").asInt(),
                "ringCount", section.path("ringCount").asInt(),
                "lengthM", section.path("lengthM").asDouble(),
                "zRangeM", List.of(section.path("zRangeM").get(0).asDouble(),
                        section.path("zRangeM").get(1).asDouble()),
                "netAreaM2", section.path("netAreaM2").asDouble(),
                "ringCountPerObject", ringCounts(section.path("objects"))));
        check(checks, "section B-B'", "objects=" + section.path("objectCount").asInt()
                + " rings=" + section.path("ringCount").asInt()
                + " lengthM=" + section.path("lengthM").asDouble()
                + " zRange=" + section.path("zRangeM").get(0).asDouble() + ".."
                + section.path("zRangeM").get(1).asDouble());

        // 6. 走廊 ±300 m
        JsonNode corridor = analysis("/section-boreholes", projectId, token, Map.of(
                "modelVersionId", versionId, "a", Map.of("x", AX, "y", AY),
                "b", Map.of("x", BX, "y", BY), "corridorHalfWidthM", 300.0)).path("data");
        assertThat(corridor.path("holeCount").asInt()).isEqualTo(12);
        assertThat(corridor.path("segmentCount").asInt()).isEqualTo(268);
        double minAbsOffset = Double.MAX_VALUE, maxAbsOffset = -1;
        for (JsonNode hole : corridor.path("holes")) {
            double abs = Math.abs(hole.path("offsetM").asDouble());
            minAbsOffset = Math.min(minAbsOffset, abs);
            maxAbsOffset = Math.max(maxAbsOffset, abs);
        }
        assertThat(minAbsOffset).isCloseTo(113.96, org.assertj.core.data.Offset.offset(0.01));
        assertThat(maxAbsOffset).isCloseTo(293.57, org.assertj.core.data.Offset.offset(0.01));
        report.put("corridor", Map.of(
                "holeCount", corridor.path("holeCount").asInt(),
                "segmentCount", corridor.path("segmentCount").asInt(),
                "minAbsOffsetM", minAbsOffset, "maxAbsOffsetM", maxAbsOffset));
        check(checks, "corridor +/-300m", "holes=" + corridor.path("holeCount").asInt()
                + " segments=" + corridor.path("segmentCount").asInt()
                + " absOffset=" + fmt(minAbsOffset) + ".." + fmt(maxAbsOffset) + " m");

        // 7. 虚拟孔（中点）
        JsonNode virtual = analysis("/virtual-borehole", projectId, token, Map.of(
                "modelVersionId", versionId, "point", Map.of("x", MIDX, "y", MIDY))).path("data");
        assertThat(virtual.path("usedNeighbors").asInt()).isEqualTo(8);
        assertThat(virtual.path("neighbors").get(0).path("code").asText()).isEqualTo("J707");
        assertThat(virtual.path("nearestDistanceM").asDouble())
                .isCloseTo(186.95, org.assertj.core.data.Offset.offset(1e-6));
        JsonNode coal = layer(virtual, "煤3-1");
        assertThat(coal).as("煤3-1 layer").isNotNull();
        assertThat(coal.path("topDepthM").asDouble())
                .isCloseTo(104.80, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(coal.path("bottomDepthM").asDouble())
                .isCloseTo(108.04, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(coal.path("thicknessM").asDouble())
                .isCloseTo(3.23, org.assertj.core.data.Offset.offset(1e-6));
        report.put("virtualBorehole", Map.of(
                "usedNeighbors", virtual.path("usedNeighbors").asInt(),
                "nearestCode", virtual.path("neighbors").get(0).path("code").asText(),
                "nearestDistanceM", virtual.path("nearestDistanceM").asDouble(),
                "coalTopDepthM", coal.path("topDepthM").asDouble(),
                "coalBottomDepthM", coal.path("bottomDepthM").asDouble(),
                "coalThicknessM", coal.path("thicknessM").asDouble()));
        check(checks, "virtual borehole midpoint", "nearest="
                + virtual.path("neighbors").get(0).path("code").asText() + " "
                + fmt(virtual.path("nearestDistanceM").asDouble()) + " m"
                + " 煤3-1=" + fmt(coal.path("topDepthM").asDouble()) + "/"
                + fmt(coal.path("bottomDepthM").asDouble()) + "/"
                + fmt(coal.path("thicknessM").asDouble()) + " m");

        // 8. 书签保存 → 读取往返
        Map<String, Object> bookmarkBody = new LinkedHashMap<>();
        bookmarkBody.put("modelVersionId", versionId);
        bookmarkBody.put("name", "W7 E2E B—B′");
        bookmarkBody.put("a", Map.of("x", AX, "y", AY));
        bookmarkBody.put("b", Map.of("x", BX, "y", BY));
        bookmarkBody.put("corridorHalfWidthM", 300.0);
        bookmarkBody.put("retainedSide", "LEFT");
        bookmarkBody.put("displayZScale", 20.0);
        bookmarkBody.put("camera", Map.of(
                "positionM", Map.of("x", MIDX, "y", MIDY, "z", 1500.0),
                "targetM", Map.of("x", MIDX, "y", MIDY + 200.0, "z", 1100.0),
                "up", Map.of("x", 0.0, "y", 0.0, "z", 1.0),
                "zoom", 1.5));
        bookmarkBody.put("layerStates", List.of(
                Map.of("objectCode", "L01", "visible", false, "opacity", 0.4),
                Map.of("objectCode", "L02", "visible", true, "opacity", 0.65)));
        MvcResult created = mockMvc.perform(post(
                        "/api/v1/projects/{p}/section-bookmarks", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(bookmarkBody)))
                .andExpect(status().isCreated()).andReturn();
        JsonNode bookmark = json(created).path("data");
        String bookmarkId = bookmark.path("id").asText();
        JsonNode read = getJson("/api/v1/projects/{p}/section-bookmarks/{b}",
                token, projectId, bookmarkId).path("data");
        assertThat(read.path("modelVersionId").asText()).isEqualTo(versionId);
        assertThat(read.path("a").path("x").asDouble()).isEqualTo(AX);
        assertThat(read.path("a").path("y").asDouble()).isEqualTo(AY);
        assertThat(read.path("b").path("x").asDouble()).isEqualTo(BX);
        assertThat(read.path("b").path("y").asDouble()).isEqualTo(BY);
        assertThat(read.path("retainedSide").asText()).isEqualTo("LEFT");
        assertThat(read.path("corridorHalfWidthM").asDouble()).isEqualTo(300.0);
        assertThat(read.path("displayZScale").asDouble()).isEqualTo(20.0);
        assertThat(read.path("camera").path("zoom").asDouble()).isEqualTo(1.5);
        assertThat(read.path("layerStates").size()).isEqualTo(2);
        JsonNode l01 = read.path("layerStates").get(0);
        assertThat(l01.path("objectCode").asText()).isEqualTo("L01");
        assertThat(l01.path("visible").asBoolean()).isFalse();
        assertThat(l01.path("opacity").asDouble()).isEqualTo(0.4);
        assertThat(read.path("ownerId").asText()).isEqualTo(user.path("id").asText());
        JsonNode list = getJson("/api/v1/projects/{p}/section-bookmarks?page=1&pageSize=50",
                token, projectId);
        assertThat(list.path("meta").path("total").asInt()).isGreaterThanOrEqualTo(1);
        assertThat(list.path("data").findValuesAsText("id")).contains(bookmarkId);
        report.put("bookmark", Map.of(
                "id", bookmarkId,
                "modelVersionId", read.path("modelVersionId").asText(),
                "retainedSide", read.path("retainedSide").asText(),
                "displayZScale", read.path("displayZScale").asDouble(),
                "cameraZoom", read.path("camera").path("zoom").asDouble(),
                "ownerId", read.path("ownerId").asText(),
                "listTotal", list.path("meta").path("total").asInt()));
        check(checks, "bookmark save/read", "id=" + bookmarkId
                + " version=" + read.path("modelVersionId").asText()
                + " retainedSide=" + read.path("retainedSide").asText()
                + " listTotal=" + list.path("meta").path("total").asInt());

        report.put("finishedAt", Instant.now().toString());
        Path reportPath = Path.of("target", "w7-e2e-main-chain-report.json");
        Files.createDirectories(reportPath.getParent());
        objectMapper.writerWithDefaultPrettyPrinter().writeValue(reportPath.toFile(), report);

        System.out.println();
        System.out.println("================ W7 E2E MAIN CHAIN ================");
        for (String line : checks) System.out.println("  " + line);
        System.out.println("  report: " + reportPath.toAbsolutePath());
        System.out.println("===================================================");
    }

    private JsonNode loginBody(String username, String password) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", username, "password", password))))
                .andExpect(status().isOk()).andReturn();
        return json(result);
    }

    private JsonNode analysis(String path, String projectId, String token, Object body)
            throws Exception {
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
                        relative.endsWith(".json") ? MediaType.APPLICATION_JSON_VALUE
                                : MediaType.APPLICATION_OCTET_STREAM_VALUE,
                        Files.readAllBytes(file)));
            }
        }
        return parts;
    }

    private byte[] snapshot() throws Exception {
        try (var in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            return in.readAllBytes();
        }
    }

    private static JsonNode layer(JsonNode result, String layerName) {
        for (JsonNode layer : result.path("layers")) {
            if (layerName.equals(layer.path("layerName").asText())) return layer;
        }
        return null;
    }

    private static Map<String, Integer> ringCounts(JsonNode objects) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (JsonNode object : objects) {
            counts.put(object.path("objectCode").asText(), object.path("rings").size());
        }
        return counts;
    }

    private static void check(List<String> checks, String step, String detail) {
        checks.add("PASS  " + step + "  |  " + detail);
    }

    private static String fmt(double value) {
        return String.format(java.util.Locale.ROOT, "%.2f", value);
    }
}
