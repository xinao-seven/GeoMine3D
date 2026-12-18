package com.geomine3d.repository;


import com.geomine3d.entity.AuditEventDO;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.service.audit.AuditAction;
import com.geomine3d.service.audit.AuditEvent;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.port.AuditRepository;
import com.geomine3d.mapper.AuditEventMapper;
import org.springframework.stereotype.Repository;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** audit_events 仓储实现；detail JSON 由本层序列化。 */
@Repository
public class MybatisAuditRepository implements AuditRepository {

    private static final int MAX_LIMIT = 500;

    private final AuditEventMapper mapper;
    private final ObjectMapper objectMapper;

    public MybatisAuditRepository(AuditEventMapper mapper, ObjectMapper objectMapper) {
        this.mapper = mapper;
        this.objectMapper = objectMapper;
    }

    @Override
    public AuditEvent append(AuditEvent event) {
        AuditEventDO row = new AuditEventDO();
        row.setProjectId(event.projectId());
        row.setModelVersionId(event.modelVersionId());
        row.setActorId(event.actorId());
        row.setAction(event.action());
        row.setTraceId(event.traceId());
        row.setResult(event.result());
        row.setDetail(serialize(event.detail()));
        row.setCreatedAt(UtcTime.toDb(event.createdAt()));
        mapper.insert(row);
        return new AuditEvent(row.getId(), row.getProjectId(), row.getModelVersionId(),
                row.getActorId(), row.getAction(), row.getTraceId(), row.getResult(),
                event.detail(), event.createdAt());
    }

    @Override
    public List<AuditEvent> findByProjectId(long projectId, String action, int limit) {
        int bounded = Math.min(Math.max(limit, 1), MAX_LIMIT);
        LambdaQueryWrapper<AuditEventDO> query = Wrappers.<AuditEventDO>lambdaQuery()
                .eq(AuditEventDO::getProjectId, projectId)
                .orderByDesc(AuditEventDO::getId)
                .last("LIMIT " + bounded);
        if (action != null && !action.isBlank()) {
            query.eq(AuditEventDO::getAction, action);
        }
        return mapper.selectList(query).stream().map(this::toDomain).toList();
    }

    @Override
    public List<AuditEvent> findModelingTaskChain(long projectId, String traceId,
                                                  Long modelVersionId, int limit) {
        boolean hasTrace = traceId != null && !traceId.isBlank();
        if (!hasTrace && modelVersionId == null) {
            return List.of();
        }
        int bounded = Math.min(Math.max(limit, 1), MAX_LIMIT);
        LambdaQueryWrapper<AuditEventDO> query = Wrappers.<AuditEventDO>lambdaQuery()
                .eq(AuditEventDO::getProjectId, projectId)
                .in(AuditEventDO::getAction, AuditAction.MODELING_TASK_CHAIN);
        if (hasTrace && modelVersionId != null) {
            // 提交/终态/导入走 traceId；发布/回滚走版本，二者取并集
            query.and(wrapper -> wrapper.eq(AuditEventDO::getTraceId, traceId)
                    .or()
                    .eq(AuditEventDO::getModelVersionId, modelVersionId));
        } else if (hasTrace) {
            query.eq(AuditEventDO::getTraceId, traceId);
        } else {
            query.eq(AuditEventDO::getModelVersionId, modelVersionId);
        }
        return mapper.selectList(query
                        .orderByAsc(AuditEventDO::getId)
                        .last("LIMIT " + bounded))
                .stream().map(this::toDomain).toList();
    }

    private String serialize(Map<String, Object> detail) {
        try {
            return objectMapper.writeValueAsString(detail);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "序列化审计详情失败：" + e.getMessage());
        }
    }

    private Map<String, Object> deserialize(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json,
                    new TypeReference<LinkedHashMap<String, Object>>() {
                    });
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "解析审计详情失败：" + e.getMessage());
        }
    }

    private AuditEvent toDomain(AuditEventDO row) {
        return new AuditEvent(row.getId(), row.getProjectId(), row.getModelVersionId(),
                row.getActorId(), row.getAction(), row.getTraceId(), row.getResult(),
                deserialize(row.getDetail()), UtcTime.toInstant(row.getCreatedAt()));
    }
}
