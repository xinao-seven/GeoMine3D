package com.geomine3d.repository;


import com.geomine3d.entity.VisualPreferenceDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.port.VisualPreferenceRepository;
import com.geomine3d.service.preference.StoredVisualPreferences;
import com.geomine3d.service.preference.VisualPreferenceService;
import com.geomine3d.service.preference.VisualPreferences;
import com.geomine3d.mapper.VisualPreferenceMapper;
import org.springframework.stereotype.Repository;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * 个人视觉参数仓储实现。
 *
 * <p>数据库只保存一份规范化 JSON 文本；本层负责把扁平 record 展开成设置面板
 * 使用的嵌套结构（displayZScale / hoverLabel / background / grid + 预留分组），
 * 读取时再还原。这样 P5-2 增加分组不需要改表或迁移。</p>
 */
@Repository
public class MybatisVisualPreferenceRepository implements VisualPreferenceRepository {

    private final VisualPreferenceMapper mapper;
    private final ObjectMapper objectMapper;

    public MybatisVisualPreferenceRepository(VisualPreferenceMapper mapper, ObjectMapper objectMapper) {
        this.mapper = mapper;
        this.objectMapper = objectMapper;
    }

    @Override
    public Optional<StoredVisualPreferences> findByVersionIdAndUserId(long projectId, long versionId, long userId) {
        return Optional.ofNullable(mapper.selectOne(Wrappers.<VisualPreferenceDO>lambdaQuery()
                        .eq(VisualPreferenceDO::getProjectId, projectId)
                        .eq(VisualPreferenceDO::getModelVersionId, versionId)
                        .eq(VisualPreferenceDO::getUserId, userId)))
                .map(this::toDomain);
    }

    @Override
    public StoredVisualPreferences insert(StoredVisualPreferences preferences) {
        VisualPreferenceDO row = toDo(preferences);
        mapper.insert(row);
        return toDomain(row);
    }

    @Override
    public boolean updateIfRevision(long id, long expectedRevision, StoredVisualPreferences preferences) {
        int updated = mapper.update(null, Wrappers.<VisualPreferenceDO>lambdaUpdate()
                .eq(VisualPreferenceDO::getId, id)
                .eq(VisualPreferenceDO::getRevision, expectedRevision)
                .set(VisualPreferenceDO::getFormatVersion, 4)
                .set(VisualPreferenceDO::getPreferencesJson, writeJson(preferences.preferences()))
                .set(VisualPreferenceDO::getRevision, expectedRevision + 1)
                .set(VisualPreferenceDO::getUpdatedAt, UtcTime.toDb(preferences.updatedAt())));
        return updated > 0;
    }

    private StoredVisualPreferences toDomain(VisualPreferenceDO row) {
        VisualPreferences preferences = readPreferences(row.getPreferencesJson());
        return new StoredVisualPreferences(
                row.getId(), row.getProjectId(), row.getModelVersionId(), row.getUserId(),
                row.getRevision() == null ? 0L : row.getRevision(), preferences,
                UtcTime.toInstant(row.getCreatedAt()), UtcTime.toInstant(row.getUpdatedAt()));
    }

    private VisualPreferenceDO toDo(StoredVisualPreferences preferences) {
        VisualPreferenceDO row = new VisualPreferenceDO();
        row.setId(preferences.id() == 0L ? null : preferences.id());
        row.setProjectId(preferences.projectId());
        row.setModelVersionId(preferences.versionId());
        row.setUserId(preferences.userId());
        row.setRevision(preferences.revision());
        row.setFormatVersion(4);
        row.setPreferencesJson(writeJson(preferences.preferences()));
        row.setCreatedAt(UtcTime.toDb(preferences.createdAt()));
        row.setUpdatedAt(UtcTime.toDb(preferences.updatedAt()));
        return row;
    }

    private String writeJson(VisualPreferences preferences) {
        ObjectNode root = objectMapper.createObjectNode();
        root.put("displayZScale", preferences.displayZScale());
        ObjectNode hover = root.putObject("hoverLabel");
        hover.put("enabled", preferences.hoverLabelEnabled());
        hover.put("content", preferences.hoverLabelContent());
        ObjectNode background = root.putObject("background");
        background.put("enabled", preferences.backgroundEnabled());
        background.put("color", preferences.backgroundColor());
        root.putObject("grid").put("enabled", preferences.gridEnabled());
        // 预留分组始终写出，便于 P5-2 前端直接按固定结构读写。
        for (String group : VisualPreferenceService.RESERVED_GROUPS) {
            JsonNode node = preferences.reservedGroups().get(group);
            root.set(group, node == null || !node.isObject() ? objectMapper.createObjectNode() : node);
        }
        try {
            return objectMapper.writeValueAsString(root);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("视觉参数序列化失败", e);
        }
    }

    private VisualPreferences readPreferences(String json) {
        try {
            JsonNode root = objectMapper.readTree(json == null ? "{}" : json);
            double z = root.path("displayZScale").asDouble(20.0d);
            JsonNode hover = root.path("hoverLabel");
            JsonNode background = root.path("background");
            Map<String, JsonNode> reserved = new LinkedHashMap<>();
            for (String group : VisualPreferenceService.RESERVED_GROUPS) {
                JsonNode node = root.path(group);
                reserved.put(group, node.isObject() ? node : objectMapper.createObjectNode());
            }
            return new VisualPreferences(
                    z,
                    hover.path("enabled").asBoolean(true),
                    hover.path("content").asText(VisualPreferenceService.DEFAULT_HOVER_CONTENT),
                    background.path("enabled").asBoolean(true),
                    background.path("color").asText(VisualPreferenceService.DEFAULT_BACKGROUND_COLOR),
                    root.path("grid").path("enabled").asBoolean(true),
                    reserved);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("视觉参数反序列化失败", e);
        }
    }
}
