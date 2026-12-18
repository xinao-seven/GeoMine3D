package com.geomine3d.controller.settlement.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.service.model.SettlementField;

import java.time.Instant;

/**
 * 沉陷场列表/登记视图。ID 与 P3 附属资产一致，用十进制字符串表示。
 * stages 直接返回生成工具的阶段摘要数组（index/months/label/maxSubsidenceM…）。
 */
public record SettlementFieldView(
        String id,
        String projectId,
        String modelVersionId,
        String fieldName,
        String dataKind,
        String declaration,
        Instant generatedUtc,
        double maxSubsidenceM,
        int stageCount,
        int layerCount,
        int vertexCount,
        String dataSha256,
        String manifestSha256,
        String npzSha256,
        JsonNode stages,
        String createdBy,
        Instant createdAt
) {
    public static SettlementFieldView from(SettlementField field, ObjectMapper mapper) {
        JsonNode stages;
        try {
            stages = mapper.readTree(field.stagesJson());
        } catch (Exception ignored) {
            stages = mapper.createArrayNode();
        }
        return new SettlementFieldView(Long.toString(field.id()), Long.toString(field.projectId()),
                Long.toString(field.modelVersionId()), field.fieldName(), field.dataKind(),
                field.declaration(), field.generatedUtc(), field.maxSubsidenceM(),
                field.stageCount(), field.layerCount(), field.vertexCount(),
                BlobKeys.toHex(field.dataSha256()), BlobKeys.toHex(field.manifestSha256()),
                BlobKeys.toHex(field.npzSha256()), stages, Long.toString(field.createdBy()),
                field.createdAt());
    }
}
