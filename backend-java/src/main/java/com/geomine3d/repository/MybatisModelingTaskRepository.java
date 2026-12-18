package com.geomine3d.repository;


import com.geomine3d.entity.ModelingTaskDO;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.modeling.ModelingDiagnostic;
import com.geomine3d.service.modeling.ModelingParameters;
import com.geomine3d.service.modeling.ModelingTask;
import com.geomine3d.service.modeling.ModelingTaskCreate;
import com.geomine3d.service.modeling.ModelingTaskDiagnostics;
import com.geomine3d.service.modeling.ModelingTaskStatus;
import com.geomine3d.port.ModelingTaskRepository;
import com.geomine3d.mapper.ModelingTaskMapper;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * modeling_tasks 仓储实现。
 *
 * <p>JSON 列的序列化/反序列化集中在本层，domain 只处理类型化对象。状态推进
 * 全部走 mapper 的条件 UPDATE；本类只负责把数据库当前快照转成 domain。</p>
 */
@Repository
public class MybatisModelingTaskRepository implements ModelingTaskRepository {

    private final ModelingTaskMapper mapper;
    private final ObjectMapper objectMapper;

    public MybatisModelingTaskRepository(ModelingTaskMapper mapper, ObjectMapper objectMapper) {
        this.mapper = mapper;
        this.objectMapper = objectMapper;
    }

    @Override
    public ModelingTask insertPending(ModelingTaskCreate create) {
        ModelingTaskDO row = new ModelingTaskDO();
        row.setProjectId(create.projectId());
        row.setActorId(create.actorId());
        row.setLabel(create.label());
        row.setStatus(ModelingTaskStatus.PENDING.name());
        row.setStage("QUEUED");
        row.setProgress(0);
        row.setMessage("已登记，等待执行");
        row.setAttemptNo(create.attemptNo());
        row.setRetryOf(create.retryOf());
        row.setInputRefTaskId(create.inputRefTaskId());
        row.setInputSha256(create.inputSha256());
        row.setDedupeKey(create.dedupeKey());
        row.setContractVersion(create.contractVersion());
        row.setCrsKey(create.crsKey());
        row.setDepthConvention(create.depthConvention());
        row.setParameters(writeJson(create.parameters().toMap()));
        row.setDiagnostics(writeDiagnostics(create.diagnostics()));
        row.setTraceId(create.traceId());
        row.setCreatedAt(UtcTime.toDb(create.now()));
        row.setUpdatedAt(UtcTime.toDb(create.now()));
        mapper.insert(row);
        return toDomain(row);
    }

