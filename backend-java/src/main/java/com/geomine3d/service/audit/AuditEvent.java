package com.geomine3d.service.audit;

import java.time.Instant;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 审计事件（{@code audit_events}）。
 *
 * <p>导入、发布、回滚都会写一条；成功事件与业务变更同事务提交，失败事件在回滚后
 * 单独持久化。{@code traceId} 与 HTTP 响应头/日志使用同一个 ID，便于核验。</p>
 */
public record AuditEvent(
        long id,
        long projectId,
        Long modelVersionId,
        long actorId,
        String action,
        String traceId,
        String result,
        Map<String, Object> detail,
        Instant createdAt
) {
    public AuditEvent {
        // 履历 detail 允许 null（例如首次发布没有 fromVersionId），不能用 Map.copyOf
        detail = detail == null
                ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(detail));
    }

    public static final String SUCCESS = "SUCCESS";
    public static final String FAILED = "FAILED";
}
