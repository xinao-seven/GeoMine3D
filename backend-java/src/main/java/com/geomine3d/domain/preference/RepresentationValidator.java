package com.geomine3d.domain.preference;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.port.AssetRepository;
import com.geomine3d.domain.port.AuxiliaryModelRepository;
import com.geomine3d.domain.port.BoreholeRepository;
import org.springframework.stereotype.Component;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** 在当前版本的目录上校验覆盖项。render、shell 和 LOD 共用同一业务键。 */
@Component
public record RepresentationValidator(AssetRepository assets, BoreholeRepository holes,
                                      AuxiliaryModelRepository auxiliary) {
    private static final Set<String> KINDS = Set.of("stratum", "borehole", "roadway", "workingFace");
    private static final Set<String> MODES = Set.of("Surface", "Surface With Edges", "Wireframe",
            "Points", "Feature Edges", "Outline");

    void validate(long project, long version, JsonNode config) {
        if (config == null) return;
        config.fields().forEachRemaining(entry -> {
            String key = entry.getKey();
            JsonNode value = entry.getValue();
            switch (key) {
                case "categories" -> styles(value, KINDS, key);
                case "objects" -> {
                    if (!value.isObject()) invalid(key);
                    if (!value.isEmpty()) styles(value, objectKeys(project, version), key);
                }
                case "quickLoad" -> {
                    if (!value.isArray()) invalid(key);
                    Set<String> seen = new HashSet<>();
                    for (JsonNode kind : value) {
                        String name = kind.asText();
                        if (!(KINDS.contains(name) || "combined".equals(name)) || !seen.add(name)) invalid(key);
                    }
                    if (seen.contains("combined") && seen.contains("stratum")) invalid(key);
                }
                // V6 保存的轨道预览参数仍可往返。
                case "mode" -> {
                    if (!Set.of("render", "shell").contains(value.asText())) invalid(key);
                }
                case "lod" -> { if (!value.isIntegralNumber()) invalid(key); }
                default -> invalid(key);
            }
        });
    }

    private Set<String> objectKeys(long project, long version) {
        var keys = new HashSet<String>();
        var layers = assets.findByVersionId(version);
        layers.forEach(layer -> keys.add("stratum:" + layer.code()));
        if (layers.size() == 8) keys.add("stratum:@combined");
        holes.findByVersionId(version).forEach(hole -> keys.add("borehole:" + hole.code()));
        auxiliary.list(project, version).forEach(model -> keys.add(model.kind() +
                ("roadway".equals(model.kind()) ? ":roadways" : ":working_faces")));
        return keys;
    }

    private static void styles(JsonNode map, Set<String> allowed, String group) {
        if (!map.isObject()) invalid(group);
        map.fields().forEachRemaining(entry -> {
            String path = group + "." + entry.getKey();
            if (!allowed.contains(entry.getKey()) || !entry.getValue().isObject()) invalid(path);
            entry.getValue().fields().forEachRemaining(field -> {
                JsonNode value = field.getValue();
                boolean valid = switch (field.getKey()) {
                    case "visible", "clip", "wireframe", "edges" -> value.isBoolean();
                    case "color", "edgeColor" -> value.isTextual() && value.asText().matches("#[A-Fa-f0-9]{6}");
                    case "mode" -> MODES.contains(value.asText());
                    case "opacity" -> between(value, 0, 1);
                    case "lineWidth" -> between(value, 1, 10);
                    case "pointSize" -> between(value, 1, 30);
                    case "featureAngle" -> between(value, 0, 180);
                    default -> false;
                };
                if (!valid) invalid(path + "." + field.getKey());
            });
        });
    }

    private static boolean between(JsonNode value, double min, double max) {
        return value.isNumber() && value.doubleValue() >= min && value.doubleValue() <= max;
    }

    private static void invalid(String path) {
        throw DomainException.invalid("显示参数或当前版本资源键无效",
                List.of(new FieldIssue(null, "representation." + path, null,
                        "当前版本的资源和有效显示参数", null, "INVALID_REPRESENTATION")));
    }
}
