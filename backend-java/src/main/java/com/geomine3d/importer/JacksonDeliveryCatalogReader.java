package com.geomine3d.importer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.packageimport.DeliveryCatalog;
import com.geomine3d.service.packageimport.DeliveryLayer;
import com.geomine3d.service.packageimport.PackagePaths;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * catalog.json 契约解析与校验（W2-01）。
 *
 * <p>把 JSON 方言限制在这一层，domain 只接收已校验的 {@link DeliveryCatalog}。
 * 所有失败都返回 {@code PACKAGE_INVALID}（HTTP 422），details 带对象编码、字段路径、
 * 期望值与实际值，前端可以定位到具体层。</p>
 */
@Component
public class JacksonDeliveryCatalogReader implements com.geomine3d.service.packageimport.DeliveryCatalogReader {

    private static final Pattern SCHEMA_VERSION = Pattern.compile("^1\\.[0-9]+$");
    private static final Pattern CODE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$");
    private static final Pattern COLOR = Pattern.compile("^#[0-9A-Fa-f]{6}$");

    /** z_scale 合理区间：只用于显示，允许 0.01～1000 的夸张/压缩。 */
    private static final double MIN_Z_SCALE = 0.01d;
    private static final double MAX_Z_SCALE = 1000.0d;
    /** 工程坐标原点的宽松有限范围；超出说明坐标单位或 CRS 明显不对。 */
    private static final double MAX_HORIZONTAL_ORIGIN = 1.0e9d;
    private static final double MAX_VERTICAL_ORIGIN = 1.0e7d;

    private final ObjectMapper objectMapper;

