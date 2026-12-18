package com.geomine3d.service.preference;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.FieldIssue;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * P5-3b 视图/投影/叠加开关与动画分组的字段校验。
 *
 * <p>沿用既有约定：只接受已定义字段与取值，非法请求在写入前 400 拒绝；
 * 分组结构与 revision/ETag 语义保持不变（仅 JSON 文档内新增分组）。</p>
 */
@Component
public record ViewportPreferenceValidator() {

    private static final Set<String> PROJECTIONS = Set.of("perspective", "orthographic");

    public void validate(Map<String, JsonNode> groups) {
        JsonNode viewport = groups.get(VisualPreferences.GROUP_VIEWPORT);
        if (viewport != null && !viewport.isNull()) validateViewport(viewport);
        JsonNode animation = groups.get(VisualPreferences.GROUP_ANIMATION);
        if (animation != null && !animation.isNull()) validateAnimation(animation);
    }

    private void validateViewport(JsonNode node) {
        requireObject(node, "viewport");
        node.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "projection" -> value.isTextual() && PROJECTIONS.contains(value.asText());
                case "scaleBar", "compass", "axes" -> value.isBoolean();
                default -> false;
            };
            if (!valid) invalid("viewport." + entry.getKey(), "有效的视图/投影字段");
        });
    }

    private void validateAnimation(JsonNode node) {
        requireObject(node, "animation");
        node.fields().forEachRemaining(entry -> {
            JsonNode value = entry.getValue();
            boolean valid = switch (entry.getKey()) {
                case "speed" -> value.isNumber() && value.asDouble() >= 0.25d && value.asDouble() <= 4.0d;
                case "viewTransition" -> value.isBoolean();
                default -> false;
            };
            if (!valid) invalid("animation." + entry.getKey(), "有效的动画字段");
        });
    }

    private static void requireObject(JsonNode node, String path) {
        if (node == null || !node.isObject()) invalid(path, "JSON 对象");
    }

    private static void invalid(String path, String expected) {
        throw DomainException.invalid("视图/动画参数无效",
                List.of(new FieldIssue(null, path, null, expected, null, "INVALID_PREFERENCE")));
    }
}
