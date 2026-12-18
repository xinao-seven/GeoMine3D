package com.geomine3d.controller;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MvcResult;

import java.util.LinkedHashSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W7-01 OpenAPI 完整性：确认所有业务路径（含 W6 书签）都出现在 /v3/api-docs，
 * 且每个操作都带统一错误信封与 X-Trace-Id 响应头说明。
 */
class OpenApiDocumentationTest extends AbstractApiTest {

    /** W1–W6 已交付的业务路径全集；新增接口时必须同步补入，否则本测试失败。 */
    private static final Set<String> EXPECTED_PATHS = new LinkedHashSet<>(Set.of(
            "/api/v1/auth/login",
            "/api/v1/auth/me",
            "/api/v1/users",
            "/api/v1/users/{id}",
            "/api/v1/projects",
            "/api/v1/projects/{projectId}",
            "/api/v1/projects/{projectId}/versions",
            "/api/v1/projects/{projectId}/versions/{versionId}",
            "/api/v1/projects/{projectId}/versions/{versionId}/assets",
            "/api/v1/projects/{projectId}/versions/{versionId}/assets/{assetId}",
            "/api/v1/projects/{projectId}/versions/{versionId}/assets/{assetId}/file",
            "/api/v1/projects/{projectId}/package-imports",
            "/api/v1/projects/{projectId}/package-imports/async",
            "/api/v1/projects/{projectId}/package-imports/{importRunId}",
            "/api/v1/projects/{projectId}/package-imports/{importRunId}/events",
            "/api/v1/projects/{projectId}/versions/{versionId}/publish",
            "/api/v1/projects/{projectId}/versions/{versionId}/rollback",
            "/api/v1/projects/{projectId}/version-publications",
            "/api/v1/projects/{projectId}/versions/{versionId}/boreholes",
            "/api/v1/projects/{projectId}/audit-events",
            "/api/v1/projects/{projectId}/modeling-tasks",
            "/api/v1/projects/{projectId}/modeling-tasks/{taskId}",
            "/api/v1/projects/{projectId}/modeling-tasks/{taskId}/retry",
            "/api/v1/projects/{projectId}/modeling-tasks/{taskId}/events",
            "/api/v1/projects/{projectId}/modeling-tasks/{taskId}/audit",
            "/api/v1/projects/{projectId}/analysis/section",
            "/api/v1/projects/{projectId}/analysis/section-boreholes",
            "/api/v1/projects/{projectId}/analysis/virtual-borehole",
            "/api/v1/projects/{projectId}/section-bookmarks",
            "/api/v1/projects/{projectId}/section-bookmarks/{bookmarkId}",
            "/api/v1/projects/{projectId}/versions/{versionId}/visual-preferences/me"
    ));

    @Test
    void allBusinessPathsAndErrorContractAreDocumented() throws Exception {
        MvcResult result = mockMvc.perform(get("/v3/api-docs"))
                .andExpect(status().isOk()).andReturn();
        JsonNode document = json(result);

        assertThat(document.path("info").path("version").asText()).isEqualTo("W7");

        Set<String> actualPaths = new LinkedHashSet<>();
        document.path("paths").fieldNames().forEachRemaining(actualPaths::add);
        assertThat(actualPaths).as("OpenAPI documented paths")
                .containsAll(EXPECTED_PATHS);

        // 每条路径至少有一个操作，且每个操作都有统一错误响应。
        for (String path : EXPECTED_PATHS) {
            JsonNode operations = document.path("paths").path(path);
            assertThat(operations.isObject()).as("path %s", path).isTrue();
            assertThat(operations.size()).as("operations of %s", path).isGreaterThan(0);
            operations.fields().forEachRemaining(entry -> {
                JsonNode responses = entry.getValue().path("responses");
                for (String code : new String[]{"400", "401", "403", "404", "409", "422", "500"}) {
                    assertThat(responses.has(code))
                            .as("%s %s should document HTTP %s", entry.getKey().toUpperCase(), path, code)
                            .isTrue();
                    assertThat(responses.path(code).path("content")
                            .path("application/json").path("schema").path("$ref").asText())
                            .as("%s %s %s error schema", entry.getKey().toUpperCase(), path, code)
                            .isEqualTo("#/components/schemas/ApiError");
                    assertThat(responses.path(code).path("headers").has("X-Trace-Id"))
                            .as("%s %s %s X-Trace-Id header", entry.getKey().toUpperCase(), path, code)
                            .isTrue();
                }
            });
        }

        JsonNode apiError = document.path("components").path("schemas").path("ApiError");
        Set<String> required = new LinkedHashSet<>();
        apiError.path("required").forEach(node -> required.add(node.asText()));
        assertThat(required).containsExactlyInAnyOrder("code", "message", "details", "traceId");
        Set<String> errorProperties = new LinkedHashSet<>();
        apiError.path("properties").fieldNames().forEachRemaining(errorProperties::add);
        assertThat(errorProperties)
                .containsExactlyInAnyOrder("code", "message", "details", "traceId");
        assertThat(apiError.path("properties").path("details").path("items").path("$ref").asText())
                .isEqualTo("#/components/schemas/ErrorDetail");
        JsonNode errorDetail = document.path("components").path("schemas").path("ErrorDetail");
        Set<String> detailProperties = new LinkedHashSet<>();
        errorDetail.path("properties").fieldNames().forEachRemaining(detailProperties::add);
        assertThat(detailProperties).containsExactlyInAnyOrder(
                "objectCode", "field", "path", "expected", "actual", "reason");
    }
}
