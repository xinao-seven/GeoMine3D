package com.geomine3d.domain.port;

/**
 * 当前请求的 traceId 端口。
 *
 * <p>domain 不直接依赖 SLF4J/MDC；infra 提供基于 {@code MDC} 的实现，
 * 使审计、导入运行记录与 HTTP 响应头 {@code X-Trace-Id} 使用同一个 ID。</p>
 */
public interface TraceContext {

    String currentTraceId();
}
