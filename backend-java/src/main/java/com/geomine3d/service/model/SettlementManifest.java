package com.geomine3d.service.model;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 沉陷场 manifest 解析与校验（P4）。
 *
 * <p>生成工具输出的是“manifest + float32 数组 + npz”，三者必须严格配对：
 * 数组长度、sha256、逐对象字节区间、阶段数、顶点数任何一项不符都会把旧位移场
 * 误绑到新网格上。这里在 Java 侧独立复验，不信任上传方计算的摘要。</p>
 *
 * <p>本类只做 manifest 与数组自身的结构校验；与项目/版本资产（逐对象 GLB 哈希）
 * 的绑定校验在 {@link SettlementFieldService} 中完成。</p>
 */
public final class SettlementManifest {

    public static final String SCHEMA_PREFIX = "settlement-field/";
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final HexFormat HEX = HexFormat.of();
    private static final Pattern SHA256_HEX = Pattern.compile("[0-9a-f]{64}");

    private SettlementManifest() {
    }

    /** 一个阶段（0/3/6/12 个月）。maxSubsidenceM 是该阶段全部对象的最大 |dz|，真实米。 */
    public record Stage(int index, double months, String label, double progress,
                        double maxSubsidenceM, double meanSubsidenceM,
                        int affectedVertices, double influenceRadiusM, double radiusScale) {
    }

    /** 一个对象的位移段；数组按 layer-major → stage-major → vertex-major → xyz 排列。 */
    public record Layer(String code, String glbSha256, String positionSha256, int vertexCount,
                        long byteOffset, long byteLength, long stageStrideBytes) {
    }

    public record Manifest(String fieldName, String dataKind, String declaration, Instant generatedUtc,
                           double maxSubsidenceM, List<Stage> stages, List<Layer> layers,
                           long dataByteLength, String dataSha256, String dataDtype,
                           int dataComponents, String dataLayout, String stagesJson, JsonNode root) {
    }

    /**
     * 校验上传的 manifest 与数组。{@code expectedName} 为请求里的场名（空表示不校验）。
     *
     * @throws DomainException {@link ErrorCode#SETTLEMENT_FIELD_INVALID}（HTTP 422）
     */
    public static Manifest parse(byte[] manifestBytes, byte[] dataBytes, String expectedName) {
        JsonNode root = readJson(manifestBytes);
        String schema = text(root, "schemaVersion", "manifest.schemaVersion");
        if (!schema.startsWith(SCHEMA_PREFIX)) {
            throw invalid("不支持的 manifest schemaVersion: " + schema);
        }
        String dataKind = text(root, "dataKind", "manifest.dataKind");
        if (!"simulated".equals(dataKind)) {
            throw invalid("只接受 dataKind=simulated 的模拟沉陷场（当前系统不接实测数据）");
        }
        String declaration = text(root, "declaration", "manifest.declaration");
        if (!declaration.contains("模拟")) {
            throw invalid("manifest 必须包含“模拟数据”声明");
        }
        // 位移单位必须是米；色带与图例直接按真实米展示，不能再乘显示倍率。
        if (!"m".equals(root.path("unit").asText(""))) {
            throw invalid("manifest.unit 必须为 m（米）");
        }
        String fieldName = root.path("fieldName").asText("").trim();
        if (!expectedName.isBlank() && !fieldName.isBlank() && !expectedName.equals(fieldName)) {
            throw invalid("manifest 场名 " + fieldName + " 与请求场名 " + expectedName + " 不一致");
        }
        Instant generatedUtc = parseInstant(root.path("generatedUtc").asText(""));

        JsonNode stageArray = root.path("stages");
        if (!stageArray.isArray() || stageArray.isEmpty()) {
            throw invalid("manifest 缺少 stages");
        }
        List<Stage> stages = new ArrayList<>();
        for (int i = 0; i < stageArray.size(); i += 1) {
            JsonNode node = stageArray.get(i);
            int index = node.path("index").asInt(i);
            if (index != i) {
                throw invalid("stages[" + i + "].index 必须连续: " + index);
            }
            double months = number(node, "months", "stages[" + i + "].months");
            double progress = number(node, "progress", "stages[" + i + "].progress");
            double stageMax = number(node, "maxSubsidenceM", "stages[" + i + "].maxSubsidenceM");
            if (i == 0 && (Math.abs(months) > 1e-9 || Math.abs(progress) > 1e-9
                    || Math.abs(stageMax) > 1e-9)) {
                throw invalid("第 0 阶段必须是采前全零（months/progress/maxSubsidenceM = 0）");
            }
            if (i > 0 && stageMax + 1e-6 < stages.get(i - 1).maxSubsidenceM()) {
                throw invalid("阶段最大下沉必须单调不减: stages[" + i + "]=" + stageMax);
            }
            stages.add(new Stage(index, months, node.path("label").asText(i + " 个月"), progress,
                    stageMax, number(node, "meanSubsidenceM", "stages[" + i + "].meanSubsidenceM"),
                    node.path("affectedVertices").asInt(0),
                    number(node, "influenceRadiusM", "stages[" + i + "].influenceRadiusM"),
                    number(node, "radiusScale", "stages[" + i + "].radiusScale")));
        }
        if (stages.size() < 2) {
            throw invalid("manifest 至少需要 2 个阶段");
        }

        JsonNode data = root.path("data");
        if (!data.isObject()) {
            throw invalid("manifest 缺少 data 段");
        }
        long dataByteLength = data.path("byteLength").asLong(-1);
        if (dataByteLength != dataBytes.length) {
            throw invalid("数组长度不符：manifest " + dataByteLength + " B / 实际 "
                    + dataBytes.length + " B");
        }
        String dataSha = text(data, "sha256", "manifest.data.sha256");
        requireSha256(dataSha, "manifest.data.sha256");
        if (!dataSha.equals(sha256Hex(dataBytes))) {
            throw invalid("数组 sha256 与 manifest 不一致（文件损坏或传错场）");
        }
        String dtype = data.path("dtype").asText("");
        int components = data.path("components").asInt(0);
        String layout = data.path("layout").asText("");
        if (!"float32".equals(dtype) || components != 3
                || !layout.contains("stage-major") || !layout.contains("xyz")) {
            throw invalid("数组必须是 float32、3 分量、stage-major/xyz 布局");
        }

        List<Layer> layers = parseLayers(root.path("layers"), data.path("layers"), stages.size(),
                dataBytes.length);
        int totalVertices = layers.stream().mapToInt(Layer::vertexCount).sum();
        int declaredVertices = root.path("modelPackage").path("totalVertices").asInt(totalVertices);
        if (declaredVertices != totalVertices) {
            throw invalid("modelPackage.totalVertices=" + declaredVertices
                    + " 与逐对象顶点数之和 " + totalVertices + " 不一致");
        }
        double declaredMax = root.path("maxSubsidenceM").asDouble(stages.get(stages.size() - 1)
                .maxSubsidenceM());
        if (Math.abs(declaredMax - stages.get(stages.size() - 1).maxSubsidenceM()) > 1e-6) {
            throw invalid("maxSubsidenceM 与最终阶段不一致");
        }

        return new Manifest(fieldName, dataKind, declaration, generatedUtc, declaredMax,
                List.copyOf(stages), List.copyOf(layers), dataByteLength, dataSha, dtype,
                components, layout, serializeStages(stageArray), root);
    }

