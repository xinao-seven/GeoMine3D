package com.geomine3d.domain.port;

import com.geomine3d.domain.audit.AuditEvent;

import java.util.List;

/** 审计事件仓储端口。 */
public interface AuditRepository {

    AuditEvent append(AuditEvent event);

    /** 按项目查询；action 为空表示不过滤。结果按时间倒序。 */
    List<AuditEvent> findByProjectId(long projectId, String action, int limit);
}
