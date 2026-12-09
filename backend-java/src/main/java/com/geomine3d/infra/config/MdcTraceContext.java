package com.geomine3d.infra.config;

import com.geomine3d.domain.port.TraceContext;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;

/** 基于 SLF4J MDC 的 traceId 实现，与 {@code TraceIdFilter} 写入的键一致。 */
@Component
public class MdcTraceContext implements TraceContext {

    private static final String MDC_KEY = "traceId";

    @Override
    public String currentTraceId() {
        return MDC.get(MDC_KEY);
    }
}