    /** 读取已登记的 manifest（不再核对数组；用于剖面与详情）。 */
    public static Manifest parseStored(byte[] manifestBytes) {
        JsonNode root = readJson(manifestBytes);
        List<Stage> stages = new ArrayList<>();
        for (JsonNode node : root.path("stages")) {
            stages.add(new Stage(node.path("index").asInt(stages.size()),
                    node.path("months").asDouble(0), node.path("label").asText(""),
                    node.path("progress").asDouble(0), node.path("maxSubsidenceM").asDouble(0),
                    node.path("meanSubsidenceM").asDouble(0), node.path("affectedVertices").asInt(0),
                    node.path("influenceRadiusM").asDouble(0), node.path("radiusScale").asDouble(1)));
        }
        JsonNode data = root.path("data");
        List<Layer> layers = parseLayers(root.path("layers"), data.path("layers"),
                Math.max(1, stages.size()), data.path("byteLength").asLong(0));
        return new Manifest(root.path("fieldName").asText(""), root.path("dataKind").asText("simulated"),
                root.path("declaration").asText(""), parseInstant(root.path("generatedUtc").asText("")),
                root.path("maxSubsidenceM").asDouble(0), List.copyOf(stages), List.copyOf(layers),
                data.path("byteLength").asLong(0), data.path("sha256").asText(""),
                data.path("dtype").asText(""), data.path("components").asInt(0),
                data.path("layout").asText(""), serializeStages(root.path("stages")), root);
    }

