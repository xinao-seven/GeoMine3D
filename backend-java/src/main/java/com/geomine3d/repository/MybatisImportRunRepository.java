package com.geomine3d.repository;


import com.geomine3d.entity.ImportRunDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.packageimport.ImportRun;
import com.geomine3d.service.packageimport.ImportStatus;
import com.geomine3d.port.ImportRunRepository;
import com.geomine3d.mapper.ImportRunMapper;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * import_runs 仓储实现。
 *
 * <p>diagnostics JSON 由本层序列化/反序列化，domain 只看到 warnings/errors
 * 与进度快照，不依赖 Jackson 或数据库列格式。W7-02 的 CAS 认领、进度写回
 * 和终态更新全部通过带状态条件的 UPDATE 完成，避免“先查后写”的竞态。</p>
 */
@Repository
public class MybatisImportRunRepository implements ImportRunRepository {

    private final ImportRunMapper mapper;
    private final ObjectMapper objectMapper;

    public MybatisImportRunRepository(ImportRunMapper mapper, ObjectMapper objectMapper) {
        this.mapper = mapper;
        this.objectMapper = objectMapper;
    }

    @Override
    public ImportRun insertSuccess(long projectId, long modelVersionId, long actorId,
                                   String traceId, List<String> warnings, Instant now) {
        return insert(projectId, modelVersionId, actorId, traceId, ImportStatus.SUCCESS,
                warnings, List.of(), 100, "SUCCESS", now);
    }

    @Override
    public ImportRun insertFailure(long projectId, Long modelVersionId, long actorId,
                                   String traceId, List<FieldIssue> errors, Instant now) {
        return insert(projectId, modelVersionId, actorId, traceId, ImportStatus.FAILED,
                List.of(), errors, null, "FAILED", now);
    }

    @Override
    public ImportRun insertPending(long projectId, long actorId, String traceId, Instant now) {
        return insert(projectId, null, actorId, traceId, ImportStatus.PENDING,
                List.of(), List.of(), 0, "QUEUED", now);
    }

    @Override
    public Optional<ImportRun> findByProjectIdAndId(long projectId, long id) {
        ImportRunDO row = mapper.selectOne(Wrappers.<ImportRunDO>lambdaQuery()
                .eq(ImportRunDO::getProjectId, projectId)
                .eq(ImportRunDO::getId, id));
        return Optional.ofNullable(row).map(this::toDomain);
    }

