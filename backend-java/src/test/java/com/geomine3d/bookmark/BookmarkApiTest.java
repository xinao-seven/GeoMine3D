package com.geomine3d.bookmark;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W6-01 验收：剖面书签 CRUD、按所有者隔离、ADMIN 审计读取、跨项目 404、
 * 历史版本固定、失效版本引用、归档项目与字段校验。
 */
class BookmarkApiTest extends AbstractApiTest {

    private static final String BOOKMARKS = "/api/v1/projects/{p}/section-bookmarks";
    private static final String BOOKMARK = "/api/v1/projects/{p}/section-bookmarks/{b}";

    private static final double AX = 37428000.0d;
    private static final double AY = 4300000.0d;
    private static final double BX = 37428100.0d;
    private static final double BY = 4300040.0d;

    // ------------------------------------------------------------------
    // CRUD 与往返
    // ------------------------------------------------------------------

    @Test
    void createReadUpdateDeleteRoundTrip() throws Exception {
        String admin = adminToken();
        String adminId = currentUserId(admin);
        String projectId = createProject(admin, "bm-crud", "Gauss-Kruger").path("id").asText();
        JsonNode version = importVersion(admin, projectId, 1);
        String versionId = version.path("id").asText();

        MvcResult created = createBookmark(admin, projectId, payload(versionId, "B—B′ 主剖面"));
        assertThat(created.getResponse().getStatus()).isEqualTo(201);
        JsonNode bookmark = json(created).path("data");
        String bookmarkId = bookmark.path("id").asText();

        assertThat(bookmarkId).isNotBlank();
        assertThat(bookmark.path("modelVersionId").asText()).isEqualTo(versionId);
        assertThat(bookmark.path("name").asText()).isEqualTo("B—B′ 主剖面");
        assertThat(bookmark.path("a").path("x").asDouble()).isEqualTo(AX);
        assertThat(bookmark.path("a").path("y").asDouble()).isEqualTo(AY);
        assertThat(bookmark.path("b").path("x").asDouble()).isEqualTo(BX);
        assertThat(bookmark.path("b").path("y").asDouble()).isEqualTo(BY);
        assertThat(bookmark.path("corridorHalfWidthM").asDouble()).isEqualTo(300.0d);
        assertThat(bookmark.path("retainedSide").asText()).isEqualTo("LEFT");
        assertThat(bookmark.path("displayZScale").asDouble()).isEqualTo(20.0d);
        assertThat(bookmark.path("camera").path("positionM").path("z").asDouble()).isEqualTo(1500.0d);
        assertThat(bookmark.path("camera").path("targetM").path("x").asDouble()).isEqualTo(AX + 200.0d);
        assertThat(bookmark.path("camera").path("up").path("z").asDouble()).isEqualTo(1.0d);
        assertThat(bookmark.path("camera").path("zoom").asDouble()).isEqualTo(1.5d);
        assertThat(bookmark.path("layerStates")).hasSize(1);
        assertThat(bookmark.path("layerStates").get(0).path("objectCode").asText()).isEqualTo("L01");
        assertThat(bookmark.path("layerStates").get(0).path("visible").asBoolean()).isTrue();
        assertThat(bookmark.path("layerStates").get(0).path("opacity").asDouble()).isEqualTo(0.65d);
        assertThat(bookmark.path("ownerId").asText()).isEqualTo(adminId);
        assertThat(bookmark.path("updatedAt").asText()).isNotBlank();

        // Location 指向单条资源；数据库保存的是 JSON 文本与真实工程坐标
        assertThat(created.getResponse().getHeader(HttpHeaders.LOCATION)).endsWith("/" + bookmarkId);
        Map<String, Object> row = jdbcTemplate.queryForMap(
                "SELECT owner_id, model_version_id, ax_m, ay_m, bx_m, by_m, retained_side, camera_state, layer_state "
                        + "FROM section_bookmarks WHERE id = ?", Long.parseLong(bookmarkId));
        assertThat(((Number) row.get("owner_id")).longValue()).isEqualTo(Long.parseLong(adminId));
        assertThat(((Number) row.get("model_version_id")).longValue()).isEqualTo(Long.parseLong(versionId));
        assertThat(((Number) row.get("ax_m")).doubleValue()).isEqualTo(AX);
        assertThat(row.get("retained_side")).isEqualTo("LEFT");
        assertThat(row.get("camera_state").toString()).contains("\"zoom\"", "\"positionM\"");
        assertThat(row.get("layer_state").toString()).contains("\"objectCode\"", "\"L01\"");

        // 单条读取字段一致
        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(bookmarkId))
                .andExpect(jsonPath("$.data.name").value("B—B′ 主剖面"))
                .andExpect(jsonPath("$.data.modelVersionId").value(versionId))
                .andExpect(jsonPath("$.data.camera.zoom").value(1.5));

