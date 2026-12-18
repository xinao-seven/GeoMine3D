package com.geomine3d.controller.preference.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.service.preference.VisualPreferences;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * PUT /visual-preferences/me。representation 在领域层按资源目录校验，
 * 其他预留分组保持 JSON 对象往返。
 */
public record VisualPreferenceWriteRequest(
        Double displayZScale,
        HoverLabelPayload hoverLabel,
        BackgroundPayload background,
        GridPayload grid,
        JsonNode representation,
        JsonNode scalarColoring,
        JsonNode opacityMapping,
        JsonNode featureAngle,
        JsonNode labels,
        JsonNode scalarLegend,
        JsonNode viewport,
        JsonNode animation
) {

    public VisualPreferences toDomain() {
        Map<String, JsonNode> reserved = new LinkedHashMap<>();
        putIfPresent(reserved, VisualPreferences.GROUP_REPRESENTATION, representation);
        putIfPresent(reserved, VisualPreferences.GROUP_SCALAR_COLORING, scalarColoring);
        putIfPresent(reserved, VisualPreferences.GROUP_OPACITY_MAPPING, opacityMapping);
        putIfPresent(reserved, VisualPreferences.GROUP_FEATURE_ANGLE, featureAngle);
        putIfPresent(reserved, VisualPreferences.GROUP_LABELS, labels);
        putIfPresent(reserved, VisualPreferences.GROUP_SCALAR_LEGEND, scalarLegend);
        putIfPresent(reserved, VisualPreferences.GROUP_VIEWPORT, viewport);
        putIfPresent(reserved, VisualPreferences.GROUP_ANIMATION, animation);

        return new VisualPreferences(
                displayZScale == null ? Double.NaN : displayZScale,
                hoverLabel != null && Boolean.TRUE.equals(hoverLabel.enabled()),
                hoverLabel == null ? null : hoverLabel.content(),
                background != null && Boolean.TRUE.equals(background.enabled()),
                background == null ? null : background.color(),
                grid != null && Boolean.TRUE.equals(grid.enabled()),
                reserved);
    }

    private static void putIfPresent(Map<String, JsonNode> target, String key, JsonNode node) {
        if (node != null) target.put(key, node);
    }

    /** 悬停标签：开关 + 内容（name | nameType | nameTypeElevation）。 */
    public record HoverLabelPayload(Boolean enabled, String content) {
    }

    /** 背景：开关 + 颜色；关闭时仍保存颜色，便于再次开启。 */
    public record BackgroundPayload(Boolean enabled, String color) {
    }

    /** 地面网格开关。 */
    public record GridPayload(Boolean enabled) {
    }
}
