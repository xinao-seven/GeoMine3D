package com.geomine3d.controller.audit.dto;

import com.geomine3d.service.audit.AuditEvent;

import java.time.Instant;
import java.util.Map;

/** 审计事件视图；detail 保留导入/发布/回滚的可核验上下文。 */
public record AuditEventView(
        String id,
        String projectId,
        String modelVersionId,
        String actorId,
        String action,
        String traceId,
        String result,
        Map<String, Object> detail,
        Instant createdAt
) {
    public static AuditEventView from(AuditEvent event) {
        return new AuditEventView(
                Long.toString(event.id()),
                Long.toString(event.projectId()),
                event.modelVersionId() == null ? null : Long.toString(event.modelVersionId()),
                Long.toString(event.actorId()),
                event.action(),
                event.traceId(),
                event.result(),
                event.detail(),
                event.createdAt());
    }
}