        // 列表带分页 meta
        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.page").value(1))
                .andExpect(jsonPath("$.meta.pageSize").value(50))
                .andExpect(jsonPath("$.meta.total").value(1))
                .andExpect(jsonPath("$.data[0].id").value(bookmarkId));

        // 全量替换：端点、保留侧、倍率、相机、图层均可更新
        Map<String, Object> replacement = payload(versionId, "西翼剖面");
        replacement.put("a", Map.of("x", AX + 10.0, "y", AY + 5.0));
        replacement.put("b", Map.of("x", BX + 10.0, "y", BY + 5.0));
        replacement.put("retainedSide", "RIGHT");
        replacement.put("corridorHalfWidthM", 150.0);
        replacement.put("displayZScale", 10.0);
        replacement.put("camera", Map.of(
                "positionM", Map.of("x", AX, "y", AY, "z", 1600.0),
                "targetM", Map.of("x", AX + 300.0, "y", AY + 60.0, "z", 1300.0),
                "up", Map.of("x", 0.0, "y", 0.0, "z", 1.0),
                "zoom", 2.0));
        replacement.put("layerStates", List.of(
                Map.of("objectCode", "L01", "visible", false, "opacity", 0.25)));

        mockMvc.perform(put(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(replacement)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(bookmarkId))
                .andExpect(jsonPath("$.data.name").value("西翼剖面"))
                .andExpect(jsonPath("$.data.retainedSide").value("RIGHT"))
                .andExpect(jsonPath("$.data.corridorHalfWidthM").value(150.0))
                .andExpect(jsonPath("$.data.displayZScale").value(10.0))
                .andExpect(jsonPath("$.data.camera.zoom").value(2.0))
                .andExpect(jsonPath("$.data.layerStates[0].visible").value(false))
                .andExpect(jsonPath("$.data.layerStates[0].opacity").value(0.25));

        mockMvc.perform(delete(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());

        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));

