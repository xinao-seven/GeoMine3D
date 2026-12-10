package com.geomine3d.task;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractWebTest;
import com.geomine3d.support.FakeModelingEngineConfiguration;
import com.geomine3d.support.FakeModelingEngineRunner;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * M03 建模任务 REST 契约测试（真实 MySQL + 假引擎，无事务）。
 *
 * <p>覆盖提交/列表/详情/SSE/重试/权限/去重、引擎失败诊断、成功导入为 READY
 * 版本与 engineProfile 回写。假引擎直接写合成包，不依赖本机 Docker。</p>
 */
@Import(FakeModelingEngineConfiguration.class)
class ModelingTaskApiTest extends AbstractWebTest {

    private static final Set<String> TERMINAL = Set.of("SUCCEEDED", "FAILED");

    @BeforeEach
    void resetFake() {
        FakeModelingEngineRunner.instance().reset();
    }

    @Test
    void submitRunsToSuccessImportsReadyVersionAndWritesEngineProfile() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-ok"), "Gauss-Kruger")
                .path("id").asText();
        byte[] terrain = "x,y,z\n37428000,4300100,1250\n".getBytes(StandardCharsets.UTF_8);

        MvcResult submitted = mockMvc.perform(submitBuilder(projectId, location(), strata())
                        .file(filePart("terrainSupportFile", "terrain_support.csv", terrain))
                        .param("paramsJson", "{\"pinchThreshold\":0.2,\"displayScale\":20}")
                        .param("label", "首采区建模")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isAccepted())
                .andReturn();
        assertThat(submitted.getResponse().getHeader(HttpHeaders.LOCATION)).isNotBlank();
        JsonNode job = json(submitted).path("data");
        assertThat(job.path("status").asText()).isIn("PENDING", "RUNNING");
        assertThat(job.path("attemptNo").asInt()).isEqualTo(1);
        String taskId = job.path("id").asText();

        JsonNode done = awaitTerminal(admin, projectId, taskId);
        assertThat(done.path("status").asText()).isEqualTo("SUCCEEDED");
        assertThat(done.path("stage").asText()).isEqualTo("SUCCEEDED");
        assertThat(done.path("progress").asInt()).isEqualTo(100);
        assertThat(done.path("versionId").asText()).isNotBlank();
        assertThat(done.path("importRunId").asText()).isNotBlank();
        assertThat(done.path("parameters").path("pinchThreshold").asDouble()).isEqualTo(0.2d);
        assertThat(done.path("engineProfile").path("imageId").asText())
                .isEqualTo("sha256:fake-engine");
        assertThat(done.path("engineProfile").path("parameters").path("gridSpacing").asDouble())
                .isEqualTo(200.0d);
        assertThat(done.path("engineProfile").path("supportSha256").path("terrain").asText())
                .isNotBlank();
        assertThat(done.path("engineProfile").path("thesisProfile").path("verified").asBoolean())
                .isTrue();
        assertThat(done.path("logSummary").asText()).contains("stdout");

        JsonNode version = getJson("/api/v1/projects/{p}/versions/{v}",
                admin, projectId, done.path("versionId").asText()).path("data");
        assertThat(version.path("state").asText()).isEqualTo("READY");
        assertThat(version.path("displayZScale").asDouble()).isEqualTo(20.0d);

        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        String profile = jdbcTemplate.queryForObject(
                "SELECT engine_profile FROM model_versions WHERE id = ?", String.class,
                Long.parseLong(done.path("versionId").asText()));
        assertThat(profile).contains("sha256:fake-engine").contains("fake-digest");

        JsonNode audit = getJson("/api/v1/projects/{p}/audit-events", admin, projectId)
                .path("data");
        assertThat(audit.toString()).contains("MODELING_TASK_SUBMIT")
                .contains("MODELING_TASK_FINISHED")
                .contains("PACKAGE_IMPORT");