    public JacksonDeliveryCatalogReader(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public DeliveryCatalog read(byte[] bytes) {
        JsonNode root;
        try {
            root = objectMapper.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(bytes);
        } catch (IOException e) {
            throw error(null, "catalog.json", "JSON 可解析", null, "JSON_PARSE_ERROR",
                    "catalog.json 解析失败：" + e.getMessage());
        }
        if (root == null || !root.isObject()) {
            throw error(null, "catalog.json", "JSON 对象", null, "NOT_OBJECT",
                    "catalog.json 根节点必须是对象");
        }

        String schemaVersion = text(root, "schema_version");
        if (schemaVersion == null) {
            // 旧目录方言没有 schema_version；给出可定位的明确拒绝，而不是 NPE。
            throw error(null, "schema_version", "1.x", null, "OLD_DIALECT_NOT_SUPPORTED",
                    "缺少 schema_version，疑似旧目录方言；首版只接收 schema_version=1.x 的正式包");
        }
        if (!SCHEMA_VERSION.matcher(schemaVersion).matches()) {
            throw error(null, "schema_version", "1.x", schemaVersion, "SCHEMA_VERSION_UNSUPPORTED",
                    "不支持的 catalog schema_version：" + schemaVersion);
        }

        JsonNode layersNode = root.get("layers");
        if (layersNode == null || !layersNode.isArray() || layersNode.isEmpty()) {
            String reason = root.has("objects") || root.has("models")
                    ? "OLD_DIALECT_NOT_SUPPORTED" : "LAYERS_MISSING";
            throw error(null, "layers", "非空数组", layersNode == null ? null : layersNode.toString(),
                    reason, reason.equals("OLD_DIALECT_NOT_SUPPORTED")
                            ? "catalog 使用 objects/models 旧方言；首版只接收 layers"
                            : "catalog.json 缺少 layers 数组");
        }

        List<DeliveryLayer> layers = new ArrayList<>();
        Set<String> codes = new HashSet<>();
        Set<Integer> indices = new HashSet<>();
        for (int i = 0; i < layersNode.size(); i++) {
            layers.add(readLayer(layersNode.get(i), i, codes, indices));
        }
        layers.sort(Comparator.comparingInt(DeliveryLayer::layerIndex));
        // 层序必须从 1 连续；缺层会让前端图例和剖面对象顺序错乱。
        for (int expected = 1; expected <= layers.size(); expected++) {
            if (!indices.contains(expected)) {
                throw error(null, "layers[].index", "1.." + layers.size(),
                        "缺少 " + expected, "LAYER_INDEX_NOT_CONTINUOUS",
                        "层序必须从 1 连续，当前缺少 " + expected);
            }
        }

        JsonNode origin = root.get("origin_restore");
        if (origin == null || !origin.isObject()) {
            throw error(null, "origin_restore", "包含三原点", null, "ORIGIN_MISSING",
                    "catalog.json 缺少 origin_restore");
        }
        double originX = finite(origin, "x_origin_m", null, "origin_restore.x_origin_m");
        double originY = finite(origin, "y_origin_m", null, "origin_restore.y_origin_m");
        double originZ = finite(origin, "z_origin_m", null, "origin_restore.z_origin_m");
        if (Math.abs(originX) > MAX_HORIZONTAL_ORIGIN || Math.abs(originY) > MAX_HORIZONTAL_ORIGIN) {
            throw error(null, "origin_restore", "|x|,|y| <= " + MAX_HORIZONTAL_ORIGIN,
                    "x=" + originX + ", y=" + originY, "ORIGIN_RANGE_INVALID",
                    "工程原点水平坐标超出合理范围，请检查 CRS/单位");
        }
        if (Math.abs(originZ) > MAX_VERTICAL_ORIGIN) {
            throw error(null, "origin_restore.z_origin_m", "|z| <= " + MAX_VERTICAL_ORIGIN,
                    originZ, "ORIGIN_RANGE_INVALID", "工程原点标高超出合理范围，请检查高程基准");
        }

        JsonNode recommendation = origin.get("display_recommendation");
        if (recommendation == null || !recommendation.isObject()
                || !recommendation.has("z_scale")) {
            throw error(null, "origin_restore.display_recommendation.z_scale",
                    "有限数值", null, "Z_SCALE_MISSING",
                    "catalog.json 缺少 display_recommendation.z_scale");
        }
        double zScale = finite(recommendation, "z_scale", null,
                "origin_restore.display_recommendation.z_scale");
        if (zScale < MIN_Z_SCALE || zScale > MAX_Z_SCALE) {
            throw error(null, "origin_restore.display_recommendation.z_scale",
                    MIN_Z_SCALE + ".." + MAX_Z_SCALE, zScale, "Z_SCALE_RANGE_INVALID",
                    "显示倍率超出合理区间");
        }

        String variant = text(root, "variant");
        return new DeliveryCatalog(schemaVersion, variant, layers, originX, originY, originZ, zScale);
    }

    private DeliveryLayer readLayer(JsonNode node, int position, Set<String> codes,
                                    Set<Integer> indices) {
        if (node == null || !node.isObject()) {
            throw error(null, "layers[" + position + "]", "对象", null, "LAYER_NOT_OBJECT",
                    "layers 元素必须是对象");
        }
        String code = text(node, "code");
        if (code == null || !CODE.matcher(code).matches()) {
            throw error(code, "layers[" + position + "].code",
                    "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", code, "CODE_INVALID",
                    "对象编码不合法");
        }
        if (!codes.add(code)) {
            throw error(code, "layers[" + position + "].code", "版本内唯一", code, "CODE_DUPLICATE",
                    "对象编码重复：" + code);
        }

        int index = integer(node, "index", code, "layers[" + position + "].index");
        if (index <= 0) {
            throw error(code, "layers[" + position + "].index", "> 0", index, "INDEX_INVALID",
                    "层序必须大于 0");
        }
        if (!indices.add(index)) {
            throw error(code, "layers[" + position + "].index", "版本内唯一", index,
                    "INDEX_DUPLICATE", "层序重复：" + index);
        }

        String name = text(node, "name_cn");
        if (name == null || name.isBlank() || name.length() > 160) {
            throw error(code, "layers[" + position + "].name_cn", "1..160 字符", name,
                    "NAME_INVALID", "层名缺失或过长");
        }

        String kind = text(node, "kind");
        if (kind != null && kind.length() > 40) {
            throw error(code, "layers[" + position + "].kind", "<= 40 字符", kind,
                    "KIND_INVALID", "kind 过长");
        }

        String color = text(node, "color_hex");
        if (color == null || !COLOR.matcher(color).matches()) {
            throw error(code, "layers[" + position + "].color_hex", "#RRGGBB", color,
                    "COLOR_INVALID", "颜色必须是 #RRGGBB");
        }

        // 首版不接收 VTU、z20、合并场景和旧目录方言：只要 catalog 引用它们就明确拒绝。
        if (node.has("vtu") || node.has("vtu_path") || node.has("vtu_glb")) {
            throw error(code, "layers[" + position + "].vtu", "首版不接收 VTU", "present",
                    "VTU_NOT_SUPPORTED", "W2 首版只登记渲染轨与闭合壳，VTU 留给后续版本");
        }

        String renderPath = nestedPath(node, "glb", code, "layers[" + position + "].glb.path",
                "OLD_DIALECT_NOT_SUPPORTED");
        String shellPath = nestedPath(node, "shell_glb", code,
                "layers[" + position + "].shell_glb.path", "OLD_DIALECT_NOT_SUPPORTED");

        if (renderPath == null) {
            throw error(code, "layers[" + position + "].glb.path", "非空路径", null,
                    "RENDER_PATH_MISSING", "缺少渲染轨 glb.path");
        }
        if (shellPath == null) {
            throw error(code, "layers[" + position + "].shell_glb.path", "非空路径", null,
                    "SHELL_PATH_MISSING", "缺少闭合壳 shell_glb.path");
        }
        String renderNormalized = PackagePaths.normalize(renderPath);
        String shellNormalized = PackagePaths.normalize(shellPath);
        requireSupportedGlbPath(code, renderNormalized, "layers[" + position + "].glb.path", true);
        requireSupportedGlbPath(code, shellNormalized, "layers[" + position + "].shell_glb.path", false);

        String expectedShell = "shells/" + code + "_shell.glb";
        if (!expectedShell.equals(shellNormalized)) {
            throw error(code, "layers[" + position + "].shell_glb.path", expectedShell,
                    shellNormalized, "SHELL_PATH_INVALID",
                    "闭合壳路径必须遵循 shells/<code>_shell.glb 约定");
        }

        return new DeliveryLayer(code, index, name.trim(), kind, color.toLowerCase(),
                renderNormalized, shellNormalized);
    }

    private void requireSupportedGlbPath(String code, String path, String field, boolean render) {
        String fileName = PackagePaths.fileName(path);
        if (path.contains("z20/") || fileName.endsWith("_z20.glb")) {
            throw error(code, field, "真实比例 GLB（不含 z20/）", path,
                    "Z20_NOT_SUPPORTED", "首版不接收 z20/ 显示放大副本，请提供真实比例 GLB");
        }
        if ("model_combined.glb".equals(fileName) || path.contains("model_combined")) {
            throw error(code, field, "逐层 GLB", path, "MERGED_SCENE_NOT_SUPPORTED",
                    "首版不接收合并场景 model_combined.glb，请提供逐层 GLB");
        }
        if (!fileName.toLowerCase().endsWith(".glb")) {
            throw error(code, field, "*.glb", path, "GLB_EXTENSION_INVALID",
                    render ? "渲染轨必须是 GLB" : "闭合壳必须是 GLB");
        }
    }

    /** 读取 {@code parent.child.path} 形式的嵌套路径；旧方言用 render_glb/shell_glb 直接给字符串。 */
    private String nestedPath(JsonNode node, String objectKey, String code, String field,
                              String oldDialectReason) {
        JsonNode object = node.get(objectKey);
        if (object != null && object.isObject()) {
            String path = text(object, "path");
            return path == null || path.isBlank() ? null : path;
        }
        if (object != null && object.isTextual()) {
            // 旧方言把 glb 直接写成字符串，而不是 {path: ...}
            throw error(code, field, objectKey + ".path 对象", object.asText(),
                    oldDialectReason, "疑似旧目录方言：请使用 " + objectKey + ".path");
        }
        if (node.has(objectKey + "_path") || node.has("render_glb") || node.has("shell_glb_path")) {
            throw error(code, field, objectKey + ".path 对象", node.toString(),
                    oldDialectReason, "疑似旧目录方言：请使用 " + objectKey + ".path");
        }
        return null;
    }

    private double finite(JsonNode parent, String key, String code, String field) {
        JsonNode node = parent.get(key);
        if (node == null || !node.isNumber() || !Double.isFinite(node.asDouble())) {
            throw error(code, field, "有限数值", node == null ? null : node.asText(),
                    "NUMBER_INVALID", "字段必须是有限数值");
        }
        return node.asDouble();
    }

    private int integer(JsonNode parent, String key, String code, String field) {
        JsonNode node = parent.get(key);
        if (node == null || !node.isIntegralNumber()) {
            throw error(code, field, "整数", node == null ? null : node.asText(),
                    "INTEGER_INVALID", "字段必须是整数");
        }
        return node.asInt();
    }

    private String text(JsonNode parent, String key) {
        JsonNode node = parent.get(key);
        return node != null && node.isTextual() ? node.asText() : null;
    }

    private static DomainException error(String objectCode, String field, Object expected,
                                         Object actual, String reason, String message) {
        return new DomainException(ErrorCode.PACKAGE_INVALID, message,
                List.of(new FieldIssue(objectCode, field, "catalog.json",
                        expected == null ? null : String.valueOf(expected),
                        actual == null ? null : String.valueOf(actual),
                        reason)));
    }
}
