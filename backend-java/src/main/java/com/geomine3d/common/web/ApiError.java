package com.geomine3d.common.web;

import java.util.List;

/**
 * 统一错误响应：{@code {code, message, details, traceId}}。
 * 响应头同时返回 {@code X-Trace-Id}，与日志中的 traceId 一致。
 */
public record ApiError(String code, String message, List<ErrorDetail> details, String traceId) {

    public ApiError {
        details = details == null ? List.of() : List.copyOf(details);
    }
}
