package com.geomine3d.task;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractWebTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.nio.charset.StandardCharsets;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W7-02 异步导入 + SSE 端到端（真实 MySQL，无测试事务）。
 *
 * <p>任务在执行线程里读写数据库，因此本类继承无事务基类。SSE 用 MockMvc 的
 * 异步请求读取完整事件流，验证终态事件与断线重连语义（任务已终态时立即收到终态）。</p>
 */
class ImportJobApiTest extends AbstractWebTest {

    @Test
    void asyncImportRunsToSuccessAndSseStreamsTerminalEvent() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "async-import-ok", "Gauss-Kruger")
                .path("id").asText();

        MvcResult submit = submitAsync(admin, projectId, PackageFixtures.twoLayers("async-ok"));
        assertThat(submit.getResponse().getStatus()).isEqualTo(202);
        JsonNode job = json(submit).path("data");
        assertThat(job.path("status").asText()).isEqualTo("PENDING");
        assertThat(job.path("progress").asInt()).isZero();
        assertThat(job.path("stage").asText()).isEqualTo("QUEUED");
        String jobId = job.path("id").asText();

        JsonNode terminal = awaitTerminal(admin, projectId, jobId);
        assertThat(terminal.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(terminal.path("progress").asInt()).isEqualTo(100);
        assertThat(terminal.path("stage").asText()).isEqualTo("SUCCESS");
        assertThat(terminal.path("version").path("state").asText()).isEqualTo("READY");
        assertThat(terminal.path("version").path("id").asText()).isNotBlank();

        // 任务结束后再连接 SSE：应立刻收到当前状态与终态事件。
        String events = events(admin, projectId, jobId);
        assertThat(events).contains("event:progress");
        assertThat(events).contains("event:done");
        assertThat(events).contains("\"status\":\"SUCCESS\"");
    }

    @Test
    void asyncImportFailureIsPersistedAndStreamed() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "async-import-bad", "Gauss-Kruger")
                .path("id").asText();

        PackageFixtures.SyntheticPackage broken = PackageFixtures.missingShell(
                PackageFixtures.twoLayers("async-bad"));
        MvcResult submit = submitAsync(admin, projectId, broken);
        assertThat(submit.getResponse().getStatus()).isEqualTo(202);
        String jobId = json(submit).path("data").path("id").asText();

        JsonNode terminal = awaitTerminal(admin, projectId, jobId);
        assertThat(terminal.path("status").asText()).isEqualTo("FAILED");
        assertThat(terminal.path("stage").asText()).isEqualTo("FAILED");
        assertThat(terminal.path("errors").toString()).contains("MISSING_FILE");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();

        String events = events(admin, projectId, jobId);
        assertThat(events).contains("event:failed");
        assertThat(events).contains("\"status\":\"FAILED\"");
    }

    @Test
    void sseForUnknownOrForeignJobStreamsErrorEvent() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "async-import-404", "Gauss-Kruger")
                .path("id").asText();

        // EventSource 只接受 text/event-stream；此时不能期望 JSON 404（会协商失败），
        // 契约是 200 事件流 + event:error，随后关闭。
        MvcResult result = mockMvc.perform(
                        get("/api/v1/projects/{p}/package-imports/{id}/events", projectId, 999999)
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                                .accept(org.springframework.http.MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isOk())
                .andExpect(request().asyncStarted())
                .andReturn();
        result.getAsyncResult(20_000L);
        assertThat(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("event:error");
    }

    // ------------------------------------------------------------------

    private MvcResult submitAsync(String admin, String projectId,
                                  PackageFixtures.SyntheticPackage pkg) throws Exception {
        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports/async", projectId);
        for (MockMultipartFile file : pkg.multipartFiles()) {
            builder.file(file);
        }
        builder.param("label", "异步导入");
        return mockMvc.perform(builder.header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andReturn();
    }

    /** 轮询详情直到终态；异步执行器通常在数十毫秒内完成。 */
    private JsonNode awaitTerminal(String admin, String projectId, String jobId) throws Exception {
        Set<String> terminal = Set.of("SUCCESS", "FAILED", "CANCELED");
        long deadline = System.currentTimeMillis() + 30_000L;
        JsonNode data = null;
        while (System.currentTimeMillis() < deadline) {
            data = getJson("/api/v1/projects/{p}/package-imports/{id}", admin, projectId, jobId)
                    .path("data");
            if (terminal.contains(data.path("status").asText())) {
                return data;
            }
            Thread.sleep(50L);
        }
        fail("异步导入未在 30 s 内进入终态：" + data);
        return data;
    }

    private String events(String admin, String projectId, String jobId) throws Exception {
        MvcResult result = mockMvc.perform(
                        get("/api/v1/projects/{p}/package-imports/{id}/events", projectId, jobId)
                                .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(request().asyncStarted())
                .andReturn();
        result.getAsyncResult(20_000L);
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }
}