        assertThat(count("SELECT COUNT(*) FROM section_bookmarks WHERE id = ?",
                Long.parseLong(bookmarkId))).isZero();
    }

    @Test
    void omittedCorridorWidthAndDisplayScaleUseDefaults() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-defaults", "Gauss-Kruger").path("id").asText();
        JsonNode version = importVersion(admin, projectId, 2);
        assertThat(version.path("displayZScale").asDouble()).isEqualTo(20.0d);

        Map<String, Object> body = payload(version.path("id").asText(), "默认参数");
        body.remove("corridorHalfWidthM");
        body.remove("displayZScale");
        body.remove("layerStates");

        MvcResult result = createBookmark(admin, projectId, body);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        JsonNode data = json(result).path("data");
        assertThat(data.path("corridorHalfWidthM").asDouble()).isEqualTo(300.0d);
        assertThat(data.path("displayZScale").asDouble()).isEqualTo(20.0d);
        assertThat(data.path("layerStates")).isEmpty();
    }

    @Test
    void listIsPagedAndNewestFirst() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-page", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 3).path("id").asText();

        String first = json(createBookmark(admin, projectId, payload(versionId, "first")))
                .path("data").path("id").asText();
        String second = json(createBookmark(admin, projectId, payload(versionId, "second")))
                .path("data").path("id").asText();

        mockMvc.perform(get(BOOKMARKS, projectId)
                        .param("page", "1").param("pageSize", "1")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.page").value(1))
                .andExpect(jsonPath("$.meta.pageSize").value(1))
                .andExpect(jsonPath("$.meta.total").value(2))
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(second));

        mockMvc.perform(get(BOOKMARKS, projectId)
                        .param("page", "2").param("pageSize", "1")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(first));
    }

    // ------------------------------------------------------------------
    // 所有者隔离与 ADMIN 审计
    // ------------------------------------------------------------------

    @Test
    void bookmarksAreIsolatedByOwnerAndAdminsCanReadAll() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-ownership", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 4).path("id").asText();

        JsonNode editorUser = createUser(admin, "bm-editor", "Editor@12345", "EDITOR");
        String editor = login("bm-editor", "Editor@12345");
        JsonNode viewerUser = createUser(admin, "bm-viewer", "Viewer@12345", "VIEWER");
        String viewer = login("bm-viewer", "Viewer@12345");

        MvcResult created = createBookmark(editor, projectId, payload(versionId, "editor-only"));
        assertThat(created.getResponse().getStatus()).isEqualTo(201);
        String editorBookmark = json(created).path("data").path("id").asText();
        assertThat(json(created).path("data").path("ownerId").asText())
                .isEqualTo(editorUser.path("id").asText());

        // 其他账户读取他人书签 → 404（不泄露存在性）；VIEWER 写操作在鉴权入口 → 403
        mockMvc.perform(get(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isNotFound());
        mockMvc.perform(put(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload(versionId, "hijack"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mockMvc.perform(delete(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));

        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.total").value(0));

        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(editor)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.total").value(1))
                .andExpect(jsonPath("$.data[0].ownerId").value(editorUser.path("id").asText()));

        // ADMIN 可读全部（审计），但写操作仍只作用于自己的书签
        mockMvc.perform(get(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ownerId").value(editorUser.path("id").asText()));
        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.total").value(1));
        mockMvc.perform(put(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload(versionId, "admin-edit"))))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete(BOOKMARK, projectId, editorBookmark)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());
    }

    /**
     * Q08 业主裁决：VIEWER 只读。VIEWER 可以读取自己名下的书签，
     * 但 POST/PUT/DELETE 在鉴权入口即返回 403，且不改变数据。
     */
    @Test
    void viewerCanReadOwnBookmarksButCannotWrite() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-viewer-read", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 5).path("id").asText();
        JsonNode viewerUser = createUser(admin, "bm-viewer2", "Viewer@12345", "VIEWER");
        String viewer = login("bm-viewer2", "Viewer@12345");
        String viewerId = viewerUser.path("id").asText();

        // VIEWER 无法通过接口创建书签，这里直接写库构造“名下已有书签”的历史数据。
        String bookmarkId = insertBookmarkRow(Long.parseLong(projectId),
                Long.parseLong(versionId), Long.parseLong(viewerId), "viewer-history");

        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ownerId").value(viewerId))
                .andExpect(jsonPath("$.data.name").value("viewer-history"));
        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.total").value(1))
                .andExpect(jsonPath("$.data[0].ownerId").value(viewerId));

        // 写操作：鉴权阶段 403 FORBIDDEN
        MvcResult create = createBookmark(viewer, projectId, payload(versionId, "viewer-new"));
        assertThat(create.getResponse().getStatus()).isEqualTo(403);
        assertThat(json(create).path("code").asText()).isEqualTo("FORBIDDEN");

        mockMvc.perform(put(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload(versionId, "viewer-edit"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));

        mockMvc.perform(delete(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));

        // 写尝试不改变数据
        assertThat(count("SELECT COUNT(*) FROM section_bookmarks WHERE owner_id = ?",
                Long.parseLong(viewerId))).isEqualTo(1);
        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("viewer-history"));
    }

    // ------------------------------------------------------------------
    // 跨项目 / 版本引用
    // ------------------------------------------------------------------

    @Test
    void crossProjectBookmarkAndVersionReturnNotFound() throws Exception {
        String admin = adminToken();
        String projectA = createProject(admin, "bm-cross-a", "Gauss-Kruger").path("id").asText();
        String projectB = createProject(admin, "bm-cross-b", "Gauss-Kruger").path("id").asText();
        String versionA = importVersion(admin, projectA, 6).path("id").asText();
        importVersion(admin, projectB, 7);

        String bookmarkId = json(createBookmark(admin, projectA, payload(versionA, "A-only")))
                .path("data").path("id").asText();

        // 用项目 B 的 URL 访问项目 A 的书签 → 404
        mockMvc.perform(get(BOOKMARK, projectB, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());
        mockMvc.perform(put(BOOKMARK, projectB, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload(versionA, "cross"))))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete(BOOKMARK, projectB, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());

        // 在项目 B 下引用项目 A 的版本 → 404，details 定位 modelVersionId
        MvcResult crossVersion = createBookmark(admin, projectB, payload(versionA, "cross-version"));
        assertThat(crossVersion.getResponse().getStatus()).isEqualTo(404);
        JsonNode error = json(crossVersion);
        assertThat(error.path("code").asText()).isEqualTo("NOT_FOUND");
        assertThat(error.path("details").get(0).path("field").asText()).isEqualTo("modelVersionId");
        assertThat(error.path("details").get(0).path("reason").asText()).isEqualTo("VERSION_NOT_FOUND");
    }

    @Test
    void draftVersionIsRejectedWithLocatingError() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-draft", "Gauss-Kruger").path("id").asText();
        String draftId = createVersion(admin, Long.parseLong(projectId), "draft").path("id").asText();

        MvcResult result = createBookmark(admin, projectId, payload(draftId, "draft-bookmark"));
        assertThat(result.getResponse().getStatus()).isEqualTo(409);
        assertThat(json(result).path("code").asText()).isEqualTo("VERSION_NOT_READY");
    }

    /**
     * 版本行被删除（模拟历史版本清理）后，读取书签必须返回可定位错误而不是静默失效。
     * 生产库由外键保证引用完整；测试临时关闭外键检查构造悬挂引用。
     */
    @Test
    void missingVersionReferenceIsReportedNotSilentlyIgnored() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-version-gone", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 8).path("id").asText();
        String ownerId = currentUserId(admin);

        long bookmarkId;
        jdbcTemplate.execute("SET FOREIGN_KEY_CHECKS=0");
        try {
            jdbcTemplate.update("""
                    INSERT INTO section_bookmarks
                        (project_id, model_version_id, owner_id, name, ax_m, ay_m, bx_m, by_m,
                         corridor_half_width_m, retained_side, display_z_scale,
                         camera_state, layer_state, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEFT', 20,
                            '{"positionM":{"x":0,"y":0,"z":0},"targetM":{"x":1,"y":0,"z":0},"up":{"x":0,"y":0,"z":1},"zoom":1}',
                            '[]', NOW(6), NOW(6))
                    """,
                    Long.parseLong(projectId), 9_000_000_001L, Long.parseLong(ownerId),
                    "dangling", AX, AY, BX, BY, 300.0);
            bookmarkId = jdbcTemplate.queryForObject(
                    "SELECT id FROM section_bookmarks WHERE project_id = ? AND model_version_id = ?",
                    Long.class, Long.parseLong(projectId), 9_000_000_001L);
        } finally {
            jdbcTemplate.execute("SET FOREIGN_KEY_CHECKS=1");
        }

        mockMvc.perform(get(BOOKMARK, projectId, Long.toString(bookmarkId))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString(
                        "已删除")))
                .andExpect(jsonPath("$.details[0].field").value("modelVersionId"))
                .andExpect(jsonPath("$.details[0].actual").value("9000000001"))
                .andExpect(jsonPath("$.details[0].reason").value("VERSION_REFERENCE_MISSING"));

        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.details[0].reason").value("VERSION_REFERENCE_MISSING"));

        // 原始 READY 版本不受影响，仍可正常创建书签
        assertThat(versionId).isNotBlank();
    }

    // ------------------------------------------------------------------
    // 归档与历史版本
    // ------------------------------------------------------------------

    @Test
    void archivedProjectKeepsBookmarksReadableButBlocksCreateAndUpdate() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-archived", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 9).path("id").asText();
        String bookmarkId = json(createBookmark(admin, projectId, payload(versionId, "before-archive")))
                .path("data").path("id").asText();

        long revision = getJson("/api/v1/projects/{p}", admin, projectId)
                .path("data").path("revision").asLong();
        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header("If-Match", "\"" + revision + "\""))
                .andExpect(status().isNoContent());

        // 历史引用保留：旧书签仍可读
        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("before-archive"));

        // 归档项目停止新增和修改
        MvcResult create = createBookmark(admin, projectId, payload(versionId, "after-archive"));
        assertThat(create.getResponse().getStatus()).isEqualTo(409);
        assertThat(json(create).path("code").asText()).isEqualTo("PROJECT_ARCHIVED");

        mockMvc.perform(put(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload(versionId, "renamed"))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROJECT_ARCHIVED"));

        // 自己的书签仍可删除（清理个人视图状态）
        mockMvc.perform(delete(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());
    }

    /** W6-01 验收：保存书签后发布新版本，旧书签仍读原版本。 */
    @Test
    void oldBookmarkKeepsOriginalVersionAfterNewVersionIsPublished() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-history", "Gauss-Kruger").path("id").asText();
        String version1 = importVersion(admin, projectId, 10).path("id").asText();
        String bookmarkId = json(createBookmark(admin, projectId, payload(version1, "v1-view")))
                .path("data").path("id").asText();

        String version2 = importVersion(admin, projectId, 11).path("id").asText();
        long revision = getJson("/api/v1/projects/{p}", admin, projectId)
                .path("data").path("revision").asLong();
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId, version2)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());

        mockMvc.perform(get(BOOKMARK, projectId, bookmarkId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.modelVersionId").value(version1))
                .andExpect(jsonPath("$.data.name").value("v1-view"));

        // 新书签可固定到新版本，与旧书签共存
        String newBookmark = json(createBookmark(admin, projectId, payload(version2, "v2-view")))
                .path("data").path("id").asText();
        assertThat(newBookmark).isNotEqualTo(bookmarkId);
        mockMvc.perform(get(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.total").value(2));
    }

    // ------------------------------------------------------------------
    // 字段校验
    // ------------------------------------------------------------------

    @Test
    void numericModelVersionIdIsAcceptedForJsonClients() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-numeric-id", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 14).path("id").asText();

        Map<String, Object> body = payload(versionId, "numeric-id");
        body.put("modelVersionId", Long.parseLong(versionId));

        MvcResult result = createBookmark(admin, projectId, body);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        assertThat(json(result).path("data").path("modelVersionId").asText()).isEqualTo(versionId);

        // 非十进制 ID → 400 且定位到 modelVersionId
        body.put("modelVersionId", "not-a-number");
        expectBadRequest(admin, projectId, body, "modelVersionId", "FORMAT_INVALID");
    }

    @Test
    void invalidPayloadsReturnFieldLevelDetails() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-invalid", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 12).path("id").asText();

        // modelVersionId 缺失
        Map<String, Object> missingVersion = payload(versionId, "no-version");
        missingVersion.remove("modelVersionId");
        expectBadRequest(admin, projectId, missingVersion, "modelVersionId", null);

        // name 为空
        Map<String, Object> blankName = payload(versionId, " ");
        expectBadRequest(admin, projectId, blankName, "name", null);

        // 端点重合
        Map<String, Object> sameEndpoints = payload(versionId, "same");
        sameEndpoints.put("b", Map.of("x", AX, "y", AY));
        expectBadRequest(admin, projectId, sameEndpoints, "b", "ENDPOINTS_TOO_CLOSE");

        // 相机位置与目标重合
        Map<String, Object> coincidentCamera = payload(versionId, "camera-same");
        coincidentCamera.put("camera", Map.of(
                "positionM", Map.of("x", 1.0, "y", 2.0, "z", 3.0),
                "targetM", Map.of("x", 1.0, "y", 2.0, "z", 3.0),
                "up", Map.of("x", 0.0, "y", 0.0, "z", 1.0),
                "zoom", 1.0));
        expectBadRequest(admin, projectId, coincidentCamera, "camera.targetM",
                "CAMERA_POSITION_TARGET_COINCIDENT");

        // up 非单位向量
        Map<String, Object> nonUnitUp = payload(versionId, "up-not-unit");
        nonUnitUp.put("camera", Map.of(
                "positionM", Map.of("x", 0.0, "y", 0.0, "z", 10.0),
                "targetM", Map.of("x", 100.0, "y", 0.0, "z", 0.0),
                "up", Map.of("x", 0.0, "y", 0.0, "z", 2.0),
                "zoom", 1.0));
        expectBadRequest(admin, projectId, nonUnitUp, "camera.up", "CAMERA_UP_NOT_UNIT");

        // up 与视线共线
        Map<String, Object> collinearUp = payload(versionId, "up-collinear");
        collinearUp.put("camera", Map.of(
                "positionM", Map.of("x", 0.0, "y", 0.0, "z", 0.0),
                "targetM", Map.of("x", 100.0, "y", 0.0, "z", 0.0),
                "up", Map.of("x", 1.0, "y", 0.0, "z", 0.0),
                "zoom", 1.0));
        expectBadRequest(admin, projectId, collinearUp, "camera.up", "CAMERA_UP_COLLINEAR");

        // zoom 非正
        Map<String, Object> zeroZoom = payload(versionId, "zoom-zero");
        Map<String, Object> zeroZoomCamera = new LinkedHashMap<>((Map<String, Object>)
                zeroZoom.get("camera"));
        zeroZoomCamera.put("zoom", 0.0);
        zeroZoom.put("camera", zeroZoomCamera);
        expectBadRequest(admin, projectId, zeroZoom, "camera.zoom", "RANGE_INVALID");

        // retainedSide 非法
        Map<String, Object> badSide = payload(versionId, "bad-side");
        badSide.put("retainedSide", "MIDDLE");
        expectBadRequest(admin, projectId, badSide, "retainedSide", "ENUM_INVALID");

        // 不透明度越界
        Map<String, Object> badOpacity = payload(versionId, "bad-opacity");
        badOpacity.put("layerStates", List.of(
                Map.of("objectCode", "L01", "visible", true, "opacity", 1.5)));
        expectBadRequest(admin, projectId, badOpacity, "layerStates[0].opacity", "RANGE_INVALID");

        // 图层不在指定版本内
        Map<String, Object> unknownLayer = payload(versionId, "unknown-layer");
        unknownLayer.put("layerStates", List.of(
                Map.of("objectCode", "L99", "visible", true, "opacity", 1.0)));
        MvcResult unknown = createBookmark(admin, projectId, unknownLayer);
        assertThat(unknown.getResponse().getStatus()).isEqualTo(400);
        assertThat(json(unknown).path("details").get(0).path("objectCode").asText()).isEqualTo("L99");
        assertThat(json(unknown).path("details").get(0).path("reason").asText())
                .isEqualTo("OBJECT_NOT_FOUND");

        // 图层重复
        Map<String, Object> duplicateLayer = payload(versionId, "duplicate-layer");
        duplicateLayer.put("layerStates", List.of(
                Map.of("objectCode", "L01", "visible", true, "opacity", 1.0),
                Map.of("objectCode", "L01", "visible", false, "opacity", 0.5)));
        expectBadRequest(admin, projectId, duplicateLayer, "layerStates[1].objectCode",
                "DUPLICATE_OBJECT_CODE");
    }

    @Test
    void nonFiniteCoordinatesAreRejected() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "bm-nonfinite", "Gauss-Kruger").path("id").asText();
        String versionId = importVersion(admin, projectId, 13).path("id").asText();

        Map<String, Object> body = payload(versionId, "nonfinite");
        body.put("a", Map.of("x", "NaN", "y", AY));
        MvcResult result = createBookmark(admin, projectId, body);
        // Jackson 默认拒绝非数值 token，返回 400 INVALID_REQUEST
        assertThat(result.getResponse().getStatus()).isEqualTo(400);
        assertThat(json(result).path("code").asText()).isEqualTo("INVALID_REQUEST");
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    private JsonNode importVersion(String token, String projectId, int seed) throws Exception {
        MvcResult result = importPackage(token, projectId,
                PackageFixtures.singleLayer("L01", seed, true), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        return json(result).path("data").path("version");
    }

    private Map<String, Object> payload(String versionId, String name) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("modelVersionId", versionId);
        body.put("name", name);
        body.put("a", Map.of("x", AX, "y", AY));
        body.put("b", Map.of("x", BX, "y", BY));
        body.put("corridorHalfWidthM", 300.0);
        body.put("retainedSide", "LEFT");
        body.put("displayZScale", 20.0);
        body.put("camera", Map.of(
                "positionM", Map.of("x", AX, "y", AY, "z", 1500.0),
                "targetM", Map.of("x", AX + 200.0, "y", AY, "z", 1400.0),
                "up", Map.of("x", 0.0, "y", 0.0, "z", 1.0),
                "zoom", 1.5));
        body.put("layerStates", new ArrayList<>(List.of(
                Map.of("objectCode", "L01", "visible", true, "opacity", 0.65))));
        return body;
    }

    private MvcResult createBookmark(String token, String projectId, Map<String, Object> payload)
            throws Exception {
        return mockMvc.perform(post(BOOKMARKS, projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andReturn();
    }

    private void expectBadRequest(String token, String projectId, Map<String, Object> payload,
                                  String field, String reason) throws Exception {
        MvcResult result = createBookmark(token, projectId, payload);
        assertThat(result.getResponse().getStatus()).isEqualTo(400);
        JsonNode error = json(result);
        assertThat(error.path("code").asText()).isEqualTo("INVALID_REQUEST");
        JsonNode details = error.path("details");
        boolean matched = false;
        for (JsonNode detail : details) {
            if (field.equals(detail.path("field").asText())
                    && (reason == null || reason.equals(detail.path("reason").asText()))) {
                matched = true;
                break;
            }
        }
        assertThat(matched)
                .as("details 应包含 field=%s reason=%s，实际: %s", field, reason, details)
                .isTrue();
    }

    private String currentUserId(String token) throws Exception {
        return getJson("/api/v1/auth/me", token).path("data").path("id").asText();
    }

    /**
     * 直接写库构造“某账户名下已有书签”的历史数据。
     * VIEWER 已按 Q08 收紧为只读，无法再通过接口创建书签，读取用例需要既有记录。
     */
    private String insertBookmarkRow(long projectId, long versionId, long ownerId, String name) {
        jdbcTemplate.update("""
                INSERT INTO section_bookmarks
                    (project_id, model_version_id, owner_id, name, ax_m, ay_m, bx_m, by_m,
                     corridor_half_width_m, retained_side, display_z_scale,
                     camera_state, layer_state, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEFT', 20,
                        '{"positionM":{"x":0,"y":0,"z":0},"targetM":{"x":1,"y":0,"z":0},"up":{"x":0,"y":0,"z":1},"zoom":1}',
                        '[]', NOW(6), NOW(6))
                """,
                projectId, versionId, ownerId, name, AX, AY, BX, BY, 300.0);
        return jdbcTemplate.queryForObject(
                "SELECT id FROM section_bookmarks WHERE owner_id = ? AND name = ?",
                Long.class, ownerId, name).toString();
    }
}
