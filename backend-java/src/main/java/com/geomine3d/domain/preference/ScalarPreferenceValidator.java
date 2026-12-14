package com.geomine3d.domain.preference;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.port.AssetRepository;
import org.springframework.stereotype.Component;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * P5-3a 个人显示分组的字段校验。
 *
 * <p>只做结构与取值范围校验；对象覆盖键必须是当前版本真实存在的 8 个地层
 * （或合并键 {@code stratum:@combined}），避免把跨版本/拼写错误的状态写进个人配置。</p>
 */
@Component
public record ScalarPreferenceValidator(AssetRepository assets) {

    private static final Set<String> SCALAR_ATTRIBUTES =
            Set.of("off", "elevation", "thickness", "settlementDz", "burialDepth");
    private static final Set<String> OPACITY_ATTRIBUTES =
            Set.of("elevation", "thickness", "settlementDz", "burialDepth");
    private static final Set<String> RAMPS = Set.of("turbo", "viridis", "plasma", "grayscale");
    private static final Set<String> LEGEND_POSITIONS =
            Set.of("bottom-right", "bottom-left", "top-right");

    public void validate(long project, long version, Map<String, JsonNode> groups) {
        JsonNode scalar = groups.get(VisualPreferences.GROUP_SCALAR_COLORING);
        if (scalar != null && !scalar.isNull()) validateScalar(project, version, scalar);
        JsonNode opacity = groups.get(VisualPreferences.GROUP_OPACITY_MAPPING);
        if (opacity != null && !opacity.isNull()) validateOpacity(project, version, opacity);
        JsonNode labels = groups.get(VisualPreferences.GROUP_LABELS);
        if (labels != null && !labels.isNull()) validateLabels(labels);
        JsonNode legend = groups.get(VisualPreferences.GROUP_SCALAR_LEGEND);
        if (legend != null && !legend.isNull()) validateLegend(legend);
    }

    private void validateScalar(long project, long version, JsonNode node) {
        requireObject(node, "scalarColoring");
        node.fields().forEachRemaining(entry -> {
            switch (entry.getKey()) {
                case "category" -> scalarRule(entry.getValue(), "scalarColoring.category", false);
                case "objects" -> {
                    requireObject(entry.getValue(), "scalarColoring.objects");
                    Set<String> allowed = stratumKeys(version);
                    entry.getValue().fields().forEachRemaining(item -> {
                        if (!allowed.contains(item.getKey())) {
                            invalid("scalarColoring.objects." + item.getKey(), "当前版本的地层对象键");
                        }
                        scalarRule(item.getValue(), "scalarColoring.objects." + item.getKey(), true);
                    });
                }
                default -> invalid("scalarColoring." + entry.getKey(), "category|objects");
            }
        });
    }

