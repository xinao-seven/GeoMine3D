package com.geomine3d.trace;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.api.common.TraceIdFilter;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.RequestBuilder;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

/**
 * traceId 响应头唯一性回归：401/400/403/404 都必须只有一个 X-Trace-Id，
 * 且与响应体 traceId、日志 MDC 中的值完全一致。
 *
 * <p>曾出现的缺陷：全局过滤器已 {@code setHeader}，错误响应又通过
 * {@code ResponseEntity} 再写一次同名头，Servlet 容器按 add 语义合并成两个头。
 * 本测试对四类错误逐一断言头集合大小，防止回退。</p>
 */
@ExtendWith(OutputCaptureExtension.class)
class TraceIdHeaderApiTest extends AbstractApiTest {

    @Test
    void unauthorizedHasSingleTraceHeader(CapturedOutput output) throws Exception {
        assertSingleTraceHeader("trace-401-0001",
                get("/api/v1/projects").header(TraceIdFilter.TRACE_HEADER, "trace-401-0001"),
                output);
    }

    @Test
    void badRequestHasSingleTraceHeader(CapturedOutput output) throws Exception {
        String admin = adminToken();
        assertSingleTraceHeader("trace-400-0001",
                post("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header(TraceIdFilter.TRACE_HEADER, "trace-400-0001")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"description\":\"缺少 name\"}"),
                output);
    }

    @Test
    void forbiddenHasSingleTraceHeader(CapturedOutput output) throws Exception {
        String admin = adminToken();
        createUser(admin, "trace-viewer", "Viewer@12345", "VIEWER");
        String viewer = login("trace-viewer", "Viewer@12345");
        assertSingleTraceHeader("trace-403-0001",
                post("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer))
                        .header(TraceIdFilter.TRACE_HEADER, "trace-403-0001")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("name", "x", "crsKey", "Gauss-Kruger"))),
                output);
    }

    @Test
    void notFoundHasSingleTraceHeader(CapturedOutput output) throws Exception {
        String admin = adminToken();
        assertSingleTraceHeader("trace-404-0001",
                get("/api/v1/projects/999999")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin))
                        .header(TraceIdFilter.TRACE_HEADER, "trace-404-0001"),
                output);
    }

    private void assertSingleTraceHeader(String traceId, RequestBuilder request, CapturedOutput output)
            throws Exception {
        MvcResult result = mockMvc.perform(request).andReturn();
        List<String> headers = result.getResponse().getHeaders(TraceIdFilter.TRACE_HEADER);
        assertThat(headers)
                .as("X-Trace-Id 响应头必须恰好一个")
                .containsExactly(traceId);
        JsonNode body = json(result);
        assertThat(body.path("traceId").asText())
                .as("响应体 traceId 与响应头一致")
                .isEqualTo(traceId);
        // 客户端传入的合法 traceId 被过滤器写入 MDC，错误日志必须带同一个值。
        assertThat(output.getOut())
                .as("错误日志 MDC 使用同一 traceId")
                .contains("[" + traceId + "]");
    }
}
