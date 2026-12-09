package com.geomine3d.audit;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.api.common.TraceIdFilter;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W2-04 验收：导入/发布/回滚写审计，可按项目与 action 查询，traceId 与响应头一致；
 * 失败导入也留下 FAILED 记录，但审计本身不阻断业务（Q07）。
 */
class AuditApiTest extends AbstractApiTest {

    @Test
    void recordsImportPublishRollbackWithTraceId() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "audit-basic", "Gauss-Kruger")
                .path("id").asText();

        MvcResult firstImport = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 1, true), null);
        assertThat(firstImport.getResponse().getStatus()).isEqualTo(201);
        String importTraceId = firstImport.getResponse().getHeader(TraceIdFilter.TRACE_HEADER);
        assertThat(importTraceId).isNotBlank();
        JsonNode v1 = json(firstImport).path("data").path("version");

        MvcResult secondImport = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 7, true), null);
        assertThat(secondImport.getResponse().getStatus()).isEqualTo(201);
        JsonNode v2 = json(secondImport).path("data").path("version");

        long revision = getJson("/api/v1/projects/{p}", admin, projectId)
                .path("data").path("revision").asLong();
        assertThat(revision).isEqualTo(2);
        move(admin, projectId, v1.path("id").asText(), revision, "publish");
        move(admin, projectId, v2.path("id").asText(), revision + 1, "publish");
        // 回滚到曾发布过的 v1
        move(admin, projectId, v1.path("id").asText(), revision + 2, "rollback");

        JsonNode events = getJson("/api/v1/projects/{p}/audit-events", admin, projectId)
                .path("data");
        assertThat(events).hasSize(5);
        assertThat(events.get(0).path("action").asText()).isEqualTo("VERSION_ROLLBACK");
        assertThat(events.get(1).path("action").asText()).isEqualTo("VERSION_PUBLISH");
        assertThat(events.get(2).path("action").asText()).isEqualTo("VERSION_PUBLISH");
        assertThat(events.get(3).path("action").asText()).isEqualTo("PACKAGE_IMPORT");
        assertThat(events.get(4).path("action").asText()).isEqualTo("PACKAGE_IMPORT");

        JsonNode firstImportEvent = findImport(events, v1.path("packageManifestSha256").asText());
        assertThat(firstImportEvent.path("traceId").asText()).isEqualTo(importTraceId);
        assertThat(firstImportEvent.path("result").asText()).isEqualTo("SUCCESS");
        assertThat(firstImportEvent.path("detail").path("assetCount").asInt()).isEqualTo(1);
        assertThat(firstImportEvent.path("detail").path("holeCount").asInt()).isZero();

        JsonNode publishes = getJson(
                "/api/v1/projects/{p}/audit-events?action=VERSION_PUBLISH", admin, projectId)
                .path("data");
        assertThat(publishes).hasSize(2);
        boolean sawFirstPublish = false;
        for (JsonNode publish : publishes) {
            JsonNode from = publish.path("detail").path("fromVersionId");
            if (from.isNull() || from.isMissingNode()) {
                sawFirstPublish = true;
                assertThat(publish.path("detail").path("projectRevision").asLong())
                        .isEqualTo(revision + 1);
            }
        }
        assertThat(sawFirstPublish).isTrue();
    }

    @Test
    void failedImportLeavesFailedAuditButNoVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "audit-failure", "Gauss-Kruger")
                .path("id").asText();

        MvcResult failed = importPackage(admin, projectId,
                PackageFixtures.missingShell(PackageFixtures.singleLayer("L01", 2, true)), null);
        assertThat(failed.getResponse().getStatus()).isEqualTo(422);

        JsonNode events = getJson(
                "/api/v1/projects/{p}/audit-events?action=PACKAGE_IMPORT", admin, projectId)
                .path("data");
        assertThat(events).hasSize(1);
        assertThat(events.get(0).path("result").asText()).isEqualTo("FAILED");
        assertThat(events.get(0).path("detail").path("errorCount").asInt()).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
        assertThat(count("SELECT COUNT(*) FROM import_runs WHERE project_id = ? AND `status` = 'FAILED'",
                projectId)).isEqualTo(1);
    }

    private static JsonNode findImport(JsonNode events, String packageManifestSha256) {
        for (JsonNode event : events) {
            if ("PACKAGE_IMPORT".equals(event.path("action").asText())
                    && packageManifestSha256.equals(
                    event.path("detail").path("packageManifestSha256").asText())) {
                return event;
            }
        }
        throw new AssertionError("未找到 packageManifestSha256=" + packageManifestSha256
                + " 的导入审计");
    }

    private void move(String token, String projectId, String versionId, long revision,
                      String action) throws Exception {
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/" + action, projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());
    }
}
