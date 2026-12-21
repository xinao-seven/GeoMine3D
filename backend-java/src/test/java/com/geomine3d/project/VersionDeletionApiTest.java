package com.geomine3d.project;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.port.ObjectStore;
import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;

import java.io.InputStream;
import java.security.SecureRandom;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 历史版本删除契约测试：活动版本/资源源版本/最后版本冲突、跨项目 404、权限、
 * 依赖清理、共享 blob 保留与唯一 blob 回收、审计保留与 VERSION_DELETE 记录、
 * 发布切换后删除旧版本。
 */
class VersionDeletionApiTest extends AbstractApiTest {

    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";
    private static final String VERSION = "/api/v1/projects/{p}/versions/{v}";

    @Autowired
    private ObjectStore objectStore;

    @Test
    void activeVersionCannotBeDeleted() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "del-active", "Gauss-Kruger").path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, pkg("active-a", 31, true), null);
        JsonNode v2 = importVersion(admin, projectId, pkg("active-b", 32, true), null);
        long revision = revision(admin, projectId);
        publish(admin, projectId, v1.path("id").asText(), revision);

        mockMvc.perform(delete(VERSION, projectId, v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("活动版本不能删除")));

        // 活动版本仍在，未活动版本仍可删除
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(2);
        mockMvc.perform(delete(VERSION, projectId, v2.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(activeVersion(admin, projectId)).isEqualTo(v1.path("id").asText());
    }

    @Test
    void resourceSourceVersionCannotBeDeletedAndTargetDeletionCleansBindingAndLogs()
            throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "del-resource", "Gauss-Kruger").path("id").asText();
        byte[] snapshot = snapshot();
        JsonNode source = importVersion(admin, projectId, pkg("res-src", 33, true), snapshot);
        JsonNode target = importVersion(admin, projectId, pkg("res-target", 34, true), null);
        long sourceId = source.path("id").asLong();
        long targetId = target.path("id").asLong();

        jdbcTemplate.update("INSERT INTO borehole_resource_sources "
                + "(project_id, model_version_id, source_version_id) VALUES (?, ?, ?)",
                Long.parseLong(projectId), targetId, sourceId);
        jdbcTemplate.update("""
                INSERT INTO borehole_log_segments
                    (model_version_id, borehole_id, sequence_no, layer_name, asset_code,
                     top_depth_m, bottom_depth_m, surface_z_m, source_ref)
                SELECT ?, id, 1, '风积砂', 'L01', 0, 7.88, collar_z_m - 1, 'fixture'
                  FROM boreholes WHERE model_version_id = ? AND code = 'J107'
                """, targetId, sourceId);

        // 资源源版本被其他版本引用 → 409
        mockMvc.perform(delete(VERSION, projectId, String.valueOf(sourceId))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("资源源")));
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?", sourceId)).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM boreholes WHERE model_version_id = ?", sourceId))
                .isEqualTo(12);

        // 删除目标版本：绑定与日志一并清理，源版本不受影响
        mockMvc.perform(delete(VERSION, projectId, String.valueOf(targetId))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());
        assertThat(count("SELECT COUNT(*) FROM borehole_resource_sources WHERE model_version_id = ?",
                targetId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM borehole_log_segments WHERE model_version_id = ?",
                targetId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?", targetId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM borehole_resource_sources WHERE model_version_id = ?",
                sourceId)).isZero();
        assertThat(count("SELECT COUNT(*) FROM boreholes WHERE model_version_id = ?", sourceId))
                .isEqualTo(12);
        assertThat(count("SELECT COUNT(*) FROM borehole_segments s JOIN boreholes b "
                + "ON b.id = s.borehole_id WHERE b.model_version_id = ?", sourceId)).isEqualTo(268);
    }

    @Test
    void lastVersionCannotBeDeleted() throws Exception {
        String admin = adminToken();
        long projectId = Long.parseLong(createProject(admin, "del-last", "Gauss-Kruger")
                .path("id").asText());
        JsonNode draft = createVersion(admin, projectId, "only-draft");
        long draftId = draft.path("id").asLong();

        mockMvc.perform(delete(VERSION, String.valueOf(projectId), String.valueOf(draftId))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("至少需要保留一个版本")));
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);

        // 有第二个版本后，草稿可以删除
        JsonNode ready = importVersion(admin, String.valueOf(projectId),
                pkg("last-ready", 35, true), null);
        mockMvc.perform(delete(VERSION, String.valueOf(projectId), String.valueOf(draftId))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?",
                ready.path("id").asLong())).isEqualTo(1);
    }

    @Test
    void crossProjectReturns404() throws Exception {
        String admin = adminToken();
        String projectA = createProject(admin, "del-cross-a", "Gauss-Kruger").path("id").asText();
        String projectB = createProject(admin, "del-cross-b", "Gauss-Kruger").path("id").asText();
        JsonNode versionA = importVersion(admin, projectA, pkg("cross-a", 36, true), null);
        importVersion(admin, projectB, pkg("cross-b", 37, true), null);

        mockMvc.perform(delete(VERSION, projectB, versionA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?",
                versionA.path("id").asLong())).isEqualTo(1);

        mockMvc.perform(delete(VERSION, "99999999", versionA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void archivedProjectStopsVersionDeletion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "del-archived", "Gauss-Kruger").path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, pkg("arch-1", 41, true), null);
        importVersion(admin, projectId, pkg("arch-2", 42, true), null);
        long revision = revision(admin, projectId);

        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header("If-Match", "\"" + revision + "\""))
                .andExpect(status().isNoContent());

        mockMvc.perform(delete(VERSION, projectId, v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROJECT_ARCHIVED"));
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(2);
    }

    @Test
    void viewerForbiddenEditorAndAdminCanDelete() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "del-rbac", "Gauss-Kruger").path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, pkg("rbac-1", 38, true), null);
        JsonNode v2 = importVersion(admin, projectId, pkg("rbac-2", 39, true), null);
        JsonNode v3 = importVersion(admin, projectId, pkg("rbac-3", 40, true), null);

        createUser(admin, "del-viewer", "Viewer@12345", "VIEWER");
        String viewer = login("del-viewer", "Viewer@12345");
        mockMvc.perform(delete(VERSION, projectId, v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));

        createUser(admin, "del-editor", "Editor@12345", "EDITOR");
        String editor = login("del-editor", "Editor@12345");
        mockMvc.perform(delete(VERSION, projectId, v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(editor)))
                .andExpect(status().isNoContent());
        mockMvc.perform(delete(VERSION, projectId, v2.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?",
                v3.path("id").asLong())).isEqualTo(1);
    }

    @Test
    void deletingOldVersionCleansDependenciesReclaimsUniqueBlobsAndKeepsShared()
            throws Exception {
        String admin = adminToken();
        String adminId = currentUserId(admin);
        String projectId = createProject(admin, "del-full", "Gauss-Kruger").path("id").asText();
        long pid = Long.parseLong(projectId);
        byte[] snapshot = snapshot();
        // v1/v2 共享 catalog 与钻孔快照，但 GLB/manifest 各不相同；v3 独立
        String sharedVariant = "del-shared-" + UUID.randomUUID();
        JsonNode v1 = importVersion(admin, projectId, pkg(sharedVariant, 173, false), snapshot);
        JsonNode v2 = importVersion(admin, projectId, pkg(sharedVariant, 174, false), snapshot);
        JsonNode v3 = importVersion(admin, projectId, pkg("del-other-" + UUID.randomUUID(), 175, true), null);
        long v1Id = v1.path("id").asLong();
        long v2Id = v2.path("id").asLong();
        long v3Id = v3.path("id").asLong();

        // 发布 v1 → v2 → v3，让 v1 成为历史版本并产生发布履历
        long revision = revision(admin, projectId);
        publish(admin, projectId, String.valueOf(v1Id), revision);
        publish(admin, projectId, String.valueOf(v2Id), revision + 1);
        publish(admin, projectId, String.valueOf(v3Id), revision + 2);
        assertThat(activeVersion(admin, projectId)).isEqualTo(String.valueOf(v3Id));
        long revisionBeforeDelete = revision(admin, projectId);

        // 为 v1 构造全部版本级依赖
        Map<String, Object> asset = jdbcTemplate.queryForMap(
                "SELECT render_sha256, shell_sha256 FROM model_assets WHERE model_version_id = ? LIMIT 1",
                v1Id);
        byte[] renderSha = (byte[]) asset.get("render_sha256");
        byte[] shellSha = (byte[]) asset.get("shell_sha256");
        long importRunId = jdbcTemplate.queryForObject(
                "SELECT id FROM import_runs WHERE model_version_id = ? LIMIT 1", Long.class, v1Id);

        jdbcTemplate.update("""
                INSERT INTO auxiliary_models
                    (project_id, model_version_id, kind, source, crs_key,
                     origin_x_m, origin_y_m, origin_z_m, up_axis, meters_per_unit,
                     shift_z_m, shift_applied, file_sha256, alignment_sha256, created_by, created_at)
                VALUES (?, ?, 'roadway', 'qa', 'Gauss-Kruger', 1, 2, 3, 'Z', 1,
                        0.321506, TRUE, ?, ?, ?, NOW(6))
                """, pid, v1Id, renderSha, shellSha, Long.parseLong(adminId));
        jdbcTemplate.update("""
                INSERT INTO settlement_fields
                    (project_id, model_version_id, field_name, data_kind, declaration,
                     generated_utc, max_subsidence_m, stage_count, layer_count, vertex_count,
                     data_sha256, manifest_sha256, npz_sha256, stages_json, created_by, created_at)
                VALUES (?, ?, 'field-v1', 'simulated', 'test', NOW(6), 1.0, 2, 1, 1,
                        ?, ?, NULL, '[]', ?, NOW(6))
                """, pid, v1Id, renderSha, shellSha, Long.parseLong(adminId));
        jdbcTemplate.update("""
                INSERT INTO section_bookmarks
                    (project_id, model_version_id, owner_id, name, ax_m, ay_m, bx_m, by_m,
                     corridor_half_width_m, retained_side, display_z_scale,
                     camera_state, layer_state, created_at, updated_at)
                VALUES (?, ?, ?, 'bookmark-v1', 37428000, 4300000, 37428100, 4300040,
                        300, 'LEFT', 20,
                        '{"positionM":{"x":0,"y":0,"z":0},"targetM":{"x":1,"y":0,"z":0},"up":{"x":0,"y":0,"z":1},"zoom":1}',
                        '[]', NOW(6), NOW(6))
                """, pid, v1Id, Long.parseLong(adminId));
        jdbcTemplate.update("""
                INSERT INTO visual_preferences
                    (project_id, model_version_id, user_id, revision, format_version,
                     preferences_json, created_at, updated_at)
                VALUES (?, ?, ?, 0, 4, '{}', NOW(6), NOW(6))
                """, pid, v1Id, Long.parseLong(adminId));
        byte[] fingerprint = new byte[32];
        new SecureRandom().nextBytes(fingerprint);
        jdbcTemplate.update("""
                INSERT INTO section_results
                    (fingerprint, model_version_id, ax_m, ay_m, bx_m, by_m,
                     corridor_half_width_m, algorithm_version, result_payload, created_at)
                VALUES (?, ?, 0, 0, 100, 0, 300, 'test', '{}', NOW(6))
                """, fingerprint, v1Id);
        jdbcTemplate.update("""
                INSERT INTO section_jobs
                    (model_version_id, input_fingerprint, request_payload, result_fingerprint,
                     actor_id, `status`, attempt_no, created_at, updated_at)
                VALUES (?, ?, '{}', ?, ?, 'SUCCESS', 1, NOW(6), NOW(6))
                """, v1Id, fingerprint, fingerprint, Long.parseLong(adminId));
        jdbcTemplate.update("""
                INSERT INTO modeling_tasks
                    (project_id, actor_id, label, `status`, stage, progress, attempt_no,
                     input_sha256, contract_version, crs_key, depth_convention, parameters,
                     import_run_id, model_version_id, trace_id, created_at, updated_at)
                VALUES (?, ?, 'task-v1', 'SUCCEEDED', 'SUCCEEDED', 100, 1,
                        REPEAT('a', 64), 'v1', 'Gauss-Kruger', 'depth',
                        '{}', ?, ?, 'trace-task-v1', NOW(6), NOW(6))
                """, pid, Long.parseLong(adminId), importRunId, v1Id);
        // 与版本无关的失败导入记录应保留
        jdbcTemplate.update("""
                INSERT INTO import_runs
                    (project_id, model_version_id, actor_id, `status`, trace_id, diagnostics,
                     created_at, updated_at)
                VALUES (?, NULL, ?, 'FAILED', 'trace-failed', '{"warnings":[],"errors":[]}', NOW(6), NOW(6))
                """, pid, Long.parseLong(adminId));

        String catalogHex = v1.path("catalogSha256").asText();
        String manifestHex = v1.path("packageManifestSha256").asText();
        String snapshotHex = v1.path("boreholeSnapshotSha256").asText();
        String renderHex = BlobKeys.toHex(renderSha);
        String shellHex = BlobKeys.toHex(shellSha);
        assertThat(v2.path("catalogSha256").asText()).isEqualTo(catalogHex);
        assertThat(v2.path("boreholeSnapshotSha256").asText()).isEqualTo(snapshotHex);
        assertThat(v2.path("packageManifestSha256").asText()).isNotEqualTo(manifestHex);
        assertThat(blobCount(manifestHex)).isEqualTo(1);
        assertThat(blobCount(renderHex)).isEqualTo(1);
        assertThat(blobCount(shellHex)).isEqualTo(1);
        assertThat(objectStore.exists(BlobKeys.objectKey(manifestHex))).isTrue();
        assertThat(objectStore.exists(BlobKeys.objectKey(renderHex))).isTrue();
        assertThat(objectStore.exists(BlobKeys.objectKey(shellHex))).isTrue();

        long auditBefore = count("SELECT COUNT(*) FROM audit_events WHERE project_id = ?", pid);
        long publicationsBefore = count("SELECT COUNT(*) FROM version_publications WHERE project_id = ?", pid);
        assertThat(publicationsBefore).isEqualTo(3);

        mockMvc.perform(delete(VERSION, projectId, String.valueOf(v1Id))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());

        // 版本本身及其全部版本级依赖已清理
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM model_assets WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM boreholes WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM borehole_segments s JOIN boreholes b "
                + "ON b.id = s.borehole_id WHERE b.model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM borehole_log_segments WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM borehole_resource_sources WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM auxiliary_models WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM settlement_fields WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM section_bookmarks WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM visual_preferences WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM section_results WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM section_jobs WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM import_runs WHERE model_version_id = ?", v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM modeling_tasks WHERE project_id = ? AND model_version_id = ?",
                pid, v1Id)).isZero();
        // 与版本无关的失败导入记录保留
        assertThat(count("SELECT COUNT(*) FROM import_runs WHERE project_id = ? AND `status` = 'FAILED'",
                pid)).isEqualTo(1);

        // 发布履历：to=v1 的行删除；from=v1 的行置空保留；其他版本履历不变
        assertThat(count("SELECT COUNT(*) FROM version_publications WHERE project_id = ? AND "
                + "(to_version_id = ? OR from_version_id = ?)", pid, v1Id, v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM version_publications WHERE project_id = ?", pid))
                .isEqualTo(2);
        assertThat(count("SELECT COUNT(*) FROM version_publications WHERE project_id = ? "
                + "AND from_version_id IS NULL AND to_version_id = ?", pid, v2Id)).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM version_publications WHERE project_id = ? "
                + "AND from_version_id = ? AND to_version_id = ?", pid, v2Id, v3Id)).isEqualTo(1);

        // 其他版本不受影响，活动版本不变，项目 revision 自增
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", pid)).isEqualTo(2);
        assertThat(activeVersion(admin, projectId)).isEqualTo(String.valueOf(v3Id));
        assertThat(revision(admin, projectId)).isEqualTo(revisionBeforeDelete + 1);
        assertThat(count("SELECT COUNT(*) FROM model_assets WHERE model_version_id = ?", v2Id)).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM boreholes WHERE model_version_id = ?", v2Id)).isEqualTo(12);
        assertThat(count("SELECT COUNT(*) FROM borehole_segments s JOIN boreholes b "
                + "ON b.id = s.borehole_id WHERE b.model_version_id = ?", v2Id)).isEqualTo(268);
        mockMvc.perform(get(VERSION, projectId, String.valueOf(v1Id))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());

        // 共享 blob（catalog/快照）保留，唯一 blob（manifest/渲染/壳）回收且对象删除
        assertThat(blobCount(catalogHex)).isEqualTo(1);
        assertThat(blobCount(snapshotHex)).isEqualTo(1);
        assertThat(objectStore.exists(BlobKeys.objectKey(catalogHex))).isTrue();
        assertThat(objectStore.exists(BlobKeys.objectKey(snapshotHex))).isTrue();
        assertThat(blobCount(manifestHex)).isZero();
        assertThat(blobCount(renderHex)).isZero();
        assertThat(blobCount(shellHex)).isZero();
        assertThat(objectStore.exists(BlobKeys.objectKey(manifestHex))).isFalse();
        assertThat(objectStore.exists(BlobKeys.objectKey(renderHex))).isFalse();
        assertThat(objectStore.exists(BlobKeys.objectKey(shellHex))).isFalse();

        // 历史审计保留但外键置空，并新增一条 VERSION_DELETE
        assertThat(count("SELECT COUNT(*) FROM audit_events WHERE project_id = ?", pid))
                .isEqualTo(auditBefore + 1);
        assertThat(count("SELECT COUNT(*) FROM audit_events WHERE project_id = ? AND model_version_id = ?",
                pid, v1Id)).isZero();
        assertThat(count("SELECT COUNT(*) FROM audit_events WHERE project_id = ? AND action = 'VERSION_DELETE'",
                pid)).isEqualTo(1);
        Map<String, Object> deleteEvent = jdbcTemplate.queryForMap(
                "SELECT model_version_id, detail FROM audit_events "
                        + "WHERE project_id = ? AND action = 'VERSION_DELETE'", pid);
        assertThat(deleteEvent.get("model_version_id")).isNull();
        Object rawDetail = deleteEvent.get("detail");
        String detail = rawDetail instanceof byte[] bytes
                ? new String(bytes, java.nio.charset.StandardCharsets.UTF_8)
                : String.valueOf(rawDetail);
        JsonNode detailJson = objectMapper.readTree(detail);
        assertThat(detailJson.path("versionId").asText()).isEqualTo(String.valueOf(v1Id));
        assertThat(detailJson.path("versionNo").asLong()).isEqualTo(1L);
        assertThat(detailJson.path("label").asText()).startsWith("del-shared-");
        assertThat(detailJson.path("deleted").path("modelAssets").asInt()).isEqualTo(1);
        assertThat(detailJson.path("deleted").path("boreholes").asInt()).isEqualTo(12);
        assertThat(detailJson.path("deleted").path("boreholeSegments").asInt()).isEqualTo(268);
        assertThat(detailJson.path("reclaimedBlobCount").asInt()).isEqualTo(3);
        JsonNode auditApi = getJson("/api/v1/projects/{p}/audit-events?action=VERSION_DELETE",
                admin, projectId).path("data");
        assertThat(auditApi).hasSize(1);
        assertThat(auditApi.get(0).path("modelVersionId").isMissingNode()
                || auditApi.get(0).path("modelVersionId").isNull()).isTrue();
        assertThat(auditApi.get(0).path("detail").path("versionId").asText())
                .isEqualTo(String.valueOf(v1Id));
        // 原有导入审计仍然存在（3 次导入）
        assertThat(count("SELECT COUNT(*) FROM audit_events WHERE project_id = ? AND action = 'PACKAGE_IMPORT'",
                pid)).isEqualTo(3);
    }

    // ------------------------------------------------------------------

    private PackageFixtures.SyntheticPackage pkg(String variant, int seed, boolean shared) {
        PackageFixtures.SyntheticPackage base = PackageFixtures.singleLayer("L01", seed, shared);
        ObjectNode catalog = PackageFixtures.parseCatalog(base.catalog());
        catalog.put("variant", variant);
        return base.with(PackageFixtures.CATALOG, PackageFixtures.catalog(catalog));
    }

    private JsonNode importVersion(String token, String projectId,
                                   PackageFixtures.SyntheticPackage pkg, byte[] snapshot)
            throws Exception {
        MvcResult result = importPackage(token, projectId, pkg, snapshot);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        return json(result).path("data").path("version");
    }

    private long revision(String token, String projectId) throws Exception {
        return getJson("/api/v1/projects/{p}", token, projectId)
                .path("data").path("revision").asLong();
    }

    private String activeVersion(String token, String projectId) throws Exception {
        JsonNode node = getJson("/api/v1/projects/{p}", token, projectId)
                .path("data").path("activeVersionId");
        return node.isNull() || node.isMissingNode() ? null : node.asText();
    }

    private void publish(String token, String projectId, String versionId, long revision)
            throws Exception {
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());
    }

    private String currentUserId(String token) throws Exception {
        return getJson("/api/v1/auth/me", token).path("data").path("id").asText();
    }

    private long blobCount(String hex) {
        return count("SELECT COUNT(*) FROM file_blobs WHERE sha256 = UNHEX(?)", hex);
    }

    private static byte[] snapshot() throws Exception {
        try (InputStream in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            return in.readAllBytes();
        }
    }
}
