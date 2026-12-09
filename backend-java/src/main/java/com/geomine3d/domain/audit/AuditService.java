package com.geomine3d.domain.audit;

import com.geomine3d.domain.port.AuditRepository;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * 审计用例（W2-04）。
 *
 * <p>成功审计由导入/发布/回滚用例在同一事务内调用，保证“业务变更成功 ⇔ 审计存在”；
 * 失败审计在回滚后由调用方用独立事务写入，且异常不得覆盖原始业务错误（Q07：审计不作为闸门）。</p>
 */
@Service
public class AuditService {

    private final AuditRepository auditRepository;
    private final Clock clock;

    public AuditService(AuditRepository auditRepository, Clock clock) {
        this.auditRepository = auditRepository;
        this.clock = clock;
    }

    public AuditEvent recordSuccess(long projectId, Long modelVersionId, long actorId,
                                    String action, String traceId, Map<String, Object> detail) {
        return append(projectId, modelVersionId, actorId, action, traceId,
                AuditEvent.SUCCESS, detail);
    }

    public AuditEvent recordFailure(long projectId, Long modelVersionId, long actorId,
                                    String action, String traceId, Map<String, Object> detail) {
        return append(projectId, modelVersionId, actorId, action, traceId,
                AuditEvent.FAILED, detail);
    }

    /** 按项目查询审计；action 为空表示全部动作。 */
    public List<AuditEvent> list(long projectId, String action, int limit) {
        return auditRepository.findByProjectId(projectId, action, limit);
    }

    private AuditEvent append(long projectId, Long modelVersionId, long actorId, String action,
                              String traceId, String result, Map<String, Object> detail) {
        return auditRepository.append(new AuditEvent(0L, projectId, modelVersionId, actorId,
                action, traceId, result, detail, Instant.now(clock)));
    }
}