    private static List<Layer> parseLayers(JsonNode topLayers, JsonNode dataLayers, int stageCount,
                                           long dataByteLength) {
        if (!topLayers.isArray() || topLayers.isEmpty()) {
            throw invalid("manifest 缺少 layers");
        }
        if (!dataLayers.isArray() || dataLayers.isEmpty()) {
            throw invalid("manifest 缺少 data.layers");
        }
        List<Layer> layers = new ArrayList<>();
        Set<String> codes = new HashSet<>();
        long cursor = 0;
        for (int i = 0; i < topLayers.size(); i += 1) {
            JsonNode node = topLayers.get(i);
            String code = node.path("code").asText("").trim().toUpperCase();
            if (code.isEmpty() || !codes.add(code)) {
                throw invalid("layers[" + i + "].code 为空或重复: " + code);
            }
            int count = node.path("vertexCount").asInt(0);
            if (count <= 0) {
                throw invalid("对象 " + code + " 的 vertexCount 必须 > 0");
            }
            String glbSha = node.path("glbSha256").asText("").toLowerCase();
            String positionSha = node.path("positionSha256").asText("").toLowerCase();
            requireSha256(glbSha, code + ".glbSha256");
            requireSha256(positionSha, code + ".positionSha256");
            long stageStride = node.path("stageStrideBytes").asLong((long) count * 3 * 4);
            long byteOffset = node.path("byteOffset").asLong(-1);
            long byteLength = node.path("byteLength").asLong(-1);
            if (stageStride != (long) count * 3 * 4) {
                throw invalid("对象 " + code + " 的 stageStrideBytes 必须是顶点数 × 12");
            }
            if (byteLength != stageStride * stageCount) {
                throw invalid("对象 " + code + " 的 byteLength 必须是顶点数 × 12 × 阶段数");
            }
            if (byteOffset != cursor) {
                throw invalid("对象 " + code + " 的 byteOffset 不连续: 期望 " + cursor
                        + " / 实际 " + byteOffset);
            }
            cursor += byteLength;
            layers.add(new Layer(code, glbSha, positionSha, count, byteOffset, byteLength, stageStride));
        }
        if (cursor != dataByteLength) {
            throw invalid("逐对象字节长度之和 " + cursor + " 与数组长度 " + dataByteLength + " 不一致");
        }
        // data.layers 必须与顶层 layers 一一对应：工具输出两份，任一被改都要拒绝。
        if (dataLayers.size() != layers.size()) {
            throw invalid("layers 与 data.layers 的对象数不一致");
        }
        for (int i = 0; i < dataLayers.size(); i += 1) {
            JsonNode node = dataLayers.get(i);
            String code = node.path("code").asText("").trim().toUpperCase();
            Layer expected = layers.get(i);
            if (!expected.code().equals(code)
                    || node.path("vertexCount").asInt(-1) != expected.vertexCount()
                    || node.path("byteOffset").asLong(-1) != expected.byteOffset()
                    || node.path("byteLength").asLong(-1) != expected.byteLength()
                    || node.path("stageStrideBytes").asLong(-1) != expected.stageStrideBytes()) {
                throw invalid("data.layers[" + i + "] 与 layers 不一致: " + code);
            }
        }
        return layers;
    }

    static JsonNode readJson(byte[] bytes) {
        try {
            JsonNode root = MAPPER.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(bytes);
            if (root == null || !root.isObject()) {
                throw invalid("manifest 必须是 JSON 对象");
            }
            return root;
        } catch (java.io.IOException error) {
            throw invalid("manifest 不是合法 JSON: " + error.getMessage());
        }
    }

    private static String serializeStages(JsonNode stages) {
        try {
            return MAPPER.writeValueAsString(stages);
        } catch (com.fasterxml.jackson.core.JsonProcessingException error) {
            throw invalid("序列化 stages 失败: " + error.getMessage());
        }
    }

    private static String text(JsonNode node, String field, String path) {
        JsonNode value = node.get(field);
        if (value == null || !value.isTextual() || value.asText().isBlank()) {
            throw invalid(path + " 不能为空");
        }
        return value.asText();
    }

    private static double number(JsonNode node, String field, String path) {
        JsonNode value = node.get(field);
        if (value == null || !value.isNumber()) {
            throw invalid(path + " 必须是数值");
        }
        return value.asDouble();
    }

    private static void requireSha256(String hex, String path) {
        if (hex == null || !SHA256_HEX.matcher(hex).matches()) {
            throw invalid(path + " 必须是 64 位小写十六进制 SHA-256");
        }
    }

    private static Instant parseInstant(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return OffsetDateTime.parse(value).toInstant();
        } catch (java.time.format.DateTimeParseException ignored) {
            try {
                return Instant.parse(value);
            } catch (java.time.format.DateTimeParseException error) {
                return null;
            }
        }
    }

    public static String sha256Hex(byte[] bytes) {
        try {
            return HEX.formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("JVM 缺少 SHA-256", error);
        }
    }

    public static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("JVM 缺少 SHA-256", error);
        }
    }

    static DomainException invalid(String message) {
        return new DomainException(ErrorCode.SETTLEMENT_FIELD_INVALID, message);
    }

    /** 供测试/工具以 UTF-8 读取 manifest 文本。 */
    public static byte[] utf8(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
