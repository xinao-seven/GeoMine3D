package com.geomine3d.domain.port;

import com.geomine3d.domain.audit.AuditEvent;

import java.util.List;

/** 审计事件仓储端口。 */
public interface AuditRepository {

    AuditEvent append(AuditEvent event);

    /** 按项目查询；action 为空表示不过滤。结果按时间倒序。 */
    List<AuditEvent> findByProjectId(long projectId, String action, int limit);

    /**
     * 建模任务审计链（M05）：按 traceId 关联提交→终态→导入，按 modelVersionId
     * 关联发布/回滚。结果按 id 升序，即事件发生顺序。
     *
     * <p>traceId 与 modelVersionId 至少提供一个；都为空时返回空列表。</p>
     */
    List<AuditEvent> findModelingTaskChain(long projectId, String traceId, Long modelVersionId,
                                           int limit);
}