        String events = events(admin, projectId, taskId);
        assertThat(events).contains("event:progress").contains("event:done")
                .contains("\"status\":\"SUCCEEDED\"");
    }

    @Test
    void invalidInputReturns422AndDoesNotCreateTask() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-bad"), "Gauss-Kruger")
                .path("id").asText();
        byte[] brokenLocation = "borehole_id,x,y\nJ001,37433100.36,4295134.08\n"
                .getBytes(StandardCharsets.UTF_8);

        MvcResult result = mockMvc.perform(
                        multipart("/api/v1/projects/{p}/modeling-tasks", projectId)
                                .file(filePart("locationFile", "location.csv", brokenLocation))
                                .file(filePart("strataFile", "strata.csv", strata()))
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isUnprocessableEntity())
                .andReturn();

        JsonNode body = json(result);
        assertThat(body.path("code").asText()).isEqualTo("MODELING_INPUT_INVALID");
        assertThat(body.path("details").toString()).contains("COLUMN_MISSING");
        assertThat(count("SELECT COUNT(*) FROM modeling_tasks WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void engineInputFailureIsPersistedAsInputInvalidAndNotRetryable() throws Exception {
        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.INPUT_FAILURE);
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-input-fail"), "Gauss-Kruger")
                .path("id").asText();

        String taskId = submit(admin, projectId).path("id").asText();
        JsonNode failed = awaitTerminal(admin, projectId, taskId);

        assertThat(failed.path("status").asText()).isEqualTo("FAILED");
        assertThat(failed.path("stage").asText()).isEqualTo("MODELING_FAILED");
        assertThat(failed.path("errorCode").asText()).isEqualTo("MODELING_INPUT_INVALID");
        assertThat(failed.path("retryable").asBoolean()).isFalse();
        assertThat(failed.path("diagnostics").path("engineCode").asText())
                .isEqualTo("INPUT_COLUMNS");
        assertThat(failed.path("diagnostics").path("stderrTail").asText())
                .contains("fake engine failure");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();

        mockMvc.perform(post("/api/v1/projects/{p}/modeling-tasks/{id}/retry", projectId, taskId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict());
    }

    @Test
    void importFailureKeepsImportingStageForAttribution() throws Exception {
        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.IMPORT_FAILURE);
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-import-fail"), "Gauss-Kruger")
                .path("id").asText();

        String taskId = submit(admin, projectId).path("id").asText();
        JsonNode failed = awaitTerminal(admin, projectId, taskId);

        assertThat(failed.path("status").asText()).isEqualTo("FAILED");
        // P2-7：失败发生在 W2 导入，阶段不能被改写成 FAILED/引擎建模。
        assertThat(failed.path("stage").asText()).isEqualTo("IMPORTING_FAILED");
        assertThat(failed.path("errorCode").asText()).isEqualTo("MODELING_ENGINE_FAILED");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void retryCreatesNewAttemptAndReusesInput() throws Exception {
        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.ENGINE_FAILURE);
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-retry"), "Gauss-Kruger")
                .path("id").asText();

        String firstId = submit(admin, projectId).path("id").asText();
        JsonNode failed = awaitTerminal(admin, projectId, firstId);
        assertThat(failed.path("status").asText()).isEqualTo("FAILED");
        assertThat(failed.path("errorCode").asText()).isEqualTo("MODELING_ENGINE_FAILED");
        assertThat(failed.path("retryable").asBoolean()).isTrue();

        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.SUCCESS);
        MvcResult retried = mockMvc.perform(
                        post("/api/v1/projects/{p}/modeling-tasks/{id}/retry", projectId, firstId)
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isAccepted())
                .andReturn();
        JsonNode retryJob = json(retried).path("data");
        assertThat(retryJob.path("id").asText()).isNotEqualTo(firstId);
        assertThat(retryJob.path("attemptNo").asInt()).isEqualTo(2);
        assertThat(retryJob.path("retryOf").asText()).isEqualTo(firstId);

        JsonNode done = awaitTerminal(admin, projectId, retryJob.path("id").asText());
        assertThat(done.path("status").asText()).isEqualTo("SUCCEEDED");
        assertThat(done.path("versionId").asText()).isNotBlank();
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
    }

    @Test
    void duplicateInFlightSubmissionReturnsSameTask() throws Exception {
        FakeModelingEngineRunner.instance().blockNext();
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-dedupe"), "Gauss-Kruger")
                .path("id").asText();

        String firstId = submit(admin, projectId).path("id").asText();
        awaitStatus(admin, projectId, firstId, "RUNNING");

        JsonNode second = submit(admin, projectId);
        assertThat(second.path("id").asText()).isEqualTo(firstId);

        FakeModelingEngineRunner.instance().release();
        JsonNode done = awaitTerminal(admin, projectId, firstId);
        assertThat(done.path("status").asText()).isEqualTo("SUCCEEDED");
        assertThat(FakeModelingEngineRunner.instance().runs()).isEqualTo(1);
    }

    @Test
    void viewerIsReadOnlyAndEditorCanSubmit() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-rbac"), "Gauss-Kruger")
                .path("id").asText();
        String editorName = unique("editor");
        String viewerName = unique("viewer");
        createUser(admin, editorName, "Password123", "EDITOR");
        createUser(admin, viewerName, "Password123", "VIEWER");
        String editor = login(editorName, "Password123");
        String viewer = login(viewerName, "Password123");

        assertThat(submit(editor, projectId).path("id").asText()).isNotBlank();

        mockMvc.perform(submitBuilder(projectId, location(), strata())
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/projects/{p}/modeling-tasks", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/projects/{p}/modeling-tasks/{id}/retry", projectId, 1)
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden());
    }

    @Test
    void listSupportsStatusFilterPagingAndRejectsUnknownStatus() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-list"), "Gauss-Kruger")
                .path("id").asText();
        String taskId = submit(admin, projectId).path("id").asText();
        awaitTerminal(admin, projectId, taskId);

        JsonNode page = getJson("/api/v1/projects/{p}/modeling-tasks?status=SUCCEEDED&page=1&pageSize=1",
                admin, projectId);
        assertThat(page.path("data")).hasSize(1);
        assertThat(page.path("meta").path("total").asInt()).isEqualTo(1);
        assertThat(page.path("data").get(0).path("id").asText()).isEqualTo(taskId);

        mockMvc.perform(get("/api/v1/projects/{p}/modeling-tasks?status=BOGUS", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void sseForUnknownTaskStreamsErrorEvent() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-sse-404"), "Gauss-Kruger")
                .path("id").asText();

        MvcResult result = mockMvc.perform(
                        get("/api/v1/projects/{p}/modeling-tasks/{id}/events", projectId, 999999)
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                                .accept(MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isOk())
                .andExpect(request().asyncStarted())
                .andReturn();
        result.getAsyncResult(20_000L);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("event:error");
    }

    @Test
    void sameInputAfterSuccessRunsAgainAndReusesContentAddressedVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-rerun"), "Gauss-Kruger")
                .path("id").asText();

        String firstId = submit(admin, projectId).path("id").asText();
        JsonNode first = awaitTerminal(admin, projectId, firstId);
        assertThat(first.path("status").asText()).isEqualTo("SUCCEEDED");
        String versionId = first.path("versionId").asText();
        assertThat(first.path("versionReused").asBoolean()).isFalse();
        assertThat(first.path("versionUrl").asText())
                .isEqualTo("/api/v1/projects/" + projectId + "/versions/" + versionId);
        assertThat(first.path("publishUrl").asText()).endsWith("/publish");
        assertThat(first.path("rollbackUrl").asText()).endsWith("/rollback");
        assertThat(first.path("auditUrl").asText()).endsWith("/" + firstId + "/audit");
        assertThat(first.path("sameInputSuccess").isMissingNode()).isTrue();

        // 成功终态后同一输入再次提交：允许重跑，并返回“已有同输入成功任务”的链接
        MvcResult secondSubmit = mockMvc.perform(submitBuilder(projectId, location(), strata())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isAccepted())
                .andReturn();
        JsonNode secondJob = json(secondSubmit).path("data");
        String secondId = secondJob.path("id").asText();
        assertThat(secondId).isNotEqualTo(firstId);
        assertThat(secondJob.path("sameInputSuccess").path("taskId").asText()).isEqualTo(firstId);
        assertThat(secondJob.path("sameInputSuccess").path("versionId").asText())
                .isEqualTo(versionId);
        assertThat(secondJob.path("sameInputSuccess").path("taskUrl").asText())
                .isEqualTo("/api/v1/projects/" + projectId + "/modeling-tasks/" + firstId);

        JsonNode second = awaitTerminal(admin, projectId, secondId);
        assertThat(second.path("status").asText()).isEqualTo("SUCCEEDED");
        // 假引擎产物逐字节一致 → 内容寻址复用同一 READY 版本，不重复建版本
        assertThat(second.path("versionId").asText()).isEqualTo(versionId);
        assertThat(second.path("versionReused").asBoolean()).isTrue();
        assertThat(second.path("sameInputSuccess").path("taskId").asText()).isEqualTo(firstId);
        assertThat(second.path("engineProfile").path("packageReused").asBoolean()).isTrue();
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(FakeModelingEngineRunner.instance().runs()).isEqualTo(2);
    }

    @Test
    void readyVersionFromModelingCanBePublishedAndRolledBackAndAuditChainIsComplete()
            throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-publish"), "Gauss-Kruger")
                .path("id").asText();
        String taskId = submit(admin, projectId).path("id").asText();
        JsonNode done = awaitTerminal(admin, projectId, taskId);
        String versionId = done.path("versionId").asText();
        assertThat(done.path("versionActive").asBoolean()).isFalse();
        assertThat(done.path("versionPublished").asBoolean()).isFalse();
        assertThat(done.path("projectRevision").asLong()).isEqualTo(revision(admin, projectId));

        // 发布权限沿用既有 PUBLISH：EDITOR 可发布建模产出的 READY 版本
        String editorName = unique("modeling-editor");
        createUser(admin, editorName, "Password123", "EDITOR");
        String editor = login(editorName, "Password123");
        publish(editor, projectId, versionId, revision(admin, projectId));

        JsonNode published = getJson("/api/v1/projects/{p}/modeling-tasks/{id}",
                admin, projectId, taskId).path("data");
        assertThat(published.path("versionActive").asBoolean()).isTrue();
        assertThat(published.path("versionPublished").asBoolean()).isTrue();

        // 再导入另一版本并发布，然后回滚到建模版本：任务审计链应包含发布与回滚
        MvcResult imported = importPackage(admin, projectId,
                PackageFixtures.twoLayers("manual-v2"), null);
        assertThat(imported.getResponse().getStatus()).isEqualTo(201);
        String secondVersionId = json(imported).path("data").path("version").path("id").asText();
        publish(admin, projectId, secondVersionId, revision(admin, projectId));
        rollback(admin, projectId, versionId, revision(admin, projectId));

        JsonNode chain = getJson("/api/v1/projects/{p}/modeling-tasks/{id}/audit",
                admin, projectId, taskId).path("data");
        List<String> actions = new ArrayList<>();
        long previousId = 0;
        for (JsonNode event : chain) {
            actions.add(event.path("action").asText());
            long eventId = event.path("id").asLong();
            assertThat(eventId).as("审计链按发生顺序返回").isGreaterThan(previousId);
            previousId = eventId;
        }
        assertThat(actions).contains("MODELING_TASK_SUBMIT", "MODELING_TASK_FINISHED",
                "PACKAGE_IMPORT", "VERSION_PUBLISH", "VERSION_ROLLBACK");
        assertThat(actions.get(0)).isEqualTo("MODELING_TASK_SUBMIT");
        // 发布与回滚都通过 modelVersionId 关联到任务产出的版本
        for (JsonNode event : chain) {
            String action = event.path("action").asText();
            if ("VERSION_PUBLISH".equals(action) || "VERSION_ROLLBACK".equals(action)) {
                assertThat(event.path("modelVersionId").asText()).isEqualTo(versionId);
            }
        }

        JsonNode detail = getJson("/api/v1/projects/{p}/modeling-tasks/{id}",
                admin, projectId, taskId).path("data");
        assertThat(detail.path("versionActive").asBoolean()).isTrue();
    }

    @Test
    void retryEntryIsExposedOnlyForRetryableTasks() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, unique("modeling-retry-entry"), "Gauss-Kruger")
                .path("id").asText();

        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.ENGINE_FAILURE);
        String retryableId = submit(admin, projectId).path("id").asText();
        JsonNode retryable = awaitTerminal(admin, projectId, retryableId);
        assertThat(retryable.path("retryable").asBoolean()).isTrue();
        assertThat(retryable.path("retryUrl").asText())
                .isEqualTo("/api/v1/projects/" + projectId + "/modeling-tasks/"
                        + retryableId + "/retry");

        // 整任务重试后的新尝试仍指向同一版本链；这里只验证入口字段与审计链可读
        JsonNode failedChain = getJson("/api/v1/projects/{p}/modeling-tasks/{id}/audit",
                admin, projectId, retryableId).path("data");
        assertThat(failedChain.toString()).contains("MODELING_TASK_SUBMIT")
                .contains("MODELING_TASK_FINISHED");

        FakeModelingEngineRunner.instance().enqueue(FakeModelingEngineRunner.Mode.INPUT_FAILURE);
        String nonRetryableId = submit(admin, projectId).path("id").asText();
        JsonNode nonRetryable = awaitTerminal(admin, projectId, nonRetryableId);
        assertThat(nonRetryable.path("retryable").asBoolean()).isFalse();
        assertThat(nonRetryable.path("retryUrl").isMissingNode()).isTrue();
    }

    // ------------------------------------------------------------------

    private MockMultipartHttpServletRequestBuilder submitBuilder(String projectId,
                                                                  byte[] location,
                                                                  byte[] strata) {
        return multipart("/api/v1/projects/{p}/modeling-tasks", projectId)
                .file(filePart("locationFile", "location.csv", location))
                .file(filePart("strataFile", "strata.csv", strata));
    }

    private JsonNode submit(String token, String projectId) throws Exception {
        MvcResult result = mockMvc.perform(submitBuilder(projectId, location(), strata())
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isAccepted())
                .andReturn();
        return json(result).path("data");
    }

    private long revision(String token, String projectId) throws Exception {
        return getJson("/api/v1/projects/{p}", token, projectId)
                .path("data").path("revision").asLong();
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

    private void rollback(String token, String projectId, String versionId, long revision)
            throws Exception {
        mockMvc.perform(post("/api/v1/projects/{p}/versions/{v}/rollback", projectId, versionId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("expectedRevision", revision))))
                .andExpect(status().isOk());
    }

    private JsonNode awaitTerminal(String token, String projectId, String taskId) throws Exception {
        long deadline = System.currentTimeMillis() + 30_000L;
        JsonNode data = null;
        while (System.currentTimeMillis() < deadline) {
            data = getJson("/api/v1/projects/{p}/modeling-tasks/{id}", token, projectId, taskId)
                    .path("data");
            if (TERMINAL.contains(data.path("status").asText())) {
                return data;
            }
            Thread.sleep(50L);
        }
        fail("建模任务未在 30 s 内进入终态：" + data);
        return data;
    }

    private void awaitStatus(String token, String projectId, String taskId, String expected)
            throws Exception {
        long deadline = System.currentTimeMillis() + 20_000L;
        JsonNode data = null;
        while (System.currentTimeMillis() < deadline) {
            data = getJson("/api/v1/projects/{p}/modeling-tasks/{id}", token, projectId, taskId)
                    .path("data");
            if (expected.equals(data.path("status").asText())) {
                return;
            }
            Thread.sleep(30L);
        }
        fail("建模任务未在 20 s 内进入状态 " + expected + "：" + data);
    }

    private String events(String token, String projectId, String taskId) throws Exception {
        MvcResult result = mockMvc.perform(
                        get("/api/v1/projects/{p}/modeling-tasks/{id}/events", projectId, taskId)
                                .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(request().asyncStarted())
                .andReturn();
        result.getAsyncResult(20_000L);
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private static byte[] location() throws Exception {
        return resource("modeling/valid/location.csv");
    }

    private static byte[] strata() throws Exception {
        return resource("modeling/valid/strata.csv");
    }

    private static byte[] resource(String path) throws Exception {
        try (InputStream in = new ClassPathResource(path).getInputStream()) {
            return in.readAllBytes();
        }
    }

    private static String unique(String prefix) {
        return prefix + "-" + UUID.randomUUID();
    }
}