    @Override
    public Optional<ModelingTask> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(this::toDomain);
    }

    @Override
    public Optional<ModelingTask> findByProjectIdAndId(long projectId, long id) {
        return Optional.ofNullable(mapper.selectOne(Wrappers.<ModelingTaskDO>lambdaQuery()
                        .eq(ModelingTaskDO::getProjectId, projectId)
                        .eq(ModelingTaskDO::getId, id)))
                .map(this::toDomain);
    }

    @Override
    public Optional<ModelingTask> findActiveByDedupeKey(String dedupeKey) {
        if (dedupeKey == null || dedupeKey.isBlank()) {
            return Optional.empty();
        }
        return Optional.ofNullable(mapper.selectOne(Wrappers.<ModelingTaskDO>lambdaQuery()
                        .eq(ModelingTaskDO::getDedupeKey, dedupeKey)
                        .in(ModelingTaskDO::getStatus,
                                ModelingTaskStatus.PENDING.name(), ModelingTaskStatus.RUNNING.name())
                        .last("LIMIT 1")))
                .map(this::toDomain);
    }

    @Override
    public Optional<ModelingTask> findLatestSucceededByInputSha(long projectId, String inputSha256,
                                                               long excludeTaskId) {
        if (inputSha256 == null || inputSha256.isBlank()) {
            return Optional.empty();
        }
        return Optional.ofNullable(mapper.selectOne(Wrappers.<ModelingTaskDO>lambdaQuery()
                        .eq(ModelingTaskDO::getProjectId, projectId)
                        .eq(ModelingTaskDO::getInputSha256, inputSha256)
                        .eq(ModelingTaskDO::getStatus, ModelingTaskStatus.SUCCEEDED.name())
                        .ne(ModelingTaskDO::getId, excludeTaskId)
                        .orderByDesc(ModelingTaskDO::getId)
                        .last("LIMIT 1")))
                .map(this::toDomain);
    }

    @Override
    public List<ModelingTask> findPage(long projectId, ModelingTaskStatus status,
                                       int offset, int limit) {
        LambdaQueryWrapper<ModelingTaskDO> query = Wrappers.<ModelingTaskDO>lambdaQuery()
                .eq(ModelingTaskDO::getProjectId, projectId)
                .orderByDesc(ModelingTaskDO::getId)
                .last("LIMIT " + Math.max(1, limit) + " OFFSET " + Math.max(0, offset));
        if (status != null) {
            query.eq(ModelingTaskDO::getStatus, status.name());
        }
        return mapper.selectList(query).stream().map(this::toDomain).toList();
    }

    @Override
    public long count(long projectId, ModelingTaskStatus status) {
        LambdaQueryWrapper<ModelingTaskDO> query = Wrappers.<ModelingTaskDO>lambdaQuery()
                .eq(ModelingTaskDO::getProjectId, projectId);
        if (status != null) {
            query.eq(ModelingTaskDO::getStatus, status.name());
        }
        Long value = mapper.selectCount(query);
        return value == null ? 0 : value;
    }

    @Override
    public boolean claimPending(long id, Instant now) {
        return mapper.claimPending(id, UtcTime.toDb(now)) == 1;
    }

    @Override
    public void updateProgress(long id, int percent, String stage, String message, Instant now) {
        mapper.updateProgress(id, Math.max(0, Math.min(100, percent)), stage,
                truncate(message, 500), UtcTime.toDb(now));
    }

    @Override
    public void updateInputProfile(long id, Map<String, Object> inputProfile, Instant now) {
        mapper.updateInputProfile(id, writeJson(inputProfile), UtcTime.toDb(now));
    }

    @Override
    public ModelingTask completeSuccess(long id, long modelVersionId, long importRunId,
                                        Map<String, Object> engineProfile, String logText,
                                        Instant now) {
        ModelingTask current = require(id);
        int updated = mapper.completeSuccess(id, modelVersionId, importRunId,
                writeJson(engineProfile), truncate(logText, 64 * 1024), UtcTime.toDb(now));
        return updated == 1 ? require(id) : current;
    }

    @Override
    public ModelingTask completeFailure(long id, String errorCode, String errorMessage,
                                        ModelingTaskDiagnostics diagnostics, String logText,
                                        Instant now) {
        ModelingTask current = require(id);
        int updated = mapper.completeFailure(id, errorCode, truncate(errorMessage, 1000),
                writeDiagnostics(diagnostics), truncate(logText, 64 * 1024),
                truncate(errorMessage, 500), UtcTime.toDb(now));
        return updated == 1 ? require(id) : current;
    }

    @Override
    public int failStale(Instant staleBefore, Instant now, String errorCode, String errorMessage) {
        return mapper.failStale(UtcTime.toDb(staleBefore), UtcTime.toDb(now),
                errorCode, truncate(errorMessage, 1000));
    }

    private ModelingTask require(long id) {
        return findById(id).orElseThrow(() ->
                new DomainException(ErrorCode.NOT_FOUND, "建模任务不存在：" + id));
    }

    // ------------------------------------------------------------------
    // JSON 序列化
    // ------------------------------------------------------------------

    private String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "序列化建模任务 JSON 失败：" + e.getMessage());
        }
    }

    private String writeDiagnostics(ModelingTaskDiagnostics diagnostics) {
        ModelingTaskDiagnostics effective = diagnostics == null
                ? ModelingTaskDiagnostics.empty() : diagnostics;
        ObjectNode root = objectMapper.createObjectNode();
        ArrayNode validation = root.putArray("validation");
        effective.validation().forEach(item ->
                validation.add(objectMapper.valueToTree(item)));
        root.put("engineCode", effective.engineCode());
        root.put("engineMessage", effective.engineMessage());
        ArrayNode details = root.putArray("engineDetails");
        effective.engineDetails().forEach(item -> details.add(objectMapper.valueToTree(item)));
        root.put("stderrTail", effective.stderrTail());
        return writeJson(root);
    }

    private ModelingTaskDiagnostics readDiagnostics(String json) {
        if (json == null || json.isBlank()) {
            return ModelingTaskDiagnostics.empty();
        }
        try {
            JsonNode root = objectMapper.readTree(json);
            List<ModelingDiagnostic> validation = new ArrayList<>();
            JsonNode validationNode = root.get("validation");
            if (validationNode != null && validationNode.isArray()) {
                validation = objectMapper.convertValue(validationNode,
                        new TypeReference<List<ModelingDiagnostic>>() {
                        });
            }
            List<FieldIssue> details = new ArrayList<>();
            JsonNode detailsNode = root.get("engineDetails");
            if (detailsNode != null && detailsNode.isArray()) {
                details = objectMapper.convertValue(detailsNode,
                        new TypeReference<List<FieldIssue>>() {
                        });
            }
            return new ModelingTaskDiagnostics(validation, text(root, "engineCode"),
                    text(root, "engineMessage"), details, text(root, "stderrTail"));
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "解析建模任务诊断失败：" + e.getMessage());
        }
    }

    private ModelingParameters readParameters(String json) {
        try {
            Map<String, Object> map = json == null || json.isBlank()
                    ? Map.of()
                    : objectMapper.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {
                    });
            return ModelingParameters.fromMap(map);
        } catch (DomainException e) {
            throw e;
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "解析建模任务参数失败：" + e.getMessage());
        }
    }

    private Map<String, Object> readMap(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {
            });
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "解析建模任务 JSON 字段失败：" + e.getMessage());
        }
    }

    private ModelingTask toDomain(ModelingTaskDO row) {
        return new ModelingTask(
                row.getId(), row.getProjectId(), row.getActorId(), row.getLabel(),
                ModelingTaskStatus.valueOf(row.getStatus()), row.getStage(),
                row.getProgress() == null ? 0 : row.getProgress(), row.getMessage(),
                row.getAttemptNo() == null ? 1 : row.getAttemptNo(), row.getRetryOf(),
                row.getInputRefTaskId(), row.getInputSha256(), row.getDedupeKey(),
                row.getContractVersion(), row.getCrsKey(), row.getDepthConvention(),
                readParameters(row.getParameters()), readMap(row.getInputProfile()),
                readMap(row.getEngineProfile()), readDiagnostics(row.getDiagnostics()),
                row.getLogText(), row.getErrorCode(), row.getErrorMessage(),
                row.getImportRunId(), row.getModelVersionId(), row.getTraceId(),
                UtcTime.toInstant(row.getCreatedAt()), UtcTime.toInstant(row.getUpdatedAt()),
                UtcTime.toInstant(row.getStartedAt()), UtcTime.toInstant(row.getFinishedAt()));
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    private static String truncate(String value, int max) {
        if (value == null || value.length() <= max) {
            return value;
        }
        return value.substring(0, max);
    }
}
