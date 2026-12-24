package com.geomine3d.project;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.GlbFixtures;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W2-02 验收：两个 READY 版本交替发布/回滚、指针与履历原子提交、修订冲突、
 * 回滚目标校验、READY 版本不可变、归档项目停止发布、权限。
 */
class PublicationApiTest extends AbstractApiTest {

    @Test
    void publishAndRollbackAlternateBetweenReadyVersions() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-alternate", "Gauss-Kruger")
                .path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, PackageFixtures.singleLayer("L01", 1, true));
        JsonNode v2 = importVersion(admin, projectId, PackageFixtures.singleLayer("L01", 7, true));

        long revision = revision(admin, projectId);
        assertThat(revision).isEqualTo(2);

        JsonNode first = publish(admin, projectId, v1.path("id").asText(), revision);
        assertThat(first.path("action").asText()).isEqualTo("PUBLISH");
        assertThat(first.path("fromVersionId").isMissingNode()
                || first.path("fromVersionId").isNull()).isTrue();
        assertThat(first.path("toVersionId").asText()).isEqualTo(v1.path("id").asText());
        assertThat(first.path("projectRevision").asLong()).isEqualTo(revision + 1);
        assertThat(activeVersion(admin, projectId)).isEqualTo(v1.path("id").asText());
        revision++;

        JsonNode second = publish(admin, projectId, v2.path("id").asText(), revision);
        assertThat(second.path("fromVersionId").asText()).isEqualTo(v1.path("id").asText());
        assertThat(second.path("toVersionId").asText()).isEqualTo(v2.path("id").asText());
        assertThat(activeVersion(admin, projectId)).isEqualTo(v2.path("id").asText());
        revision++;

        JsonNode rollbackToV1 = rollback(admin, projectId, v1.path("id").asText(), revision);
        assertThat(rollbackToV1.path("action").asText()).isEqualTo("ROLLBACK");
        assertThat(rollbackToV1.path("fromVersionId").asText()).isEqualTo(v2.path("id").asText());
        assertThat(activeVersion(admin, projectId)).isEqualTo(v1.path("id").asText());
        revision++;

        // v2 曾经发布过，因此也可以作为回滚目标；两个 READY 版本可反复交替
        JsonNode rollbackToV2 = rollback(admin, projectId, v2.path("id").asText(), revision);
        assertThat(rollbackToV2.path("fromVersionId").asText()).isEqualTo(v1.path("id").asText());
        assertThat(activeVersion(admin, projectId)).isEqualTo(v2.path("id").asText());

        JsonNode publications = getJson("/api/v1/projects/{p}/version-publications",
                admin, projectId);
        assertThat(publications.path("data")).hasSize(4);
        assertThat(publications.path("data").get(0).path("action").asText()).isEqualTo("ROLLBACK");
        assertThat(publications.path("data").get(0).path("toVersionId").asText())
                .isEqualTo(v2.path("id").asText());
    }

    @Test
    void staleRevisionReturnsConflict() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-conflict", "Gauss-Kruger")
                .path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, PackageFixtures.singleLayer("L01", 2, true));
        long revision = revision(admin, projectId);

        publish(admin, projectId, v1.path("id").asText(), revision);
        // 用旧修订号再次发布 → 409
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId,
                        v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("REVISION_CONFLICT"));
    }

    @Test
    void publishingAlreadyActiveVersionReturnsConflict() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-active", "Gauss-Kruger")
                .path("id").asText();
        JsonNode v1 = importVersion(admin, projectId, PackageFixtures.singleLayer("L01", 3, true));
        long revision = revision(admin, projectId);
        publish(admin, projectId, v1.path("id").asText(), revision);

        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId,
                        v1.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision + 1))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"));
    }

    @Test
    void rollbackTargetMustComeFromPublicationHistory() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "rollback-target", "Gauss-Kruger")
                .path("id").asText();
        JsonNode published = importVersion(admin, projectId,
                PackageFixtures.singleLayer("L01", 4, true));
        JsonNode neverPublished = importVersion(admin, projectId,
                PackageFixtures.singleLayer("L01", 5, true));
        long revision = revision(admin, projectId);
        publish(admin, projectId, published.path("id").asText(), revision);
        revision++;

        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/rollback", projectId,
                        neverPublished.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ROLLBACK_TARGET_INVALID"));
    }

    @Test
    void readyVersionIsImmutable() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-immutable", "Gauss-Kruger")
                .path("id").asText();
        JsonNode version = importVersion(admin, projectId,
                PackageFixtures.singleLayer("L01", 6, true));

        MvcResult result = mockMvc.perform(multipart(
                        "/api/v1/projects/{p}/versions/{v}/assets", projectId,
                        version.path("id").asText())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L99", "layerIndex", 99, "name", "新层",
                                "colorHex", "#112233")))
                        .file(filePart("renderGlb", "L99.glb",
                                GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3)))
                        .file(filePart("shellGlb", "L99_shell.glb",
                                GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3)))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(409);
        assertThat(json(result).path("code").asText()).isEqualTo("VERSION_IMMUTABLE");
    }

    @Test
    void archivedProjectStopsPublishing() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-archived", "Gauss-Kruger")
                .path("id").asText();
        JsonNode version = importVersion(admin, projectId,
                PackageFixtures.singleLayer("L01", 8, true));
        long revision = revision(admin, projectId);

        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header("If-Match", "\"" + revision + "\""))
                .andExpect(status().isNoContent());

        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId,
                        version.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision + 1))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROJECT_ARCHIVED"));
    }

    @Test
    void permissionsAndCrossProjectAreEnforced() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "publish-rbac", "Gauss-Kruger")
                .path("id").asText();
        JsonNode version = importVersion(admin, projectId,
                PackageFixtures.singleLayer("L01", 9, true));

        createUser(admin, "pub-viewer", "Viewer@12345", "VIEWER");
        String viewer = login("pub-viewer", "Viewer@12345");
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId,
                        version.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", 1))))
                .andExpect(status().isForbidden());

        createUser(admin, "pub-editor", "Editor@12345", "EDITOR");
        String editor = login("pub-editor", "Editor@12345");
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", projectId,
                        version.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(editor))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", 1))))
                .andExpect(status().isForbidden());

        // 跨项目：用另一个项目的 URL 发布本项目版本 → 404
        String otherProject = createProject(admin, "publish-other", "Gauss-Kruger")
                .path("id").asText();
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/publish", otherProject,
                        version.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("expectedRevision", 0))))
                .andExpect(status().isNotFound());
    }

    // ------------------------------------------------------------------

    private JsonNode importVersion(String token, String projectId,
                                   PackageFixtures.SyntheticPackage pkg) throws Exception {
        MvcResult result = importPackage(token, projectId, pkg, null);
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
        return node.isNull() ? null : node.asText();
    }

    private JsonNode publish(String token, String projectId, String versionId, long revision)
            throws Exception {
        return move(token, projectId, versionId, revision, "publish");
    }

    private JsonNode rollback(String token, String projectId, String versionId, long revision)
            throws Exception {
        return move(token, projectId, versionId, revision, "rollback");
    }

    private JsonNode move(String token, String projectId, String versionId, long revision,
                          String action) throws Exception {
        MvcResult result = mockMvc.perform(post(
                        "/api/v1/projects/{p}/versions/{v}/" + action, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).path("data");
    }
}