    @Override
    public Optional<ImportRun> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(this::toDomain);
    }

    @Override
    public boolean claimPending(long id, Instant now) {
        return mapper.claimPending(id, UtcTime.toDb(now)) == 1;
    }

    @Override
    public ImportRun completeSuccess(long id, long modelVersionId, List<String> warnings,
                                     Instant now) {
        ImportRun current = require(id);
        String diagnostics = serialize(warnings == null ? List.of() : warnings, List.of(),
                100, "SUCCESS");
        int updated = mapper.completeSuccess(id, modelVersionId, diagnostics, UtcTime.toDb(now));
        return updated == 1 ? require(id) : current;
    }

    @Override
    public ImportRun completeFailure(long id, List<FieldIssue> errors, Instant now) {
        ImportRun current = require(id);
        String diagnostics = serialize(current.warnings(), errors == null ? List.of() : errors,
                current.progress(), "FAILED");
        int updated = mapper.completeFailure(id, diagnostics, UtcTime.toDb(now));
        return updated == 1 ? require(id) : current;
    }

    @Override
    public void updateProgress(long id, int percent, String stage, Instant now) {
        ImportRunDO row = mapper.selectById(id);
        if (row == null || !ImportStatus.RUNNING.name().equals(row.getStatus())) {
            return;
        }
        ImportRun current = toDomain(row);
        String diagnostics = serialize(current.warnings(), current.errors(), percent, stage);
        // 状态条件在 SQL 中再次校验；即使读到 RUNNING 后任务刚好结束，也不会覆盖终态。
        mapper.updateProgress(id, diagnostics, UtcTime.toDb(now));
    }

    @Override
    public int failStale(Instant staleBefore, Instant now, List<FieldIssue> errors) {
        String diagnostics = serialize(List.of(), errors == null ? List.of() : errors,
                null, "FAILED");
        return mapper.failStale(UtcTime.toDb(staleBefore), UtcTime.toDb(now), diagnostics);
    }

    private ImportRun require(long id) {
        return findById(id).orElseThrow(() ->
                new DomainException(ErrorCode.NOT_FOUND, "导入任务不存在：" + id));
    }

    private ImportRun insert(long projectId, Long modelVersionId, long actorId, String traceId,
                             ImportStatus status, List<String> warnings, List<FieldIssue> errors,
                             Integer progress, String stage, Instant now) {
        ImportRunDO row = new ImportRunDO();
        row.setProjectId(projectId);
        row.setModelVersionId(modelVersionId);
        row.setActorId(actorId);
        row.setStatus(status.name());
        row.setTraceId(traceId);
        row.setDiagnostics(serialize(warnings, errors, progress, stage));
        row.setCreatedAt(UtcTime.toDb(now));
        row.setUpdatedAt(UtcTime.toDb(now));
        mapper.insert(row);
        return toDomain(row);
    }

    private String serialize(List<String> warnings, List<FieldIssue> errors,
                             Integer progress, String stage) {
        ObjectNode root = objectMapper.createObjectNode();
        ArrayNode warningArray = root.putArray("warnings");
        warnings.forEach(warningArray::add);
        ArrayNode errorArray = root.putArray("errors");
        for (FieldIssue issue : errors) {
            ObjectNode node = errorArray.addObject();
            node.put("objectCode", issue.objectCode());
            node.put("field", issue.field());
            node.put("path", issue.path());
            node.put("expected", issue.expected());
            node.put("actual", issue.actual());
            node.put("reason", issue.reason());
        }
        if (progress != null) {
            root.put("progress", progress);
        }
        if (stage != null) {
            root.put("stage", stage);
        }
        try {
            return objectMapper.writeValueAsString(root);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "序列化导入诊断失败：" + e.getMessage());
        }
    }

    private ImportRun toDomain(ImportRunDO row) {
        List<String> warnings = new ArrayList<>();
        List<FieldIssue> errors = new ArrayList<>();
        Integer progress = null;
        String stage = null;
        if (row.getDiagnostics() != null && !row.getDiagnostics().isBlank()) {
            try {
                JsonNode root = objectMapper.readTree(row.getDiagnostics());
                JsonNode warningArray = root.get("warnings");
                if (warningArray != null && warningArray.isArray()) {
                    warningArray.forEach(node -> warnings.add(node.asText()));
                }
                JsonNode errorArray = root.get("errors");
                if (errorArray != null && errorArray.isArray()) {
                    for (JsonNode node : errorArray) {
                        errors.add(new FieldIssue(
                                text(node, "objectCode"), text(node, "field"), text(node, "path"),
                                text(node, "expected"), text(node, "actual"), text(node, "reason")));
                    }
                }
                JsonNode progressNode = root.get("progress");
                progress = progressNode == null || progressNode.isNull() ? null : progressNode.asInt();
                stage = text(root, "stage");
            } catch (Exception e) {
                throw new DomainException(ErrorCode.INTERNAL_ERROR,
                        "解析导入诊断失败：" + e.getMessage());
            }
        }
        return new ImportRun(
                row.getId(), row.getProjectId(), row.getModelVersionId(), row.getActorId(),
                ImportStatus.valueOf(row.getStatus()), row.getTraceId(), warnings, errors,
                progress, stage,
                UtcTime.toInstant(row.getCreatedAt()), UtcTime.toInstant(row.getUpdatedAt()));
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
