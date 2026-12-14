package com.geomine3d.preference;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * P5-1 个人视觉参数契约测试。
 *
 * <p>覆盖默认值、往返保存、revision/ETag 原子更新、过期冲突、账号与版本隔离、
 * 跨项目 404、字段校验以及预留分组原样保存。</p>
 */
class VisualPreferenceApiTest extends AbstractApiTest {

    private static final String PREF = "/api/v1/projects/{p}/versions/{v}/visual-preferences/me";

    // ------------------------------------------------------------------
    // 默认值与往返
    // ------------------------------------------------------------------

    @Test
    void absentPreferencesReturnDefaultsWithRevisionZero() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-defaults", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-defaults").path("id").asText();

        MvcResult result = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode data = json(result).path("data");
        assertThat(data.path("revision").asLong()).isZero();
        assertThat(data.path("projectId").asText()).isEqualTo(projectId);
        assertThat(data.path("versionId").asText()).isEqualTo(versionId);
        assertThat(data.has("updatedAt") && !data.path("updatedAt").isNull()).isFalse();
        assertThat(data.path("preferences").path("displayZScale").asDouble()).isEqualTo(1.0d);
        assertThat(data.path("preferences").path("hoverLabel").path("enabled").asBoolean()).isTrue();
        assertThat(data.path("preferences").path("hoverLabel").path("content").asText()).isEqualTo("name");
        assertThat(data.path("preferences").path("background").path("enabled").asBoolean()).isTrue();
        assertThat(data.path("preferences").path("background").path("color").asText()).isEqualTo("#101512");
        assertThat(data.path("preferences").path("grid").path("enabled").asBoolean()).isTrue();
        // 预留分组始终存在，P5-2 可直接扩展
        assertThat(data.path("preferences").path("representation").isObject()).isTrue();
        assertThat(data.path("preferences").path("scalarColoring").isObject()).isTrue();
        assertThat(data.path("preferences").path("opacityMapping").isObject()).isTrue();
        assertThat(data.path("preferences").path("featureAngle").isObject()).isTrue();
        assertThat(result.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"0\"");
        // 仅 GET 不落库
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ?",
                Long.parseLong(versionId))).isZero();
    }

    @Test
    void putThenGetRoundTripAdvancesRevisionAndEtag() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-roundtrip", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-roundtrip").path("id").asText();
        String adminId = currentUserId(admin);

        Map<String, Object> body = payload(28.0, false, "nameType", false, "#223344", false);
        body.put("representation", Map.of("mode", "shell", "lod", 2));
        body.put("opacityMapping", Map.of("layer", Map.of("L01", 0.4)));

        MvcResult put = mockMvc.perform(put(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header(HttpHeaders.IF_MATCH, "\"0\"")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode saved = json(put).path("data");
        assertThat(saved.path("revision").asLong()).isEqualTo(1L);
        assertThat(saved.path("userId").asText()).isEqualTo(adminId);
        assertThat(put.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"1\"");
        assertThat(saved.path("preferences").path("displayZScale").asDouble()).isEqualTo(28.0d);
        assertThat(saved.path("preferences").path("hoverLabel").path("enabled").asBoolean()).isFalse();
        assertThat(saved.path("preferences").path("hoverLabel").path("content").asText()).isEqualTo("nameType");
        assertThat(saved.path("preferences").path("background").path("color").asText()).isEqualTo("#223344");
        assertThat(saved.path("preferences").path("grid").path("enabled").asBoolean()).isFalse();
        assertThat(saved.path("preferences").path("representation").path("mode").asText()).isEqualTo("shell");
        assertThat(saved.path("preferences").path("opacityMapping").path("layer").path("L01").asDouble())
                .isEqualTo(0.4d);

        MvcResult read = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn();
        assertThat(json(read).path("data").path("revision").asLong()).isEqualTo(1L);
        assertThat(json(read).path("data").path("preferences").path("displayZScale").asDouble())
                .isEqualTo(28.0d);
        assertThat(read.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"1\"");
        // 数据库落一条，JSON 为规范化嵌套结构
        Map<String, Object> row = jdbcTemplate.queryForMap(
                "SELECT revision, JSON_UNQUOTE(JSON_EXTRACT(preferences_json, '$.hoverLabel.content')) AS content "
                        + "FROM visual_preferences WHERE model_version_id = ? AND user_id = ?",
                Long.parseLong(versionId), Long.parseLong(adminId));
        assertThat(((Number) row.get("revision")).longValue()).isEqualTo(1L);
        assertThat(String.valueOf(row.get("content"))).isEqualTo("nameType");
    }

    @Test
    void secondUpdateUsesCurrentRevision() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-second", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-second").path("id").asText();

        putPreferences(admin, projectId, versionId, "\"0\"", payload(10.0, true, "name", true, "#101512", true))
                .andExpect(status().isOk());
        MvcResult second = putPreferences(admin, projectId, versionId, "\"1\"",
                payload(30.0, true, "nameTypeElevation", true, "#102030", true))
                .andExpect(status().isOk()).andReturn();
        assertThat(json(second).path("data").path("revision").asLong()).isEqualTo(2L);
        assertThat(json(second).path("data").path("preferences").path("displayZScale").asDouble())
                .isEqualTo(30.0d);
        assertThat(second.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"2\"");
    }

    // ------------------------------------------------------------------
    // 并发冲突
    // ------------------------------------------------------------------

    @Test
    void staleRevisionReturnsConflictAndDoesNotOverwrite() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-conflict", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-conflict").path("id").asText();

        putPreferences(admin, projectId, versionId, "\"0\"", payload(15.0, true, "name", true, "#101512", true))
                .andExpect(status().isOk());

        // 另一个窗口仍拿着 revision 0
        MvcResult conflict = putPreferences(admin, projectId, versionId, "\"0\"",
                payload(99.0, true, "name", true, "#101512", true))
                .andExpect(status().isConflict()).andReturn();
        JsonNode error = json(conflict);
        assertThat(error.path("code").asText()).isEqualTo("REVISION_CONFLICT");
        assertThat(error.path("details").get(0).path("field").asText()).isEqualTo("revision");
        assertThat(error.path("details").get(0).path("actual").asText()).isEqualTo("0");
        assertThat(error.path("details").get(0).path("expected").asText()).isEqualTo("1");

        MvcResult read = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn();
        assertThat(json(read).path("data").path("preferences").path("displayZScale").asDouble())
                .isEqualTo(15.0d);
        assertThat(json(read).path("data").path("revision").asLong()).isEqualTo(1L);
    }

    @Test
    void missingOrMalformedIfMatchIsRejectedWithFieldDetails() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-ifmatch", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-ifmatch").path("id").asText();

        MvcResult missing = mockMvc.perform(put(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                payload(20.0, true, "name", true, "#101512", true))))
                .andExpect(status().isBadRequest()).andReturn();
        assertThat(json(missing).path("details").get(0).path("field").asText()).isEqualTo("If-Match");

        MvcResult malformed = putPreferences(admin, projectId, versionId, "not-a-revision",
                payload(20.0, true, "name", true, "#101512", true))
                .andExpect(status().isBadRequest()).andReturn();
        assertThat(json(malformed).path("details").get(0).path("field").asText()).isEqualTo("If-Match");
    }

    // ------------------------------------------------------------------
    // 账号与版本隔离
    // ------------------------------------------------------------------

    @Test
    void accountsAndVersionsAreIsolated() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-isolation", "Gauss-Kruger").path("id").asText();
        long numericProject = Long.parseLong(projectId);
        String version1 = createVersion(admin, numericProject, "v1").path("id").asText();
        String version2 = createVersion(admin, numericProject, "v2").path("id").asText();

        createUser(admin, "vp-editor", "Editor@12345", "EDITOR");
        String editor = login("vp-editor", "Editor@12345");

        putPreferences(admin, projectId, version1, "\"0\"",
                payload(11.0, true, "name", true, "#111111", true)).andExpect(status().isOk());
        putPreferences(editor, projectId, version1, "\"0\"",
                payload(22.0, false, "nameType", false, "#222222", false)).andExpect(status().isOk());
        putPreferences(admin, projectId, version2, "\"0\"",
                payload(33.0, true, "nameTypeElevation", true, "#333333", true)).andExpect(status().isOk());

        // 同版本不同账号各自读取自己的值
        assertThat(getZ(admin, projectId, version1)).isEqualTo(11.0d);
        assertThat(getZ(editor, projectId, version1)).isEqualTo(22.0d);
        // 同账号不同版本互不覆盖
        assertThat(getZ(admin, projectId, version2)).isEqualTo(33.0d);
        // 独立 revision
        assertThat(getRevision(admin, projectId, version1)).isEqualTo(1L);
        assertThat(getRevision(editor, projectId, version1)).isEqualTo(1L);
    }

    @Test
    void crossProjectOrMissingVersionReturnsNotFound() throws Exception {
        String admin = adminToken();
        String projectA = createProject(admin, "vp-a", "Gauss-Kruger").path("id").asText();
        String projectB = createProject(admin, "vp-b", "Gauss-Kruger").path("id").asText();
        String versionB = createVersion(admin, Long.parseLong(projectB), "v-b").path("id").asText();

        // 项目 A + 项目 B 的版本
        mockMvc.perform(get(PREF, projectA, versionB).header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());
        // 不存在的版本
        mockMvc.perform(get(PREF, projectA, "999999").header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());
        // PUT 同样做归属校验
        MvcResult put = putPreferences(admin, projectA, versionB, "\"0\"",
                payload(20.0, true, "name", true, "#101512", true))
                .andExpect(status().isNotFound()).andReturn();
        assertThat(json(put).path("details").get(0).path("field").asText()).isEqualTo("versionId");
    }

    // ------------------------------------------------------------------
    // 字段校验
    // ------------------------------------------------------------------

    @Test
    void invalidFieldsReturnLocatableDetails() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-invalid", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-invalid").path("id").asText();

        expectInvalid(admin, projectId, versionId,
                payload(0.5, true, "name", true, "#101512", true), "displayZScale", "RANGE_INVALID");
        expectInvalid(admin, projectId, versionId,
                payload(250.0, true, "name", true, "#101512", true), "displayZScale", "RANGE_INVALID");
        expectInvalid(admin, projectId, versionId,
                payload(20.0, true, "bogus", true, "#101512", true), "hoverLabel.content", "ENUM_INVALID");
        expectInvalid(admin, projectId, versionId,
                payload(20.0, true, "name", true, "red", true), "background.color", "FORMAT_INVALID");

        Map<String, Object> badGroup = payload(20.0, true, "name", true, "#101512", true);
        badGroup.put("representation", List.of("not-an-object"));
        expectInvalid(admin, projectId, versionId, badGroup, "representation", "FORMAT_INVALID");

        // 数据库仍为空：所有非法请求都在写入前失败
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ?",
                Long.parseLong(versionId))).isZero();
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    @Test
    void representationAndQuickLoadAreScopedByPrincipalAndVersion() throws Exception {
        String admin = adminToken();
        String project = createProject(admin, "vp-scope", "Gauss-Kruger").path("id").asText();
        String v1 = createVersion(admin, Long.parseLong(project), "v1").path("id").asText();
        String v2 = createVersion(admin, Long.parseLong(project), "v2").path("id").asText();
        createUser(admin, "vp-style-editor", "Editor@12345", "EDITOR");
        String editor = login("vp-style-editor", "Editor@12345");

        record Case(String token, String version, String mode, String kind) {}
        var cases = List.of(new Case(admin, v1, "Outline", "roadway"),
                new Case(editor, v1, "Points", "borehole"), new Case(admin, v2, "Wireframe", "workingFace"));
        for (var c : cases) {
            var body = payload(20, true, "name", true, "#112233", true);
            body.put("representation", Map.of("categories", Map.of("stratum", Map.of("mode", c.mode())),
                    "quickLoad", List.of(c.kind())));
            putPreferences(c.token(), project, c.version(), "\"0\"", body).andExpect(status().isOk());
        }
        for (var c : cases) {
            var result = mockMvc.perform(get(PREF, project, c.version())
                            .header(HttpHeaders.AUTHORIZATION, bearer(c.token())))
                    .andExpect(status().isOk()).andReturn();
            var config = json(result).at("/data/preferences/representation");
            assertThat(config.at("/categories/stratum/mode").asText()).isEqualTo(c.mode());
            assertThat(config.at("/quickLoad/0").asText()).isEqualTo(c.kind());
            assertThat(result.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"1\"");
        }
    }

    @Test
    void savesCategoryAndCombinationTogether() throws Exception {
        String token = adminToken();
        String project = createProject(token, "vp-style", "Gauss-Kruger").path("id").asText();
        String version = createVersion(token, Long.parseLong(project), "v-style").path("id").asText();
        var body = payload(20, true, "name", true, "#112233", true);
        var config = Map.of("categories", Map.of("workingFace", Map.of("mode", "Feature Edges",
                "lineWidth", 2, "featureAngle", 30, "edgeColor", "#ff00AC", "clip", false)),
                "quickLoad", List.of("roadway", "workingFace"));
        body.put("representation", config);
        putPreferences(token, project, version, "\"0\"", body).andExpect(status().isOk());
        var result = mockMvc.perform(get(PREF, project, version).header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn();
        assertThat(json(result).at("/data/preferences/representation")).isEqualTo(objectMapper.valueToTree(config));
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ? AND format_version = 4",
                Long.parseLong(version))).isOne();
    }

    @Test
    void rejectsUnknownKindsForeignObjectsAndMalformedStylesWithoutWrite() throws Exception {
        String token = adminToken();
        String project = createProject(token, "vp-invalid-keys", "Gauss-Kruger").path("id").asText();
        String version = createVersion(token, Long.parseLong(project), "v-keys").path("id").asText();
        var body = payload(20, true, "name", true, "#112233", true);
        for (var bad : List.of(Map.of("categories", Map.of("unknown", Map.of())),
                Map.of("objects", Map.of("stratum:L01", Map.of("visible", true))),
                Map.of("objects", Map.of("borehole:other", Map.of())),
                Map.of("quickLoad", List.of("stratum", "combined")),
                Map.of("quickLoad", List.of("unknown")),
                Map.of("categories", Map.of("roadway", Map.of("featureAngle", 181))),
                Map.of("categories", Map.of("stratum", Map.of("opacity", -1))),
                Map.of("categories", Map.of("stratum", Map.of("mode", "Volume"))))) {
            body.put("representation", bad);
            putPreferences(token, project, version, "\"0\"", body).andExpect(status().isBadRequest());
        }
        assertThat(getRevision(token, project, version)).isZero();
    }

    // ------------------------------------------------------------------
    // P5-3a：标量着色 / 透明度映射 / 标签 / 图例
    // ------------------------------------------------------------------

    @Test
    void savesScalarOpacityLabelsAndLegendRoundTrip() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-p53", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-p53").path("id").asText();

        Map<String, Object> scalarCategory = new LinkedHashMap<>();
        scalarCategory.put("attribute", "elevation");
        scalarCategory.put("ramp", "viridis");
        scalarCategory.put("rangeMode", "locked");
        scalarCategory.put("min", 900);
        scalarCategory.put("max", 1500);
        scalarCategory.put("bins", 6);
        scalarCategory.put("unit", "m");
        Map<String, Object> opacityCategory = new LinkedHashMap<>();
        opacityCategory.put("enabled", true);
        opacityCategory.put("attribute", "burialDepth");
        opacityCategory.put("min", 0);
        opacityCategory.put("max", 800);
        opacityCategory.put("lowOpacity", 0.2);
        opacityCategory.put("highOpacity", 1);
        opacityCategory.put("mode", "inverse");
        Map<String, Object> labels = Map.of("enabled", true, "showStratum", true,
                "showBorehole", false, "maxCount", 30, "distanceM", 6000);
        Map<String, Object> legend = Map.of("enabled", true, "position", "bottom-right", "decimals", 3);

        Map<String, Object> body = payload(20, true, "name", true, "#101512", true);
        body.put("scalarColoring", Map.of("category", scalarCategory, "objects", Map.of()));
        body.put("opacityMapping", Map.of("category", opacityCategory, "objects", Map.of()));
        body.put("labels", labels);
        body.put("scalarLegend", legend);
        putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isOk());

        MvcResult read = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn();
        JsonNode prefs = json(read).path("data").path("preferences");
        assertThat(prefs.at("/scalarColoring/category/ramp").asText()).isEqualTo("viridis");
        assertThat(prefs.at("/scalarColoring/category/rangeMode").asText()).isEqualTo("locked");
        assertThat(prefs.at("/scalarColoring/category/bins").asInt()).isEqualTo(6);
        assertThat(prefs.at("/opacityMapping/category/attribute").asText()).isEqualTo("burialDepth");
        assertThat(prefs.at("/opacityMapping/category/lowOpacity").asDouble()).isEqualTo(0.2d);
        assertThat(prefs.at("/labels/maxCount").asInt()).isEqualTo(30);
        assertThat(prefs.at("/scalarLegend/decimals").asInt()).isEqualTo(3);
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ? AND format_version = 4",
                Long.parseLong(versionId))).isOne();
    }

    @Test
    void rejectsInvalidScalarOpacityLabelAndLegendValuesWithoutWrite() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-p53-bad", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-p53-bad").path("id").asText();

        List<Map<String, Object>> badScalars = List.of(
                Map.of("category", Map.of("attribute", "bogus")),
                Map.of("category", Map.of("ramp", "rainbow")),
                Map.of("category", Map.of("bins", 1)),
                Map.of("category", Map.of("rangeMode", "locked", "min", 100, "max", 10)),
                Map.of("objects", Map.of("borehole:J107", Map.of("attribute", "elevation"))),
                Map.of("unknownGroup", Map.of()));
        List<Map<String, Object>> badOpacity = List.of(
                Map.of("category", Map.of("attribute", "off")),
                Map.of("category", Map.of("lowOpacity", 1.5)),
                Map.of("category", Map.of("mode", "step")),
                Map.of("objects", Map.of("stratum:NOPE", Map.of("enabled", true))));
        List<Map<String, Object>> badLabels = List.of(
                Map.of("maxCount", 500),
                Map.of("distanceM", 10),
                Map.of("showStratum", "yes"));
        List<Map<String, Object>> badLegends = List.of(
                Map.of("position", "center"),
                Map.of("decimals", 9));

        for (var scalar : badScalars) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("scalarColoring", scalar);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        for (var opacity : badOpacity) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("opacityMapping", opacity);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        for (var labels : badLabels) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("labels", labels);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        for (var legend : badLegends) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("scalarLegend", legend);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        assertThat(getRevision(admin, projectId, versionId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ?",
                Long.parseLong(versionId))).isZero();
    }

    @Test
    void scalarSettingsAreIsolatedByAccountAndVersion() throws Exception {
        String admin = adminToken();
        String project = createProject(admin, "vp-p53-scope", "Gauss-Kruger").path("id").asText();
        String v1 = createVersion(admin, Long.parseLong(project), "v1").path("id").asText();
        String v2 = createVersion(admin, Long.parseLong(project), "v2").path("id").asText();
        createUser(admin, "vp-p53-editor", "Editor@12345", "EDITOR");
        String editor = login("vp-p53-editor", "Editor@12345");

        var adminBody = payload(20, true, "name", true, "#101512", true);
        adminBody.put("scalarColoring", Map.of("category", Map.of("attribute", "thickness", "ramp", "turbo")));
        putPreferences(admin, project, v1, "\"0\"", adminBody).andExpect(status().isOk());

        var editorBody = payload(20, true, "name", true, "#101512", true);
        editorBody.put("scalarColoring", Map.of("category", Map.of("attribute", "burialDepth", "ramp", "plasma")));
        putPreferences(editor, project, v1, "\"0\"", editorBody).andExpect(status().isOk());

        var v2Body = payload(20, true, "name", true, "#101512", true);
        v2Body.put("scalarColoring", Map.of("category", Map.of("attribute", "settlementDz", "ramp", "grayscale")));
        putPreferences(admin, project, v2, "\"0\"", v2Body).andExpect(status().isOk());

        assertThat(scalarAttribute(admin, project, v1)).isEqualTo("thickness");
        assertThat(scalarAttribute(editor, project, v1)).isEqualTo("burialDepth");
        assertThat(scalarAttribute(admin, project, v2)).isEqualTo("settlementDz");
        assertThat(getRevision(admin, project, v1)).isEqualTo(1L);
        assertThat(getRevision(editor, project, v1)).isEqualTo(1L);
    }

    private String scalarAttribute(String token, String projectId, String versionId) throws Exception {
        MvcResult result = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn();
        return json(result).at("/data/preferences/scalarColoring/category/attribute").asText();
    }

    // ------------------------------------------------------------------
    // P5-3b：视图/投影/叠加开关与动画速度
    // ------------------------------------------------------------------

    @Test
    void savesViewportAndAnimationGroupsWithoutChangingRevisionSemantics() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-p54", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-p54").path("id").asText();

        Map<String, Object> viewport = Map.of("projection", "orthographic", "scaleBar", true,
                "compass", true, "axes", true);
        Map<String, Object> animation = Map.of("speed", 2.0, "viewTransition", false);
        Map<String, Object> body = payload(20, true, "name", true, "#101512", true);
        body.put("viewport", viewport);
        body.put("animation", animation);

        MvcResult put = putPreferences(admin, projectId, versionId, "\"0\"", body)
                .andExpect(status().isOk()).andReturn();
        assertThat(json(put).path("data").path("revision").asLong()).isEqualTo(1L);
        assertThat(put.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"1\"");

        MvcResult read = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn();
        JsonNode prefs = json(read).path("data").path("preferences");
        assertThat(prefs.at("/viewport/projection").asText()).isEqualTo("orthographic");
        assertThat(prefs.at("/viewport/scaleBar").asBoolean()).isTrue();
        assertThat(prefs.at("/viewport/compass").asBoolean()).isTrue();
        assertThat(prefs.at("/viewport/axes").asBoolean()).isTrue();
        assertThat(prefs.at("/animation/speed").asDouble()).isEqualTo(2.0d);
        assertThat(prefs.at("/animation/viewTransition").asBoolean()).isFalse();
        assertThat(read.getResponse().getHeader(HttpHeaders.ETAG)).isEqualTo("\"1\"");
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ? AND format_version = 4",
                Long.parseLong(versionId))).isOne();

        // 旧 revision 仍然冲突，不覆盖新分组
        MvcResult stale = putPreferences(admin, projectId, versionId, "\"0\"", body)
                .andExpect(status().isConflict()).andReturn();
        assertThat(json(stale).path("code").asText()).isEqualTo("REVISION_CONFLICT");
    }

    @Test
    void rejectsInvalidViewportAndAnimationValuesWithoutWrite() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-p54-bad", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-p54-bad").path("id").asText();

        List<Map<String, Object>> badViewports = List.of(
                Map.of("projection", "isometric"),
                Map.of("projection", 3),
                Map.of("scaleBar", "yes"),
                Map.of("compass", 1),
                Map.of("axes", "true"),
                Map.of("unknown", true));
        List<Map<String, Object>> badAnimations = List.of(
                Map.of("speed", 0.1),
                Map.of("speed", 5),
                Map.of("speed", "fast"),
                Map.of("viewTransition", "yes"),
                Map.of("unknown", 1));

        for (var viewport : badViewports) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("viewport", viewport);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        for (var animation : badAnimations) {
            var body = payload(20, true, "name", true, "#101512", true);
            body.put("animation", animation);
            putPreferences(admin, projectId, versionId, "\"0\"", body).andExpect(status().isBadRequest());
        }
        assertThat(getRevision(admin, projectId, versionId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ?",
                Long.parseLong(versionId))).isZero();
    }

    @Test
    void viewportDefaultsReturnEmptyObjectForLegacyRecords() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "vp-p54-legacy", "Gauss-Kruger").path("id").asText();
        String versionId = createVersion(admin, Long.parseLong(projectId), "v-p54-legacy").path("id").asText();

        MvcResult result = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn();
        JsonNode prefs = json(result).path("data").path("preferences");
        assertThat(prefs.path("viewport").isObject()).isTrue();
        assertThat(prefs.path("animation").isObject()).isTrue();
        assertThat(prefs.path("viewport").size()).isZero();
        assertThat(prefs.path("animation").size()).isZero();
    }

    private Map<String, Object> payload(double zScale, boolean hoverEnabled, String hoverContent,
                                        boolean backgroundEnabled, String color, boolean gridEnabled) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("displayZScale", zScale);
        body.put("hoverLabel", Map.of("enabled", hoverEnabled, "content", hoverContent));
        body.put("background", Map.of("enabled", backgroundEnabled, "color", color));
        body.put("grid", Map.of("enabled", gridEnabled));
        return body;
    }

    private org.springframework.test.web.servlet.ResultActions putPreferences(
            String token, String projectId, String versionId, String ifMatch, Map<String, Object> body)
            throws Exception {
        return mockMvc.perform(put(PREF, projectId, versionId)
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .header(HttpHeaders.IF_MATCH, ifMatch)
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    }

    private void expectInvalid(String token, String projectId, String versionId,
                               Map<String, Object> body, String field, String reason) throws Exception {
        MvcResult result = putPreferences(token, projectId, versionId, "\"0\"", body)
                .andExpect(status().isBadRequest()).andReturn();
        JsonNode details = json(result).path("details");
        assertThat(details).isNotEmpty();
        assertThat(details.get(0).path("field").asText()).isEqualTo(field);
        assertThat(details.get(0).path("reason").asText()).isEqualTo(reason);
    }

    private double getZ(String token, String projectId, String versionId) throws Exception {
        MvcResult result = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn();
        return json(result).path("data").path("preferences").path("displayZScale").asDouble();
    }

    private long getRevision(String token, String projectId, String versionId) throws Exception {
        MvcResult result = mockMvc.perform(get(PREF, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn();
        return json(result).path("data").path("revision").asLong();
    }

    private String currentUserId(String token) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/v1/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk()).andReturn();
        return json(result).path("data").path("id").asText();
    }
}
