package com.geomine3d.infra.security;

import com.geomine3d.api.common.ApiError;
import com.geomine3d.api.common.TraceIdFilter;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 未认证请求统一返回 401 {code:AUTH_REQUIRED,...}，并带 traceId。
 * 过滤器链在 DispatcherServlet 之外，@RestControllerAdvice 捕获不到，所以在这里写响应。
 */
@Component
public class RestAuthenticationEntryPoint implements AuthenticationEntryPoint {

    private static final Logger log = LoggerFactory.getLogger(RestAuthenticationEntryPoint.class);

    private final ObjectMapper objectMapper;

    public RestAuthenticationEntryPoint(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public void commence(HttpServletRequest request, HttpServletResponse response,
                         AuthenticationException authException) throws IOException {
        String traceId = TraceIdFilter.currentTraceId();
        // 过滤器主动抛出的 BadCredentialsException 带具体原因（过期/签名/禁用）；
        // 未携带令牌时 Spring 抛 InsufficientAuthenticationException，统一给中文提示。
        String message = authException instanceof BadCredentialsException
                && authException.getMessage() != null && !authException.getMessage().isBlank()
                ? authException.getMessage()
                : "需要登录认证";
        log.warn("[{}] 401 {} {} - {}", traceId, request.getMethod(), request.getRequestURI(), message);

        response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        if (traceId != null) {
            response.setHeader(TraceIdFilter.TRACE_HEADER, traceId);
        }
        objectMapper.writeValue(response.getOutputStream(),
                new ApiError("AUTH_REQUIRED", message, List.of(), traceId));
    }
}
