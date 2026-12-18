package com.geomine3d.controller.preference.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.geomine3d.service.preference.StoredVisualPreferences;
import com.geomine3d.service.preference.VisualPreferences;

import java.time.Instant;

/**
 * GET/PUT /visual-preferences/me 响应视图（P5-1）。
 *
 * <p>ID 统一十进制字符串；{@code revision} 与响应头 {@code ETag} 同值，
 * 前端下一次 PUT 用 {@code If-Match: "<revision>"} 提交。</p>
 */
public record VisualPreferenceView(
        String projectId,
        String versionId,
        String userId,
        long revision,
        Instant updatedAt,
        Preferences preferences
) {

    public static VisualPreferenceView from(StoredVisualPreferences stored) {
        return new VisualPreferenceView(
                Long.toString(stored.projectId()),
                Long.toString(stored.versionId()),
                Long.toString(stored.userId()),
                stored.revision(),
                stored.updatedAt(),
                Preferences.from(stored.preferences()));
    }

    /** 设置面板读取的嵌套结构；预留分组始终存在（可能为空对象）。 */
    public record Preferences(
            double displayZScale,
            HoverLabel hoverLabel,
            Background background,
            Grid grid,
            JsonNode representation,
            JsonNode scalarColoring,
            JsonNode opacityMapping,
            JsonNode featureAngle,
            JsonNode labels,
            JsonNode scalarLegend,
            JsonNode viewport,
            JsonNode animation
    ) {
        static Preferences from(VisualPreferences value) {
            return new Preferences(
                    value.displayZScale(),
                    new HoverLabel(value.hoverLabelEnabled(), value.hoverLabelContent()),
                    new Background(value.backgroundEnabled(), value.backgroundColor()),
                    new Grid(value.gridEnabled()),
                    group(value, VisualPreferences.GROUP_REPRESENTATION),
                    group(value, VisualPreferences.GROUP_SCALAR_COLORING),
                    group(value, VisualPreferences.GROUP_OPACITY_MAPPING),
                    group(value, VisualPreferences.GROUP_FEATURE_ANGLE),
                    group(value, VisualPreferences.GROUP_LABELS),
                    group(value, VisualPreferences.GROUP_SCALAR_LEGEND),
                    group(value, VisualPreferences.GROUP_VIEWPORT),
                    group(value, VisualPreferences.GROUP_ANIMATION));
        }

        /** 预留分组始终返回对象，前端可按固定结构扩展，不必判空。 */
        private static JsonNode group(VisualPreferences value, String key) {
            JsonNode node = value.reservedGroups().get(key);
            return node != null && node.isObject() ? node : JsonNodeFactory.instance.objectNode();
        }
    }

    public record HoverLabel(boolean enabled, String content) {
    }

    public record Background(boolean enabled, String color) {
    }

    public record Grid(boolean enabled) {
    }
}
