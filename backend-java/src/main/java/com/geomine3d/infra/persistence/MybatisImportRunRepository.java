package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.ImportRun;
import com.geomine3d.domain.packageimport.ImportStatus;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.infra.persistence.mapper.ImportRunMapper;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * import_runs 仓储实现。
 *
 * <p>diagnostics JSON 由本层序列化/反序列化，domain 只看到 warnings/errors 列表，
 * 不依赖 Jackson 或数据库列格式。</p>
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
                warnings, List.of(), now);
    }

    @Override
    public ImportRun insertFailure(long projectId, Long modelVersionId, long actorId,
                                   String traceId, List<FieldIssue> errors, Instant now) {
        return insert(projectId, modelVersionId, actorId, traceId, ImportStatus.FAILED,
                List.of(), errors, now);
    }

    @Override
    public Optional<ImportRun> findByProjectIdAndId(long projectId, long id) {
        ImportRunDO row = mapper.selectOne(Wrappers.<ImportRunDO>lambdaQuery()
                .eq(ImportRunDO::getProjectId, projectId)
                .eq(ImportRunDO::getId, id));
        return Optional.ofNullable(row).map(this::toDomain);
    }

    private ImportRun insert(long projectId, Long modelVersionId, long actorId, String traceId,
                             ImportStatus status, List<String> warnings, List<FieldIssue> errors,
                             Instant now) {
        ImportRunDO row = new ImportRunDO();
        row.setProjectId(projectId);
        row.setModelVersionId(modelVersionId);
        row.setActorId(actorId);
        row.setStatus(status.name());
        row.setTraceId(traceId);
        row.setDiagnostics(serialize(warnings, errors));
        row.setCreatedAt(UtcTime.toDb(now));
        row.setUpdatedAt(UtcTime.toDb(now));
        mapper.insert(row);
        return toDomain(row);
    }

    private String serialize(List<String> warnings, List<FieldIssue> errors) {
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
        try {
            return objectMapper.writeValueAsString(root);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "序列化导入诊断失败：" + e.getMessage());
        }
    }

    private ImportRun toDomain(ImportRunDO row) {
        List<String> warnings = new ArrayList<>();
        List<FieldIssue> errors = new ArrayList<>();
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
            } catch (Exception e) {
                throw new DomainException(ErrorCode.INTERNAL_ERROR,
                        "解析导入诊断失败：" + e.getMessage());
            }
        }
        return new ImportRun(
                row.getId(), row.getProjectId(), row.getModelVersionId(), row.getActorId(),
                ImportStatus.valueOf(row.getStatus()), row.getTraceId(), warnings, errors,
                UtcTime.toInstant(row.getCreatedAt()), UtcTime.toInstant(row.getUpdatedAt()));
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }
}