    private void scalarRule(JsonNode rule, String path, boolean partial) {
        requireObject(rule, path);
        rule.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "attribute" -> value.isTextual() && SCALAR_ATTRIBUTES.contains(value.asText());
                case "ramp" -> value.isTextual() && RAMPS.contains(value.asText());
                case "rangeMode" -> value.isTextual()
                        && ("auto".equals(value.asText()) || "locked".equals(value.asText()));
                case "min", "max" -> value.isNumber();
                case "bins" -> value.isIntegralNumber()
                        && (value.asInt() == 0 || (value.asInt() >= 2 && value.asInt() <= 16));
                case "unit" -> value.isTextual() && value.asText().length() <= 8;
                default -> false;
            };
            if (!valid) invalid(path + "." + entry.getKey(), "有效的标量着色字段");
        });
        if (!partial) {
            JsonNode attribute = rule.path("attribute");
            if (attribute.isTextual() && "off".equals(attribute.asText())) return;
        }
        double min = rule.path("min").asDouble(0);
        double max = rule.path("max").asDouble(0);
        if (rule.has("min") && rule.has("max") && max < min) {
            invalid(path + ".max", "max >= min");
        }
    }

    private void validateOpacity(long project, long version, JsonNode node) {
        requireObject(node, "opacityMapping");
        node.fields().forEachRemaining(entry -> {
            switch (entry.getKey()) {
                case "category" -> opacityRule(entry.getValue(), "opacityMapping.category");
                case "objects" -> {
                    requireObject(entry.getValue(), "opacityMapping.objects");
                    Set<String> allowed = stratumKeys(version);
                    entry.getValue().fields().forEachRemaining(item -> {
                        if (!allowed.contains(item.getKey())) {
                            invalid("opacityMapping.objects." + item.getKey(), "当前版本的地层对象键");
                        }
                        opacityRule(item.getValue(), "opacityMapping.objects." + item.getKey());
                    });
                }
                // P5-1 预留示例 {"layer":{"L01":0.4}} 仍可往返；运行时不消费，保持旧文档可读。
                case "layer" -> {
                    requireObject(entry.getValue(), "opacityMapping.layer");
                    entry.getValue().fields().forEachRemaining(item -> {
                        if (!between(item.getValue(), 0, 1)) {
                            invalid("opacityMapping.layer." + item.getKey(), "0..1");
                        }
                    });
                }
                default -> invalid("opacityMapping." + entry.getKey(), "category|objects");
            }
        });
    }

    private void opacityRule(JsonNode rule, String path) {
        requireObject(rule, path);
        rule.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "enabled" -> value.isBoolean();
                case "attribute" -> value.isTextual() && OPACITY_ATTRIBUTES.contains(value.asText());
                case "min", "max" -> value.isNumber();
                case "lowOpacity", "highOpacity" -> between(value, 0, 1);
                case "mode" -> value.isTextual()
                        && ("linear".equals(value.asText()) || "inverse".equals(value.asText()));
                default -> false;
            };
            if (!valid) invalid(path + "." + entry.getKey(), "有效的透明度映射字段");
        });
        if (rule.has("min") && rule.has("max") && rule.path("max").asDouble() < rule.path("min").asDouble()) {
            invalid(path + ".max", "max >= min");
        }
    }

    private void validateLabels(JsonNode node) {
        requireObject(node, "labels");
        node.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "enabled", "showStratum", "showBorehole" -> value.isBoolean();
                case "maxCount" -> value.isIntegralNumber() && value.asInt() >= 1 && value.asInt() <= 200;
                case "distanceM" -> value.isNumber() && value.asDouble() >= 100 && value.asDouble() <= 100000;
                default -> false;
            };
            if (!valid) invalid("labels." + entry.getKey(), "有效的三维标签字段");
        });
    }

    private void validateLegend(JsonNode node) {
        requireObject(node, "scalarLegend");
        node.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "enabled" -> value.isBoolean();
                case "position" -> value.isTextual() && LEGEND_POSITIONS.contains(value.asText());
                case "decimals" -> value.isIntegralNumber() && value.asInt() >= 0 && value.asInt() <= 4;
                default -> false;
            };
            if (!valid) invalid("scalarLegend." + entry.getKey(), "有效的图例字段");
        });
    }

    private Set<String> stratumKeys(long version) {
        Set<String> keys = new HashSet<>();
        var layers = assets.findByVersionId(version);
        layers.forEach(layer -> keys.add("stratum:" + layer.code()));
        if (layers.size() == 8) keys.add("stratum:@combined");
        return keys;
    }

    private static void requireObject(JsonNode node, String path) {
        if (node == null || !node.isObject()) invalid(path, "JSON 对象");
    }

    private static boolean between(JsonNode value, double min, double max) {
        return value.isNumber() && value.doubleValue() >= min && value.doubleValue() <= max;
    }

    private static void invalid(String path, String expected) {
        throw DomainException.invalid("标量着色/透明度/标签参数无效",
                List.of(new FieldIssue(null, path, null, expected, null, "INVALID_PREFERENCE")));
    }
}
