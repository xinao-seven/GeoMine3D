package com.geomine3d.infra.config;

import com.geomine3d.domain.port.TraceContext;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * 基于 SLF4J MDC 的 traceId 实现，与 {@code TraceIdFilter} 写入的键一致。
 *
 * <p>服务级调用（例如并发测试直接调用 domain 用例）没有 HTTP 过滤器，
 * 此时生成一个新的 32 位 traceId，保证 {@code import_runs.trace_id} /
 * {@code audit_events.trace_id} 的 NOT NULL 约束始终满足。</p>
 */
@Component
public class MdcTraceContext implements TraceContext {

    private static final String MDC_KEY = "traceId";

    @Override
    public String currentTraceId() {
        String traceId = MDC.get(MDC_KEY);
        return traceId != null && !traceId.isBlank()
                ? traceId
                : UUID.randomUUID().toString().replace("-", "");
    }
}
