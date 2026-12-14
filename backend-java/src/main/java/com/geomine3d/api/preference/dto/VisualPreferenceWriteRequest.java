package com.geomine3d.api.preference.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.preference.VisualPreferences;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * PUT /visual-preferences/me 请求体（P5-1）。
 *
 * <p>顶层字段固定为第一版设置项；{@code representation/scalarColoring/
 * opacityMapping/featureAngle} 是 P5-2 预留分组，本期按 JSON 对象原样保存。</p>
 */
public record VisualPreferenceWriteRequest(
        Double displayZScale,
        HoverLabelPayload hoverLabel,
        BackgroundPayload background,
        GridPayload grid,
        JsonNode representation,
        JsonNode scalarColoring,
        JsonNode opacityMapping,
        JsonNode featureAngle
) {

    public VisualPreferences toDomain() {
        Map<String, JsonNode> reserved = new LinkedHashMap<>();
        putIfPresent(reserved, VisualPreferences.GROUP_REPRESENTATION, representation);
        putIfPresent(reserved, VisualPreferences.GROUP_SCALAR_COLORING, scalarColoring);
        putIfPresent(reserved, VisualPreferences.GROUP_OPACITY_MAPPING, opacityMapping);
        putIfPresent(reserved, VisualPreferences.GROUP_FEATURE_ANGLE, featureAngle);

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
