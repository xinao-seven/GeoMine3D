package com.geomine3d.project;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** W1-04 验收：项目 CRUD、快照版本、修订号并发、归档与跨项目 404。 */
class ProjectApiTest extends AbstractApiTest {

    @Test
    void createReadListAndPatchWithRevision() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "P1", "EPSG:4545");
        String projectId = project.path("id").asText();
        assertThat(project.path("revision").asLong()).isZero();

        mockMvc.perform(get("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.meta.page").value(1))
                .andExpect(jsonPath("$.meta.pageSize").value(20))
                .andExpect(jsonPath("$.meta.total").isNumber())
                .andExpect(jsonPath("$.data[0].id").isString());

        mockMvc.perform(get("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("P1"))
                .andExpect(jsonPath("$.data.crsKey").value("EPSG:4545"));

        mockMvc.perform(patch("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"P1-renamed\",\"expectedRevision\":0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("P1-renamed"))
                .andExpect(jsonPath("$.data.revision").value(1));
    }

    @Test
    void staleRevisionReturnsConflict() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "P2", "EPSG:4545");
        String projectId = project.path("id").asText();

        mockMvc.perform(patch("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"P2-a\",\"expectedRevision\":0}"))
                .andExpect(status().isOk());

        mockMvc.perform(patch("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"P2-b\",\"expectedRevision\":0}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("REVISION_CONFLICT"));
    }

    @Test
    void archiveHidesProjectFromDefaultListAndBlocksWrites() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "P3", "EPSG:4545");
        String projectId = project.path("id").asText();

        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));

        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header("If-Match", "\"0\""))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.archivedAt").isString());

        JsonNode defaultList = json(mockMvc.perform(get("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn());
        assertThat(defaultList.path("data").findValuesAsText("id")).doesNotContain(projectId);

        JsonNode archivedList = json(mockMvc.perform(get("/api/v1/projects")
                        .param("includeArchived", "true")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk()).andReturn());
        assertThat(archivedList.path("data").findValuesAsText("id")).contains(projectId);

        mockMvc.perform(post("/api/v1/projects/{p}/versions", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"label\":\"blocked\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROJECT_ARCHIVED"));

        mockMvc.perform(patch("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"blocked\",\"expectedRevision\":1}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROJECT_ARCHIVED"));
    }

    @Test
    void invalidCreatePayloadReturnsFieldDetails() throws Exception {
        String admin = adminToken();

        mockMvc.perform(post("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "name", " ", "crsKey", ""))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.details").isArray())
                .andExpect(jsonPath("$.details[0].field").isString())
                .andExpect(jsonPath("$.traceId").isString());
    }

    @Test
    void draftVersionsAreNumberedAndProjectRevisionAdvances() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "P4", "EPSG:4545");
        String projectId = project.path("id").asText();

        JsonNode first = createVersion(admin, Long.parseLong(projectId), "draft-1");
        assertThat(first.path("versionNo").asLong()).isEqualTo(1);
        assertThat(first.path("state").asText()).isEqualTo("DRAFT");
        assertThat(first.path("crsKey").asText()).isEqualTo("EPSG:4545");
        assertThat(first.path("displayZScale").asDouble()).isEqualTo(1.0d);
        assertThat(first.has("originM")).isFalse();
        assertThat(first.has("catalogSha256")).isFalse();

        JsonNode second = createVersion(admin, Long.parseLong(projectId), "draft-2");
        assertThat(second.path("versionNo").asLong()).isEqualTo(2);

        MvcResult list = mockMvc.perform(get("/api/v1/projects/{p}/versions", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode versions = json(list).path("data");
        assertThat(versions.size()).isEqualTo(2);
        assertThat(versions.get(0).path("versionNo").asLong()).isEqualTo(2);

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}", projectId,
                        first.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.label").value("draft-1"));

        JsonNode refreshed = getJson("/api/v1/projects/{p}", admin, projectId);
        assertThat(refreshed.path("data").path("revision").asLong()).isEqualTo(2);
    }

    @Test
    void versionFromAnotherProjectIsNotFound() throws Exception {
        String admin = adminToken();
        JsonNode projectA = createProject(admin, "P5-A", "EPSG:4545");
        JsonNode projectB = createProject(admin, "P5-B", "EPSG:4545");
        JsonNode versionA = createVersion(admin, Long.parseLong(projectA.path("id").asText()), "a1");

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}",
                        projectB.path("id").asText(), versionA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        projectB.path("id").asText(), versionA.path("id").asText())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 1, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", "r".getBytes()))
                        .file(filePart("shellGlb", "s.glb", "s".getBytes()))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    /** W2 业主裁决：EDITOR 不能再归档项目，只有 ADMIN 有 PROJECT_ARCHIVE。 */
    @Test
    void editorCannotArchiveProject() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "P6-archive", "EPSG:4545");
        String projectId = project.path("id").asText();
        createUser(admin, "archive-editor", "Editor@12345", "EDITOR");
        String editor = login("archive-editor", "Editor@12345");

        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(editor))
                        .header("If-Match", "\"0\""))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));

        // 项目仍可被 ADMIN 归档
        mockMvc.perform(delete("/api/v1/projects/{p}", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header("If-Match", "\"0\""))
                .andExpect(status().isNoContent());
    }
}
