package com.geomine3d.importer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.packageimport.BoreholeSnapshot;
import com.geomine3d.service.packageimport.BoreholeSnapshotHole;
import com.geomine3d.service.packageimport.BoreholeSnapshotSegment;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 钻孔快照 JSON 契约解析（BREAKDOWN §2.3 BoreholeSnapshot、W2-03）。
 *
 * <p>12-04 QA SQLite 由 {@code scripts/export_borehole_snapshot.py} 只读导出为本契约。
 * 孔编码在快照内唯一，层段序号在孔内唯一；同名层可重复、允许零厚层段。
 * 深度全部是自孔口向下的正米，标高由 {@code collar.z - depth} 派生，不写进快照。</p>
 */
@Component
public class JacksonBoreholeSnapshotReader implements com.geomine3d.service.packageimport.BoreholeSnapshotReader {

    private static final Pattern CODE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$");
    private static final Pattern COLOR = Pattern.compile("^#[0-9A-Fa-f]{6}$");
    private static final int MAX_HOLES = 5000;
    private static final int MAX_SEGMENTS = 200_000;
    /** 与 M01 {@code DEPTH_ROUNDING_EPSILON} 一致：只钳制浮点舍入量级。 */
    private static final double DEPTH_ROUNDING_EPSILON = 1.0e-9d;

    private final ObjectMapper objectMapper;

    public JacksonBoreholeSnapshotReader(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public BoreholeSnapshot read(byte[] bytes) {
        JsonNode root;
        try {
            root = objectMapper.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(bytes);
        } catch (IOException e) {
            throw error(null, "boreholeSnapshot", "JSON 可解析", null, "JSON_PARSE_ERROR",
                    "钻孔快照解析失败：" + e.getMessage());
        }
        if (root == null || !root.isObject()) {
            throw error(null, "boreholeSnapshot", "JSON 对象", null, "NOT_OBJECT",
                    "钻孔快照根节点必须是对象");
        }
        String sourceRef = requiredText(root, "sourceRef", null, "sourceRef", 255);
        String crsKey = optionalText(root, "crsKey", 100);

        JsonNode holesNode = root.get("holes");
        if (holesNode == null || !holesNode.isArray()) {
            throw error(null, "holes", "数组", null, "HOLES_MISSING",
                    "钻孔快照缺少 holes 数组");
        }
        if (holesNode.size() > MAX_HOLES) {
            throw error(null, "holes", "<= " + MAX_HOLES, holesNode.size(), "TOO_MANY_HOLES",
                    "钻孔数量超过上限");
        }
        List<BoreholeSnapshotHole> holes = new ArrayList<>(holesNode.size());
        Set<String> codes = new HashSet<>();
        int totalSegments = 0;
        for (int i = 0; i < holesNode.size(); i++) {
            BoreholeSnapshotHole hole = readHole(holesNode.get(i), i, codes);
            totalSegments += hole.segments().size();
            if (totalSegments > MAX_SEGMENTS) {
                throw error(hole.code(), "holes[].segments", "<= " + MAX_SEGMENTS,
                        totalSegments, "TOO_MANY_SEGMENTS", "层段总数超过上限");
            }
            holes.add(hole);
        }
        return new BoreholeSnapshot(sourceRef, crsKey, holes);
    }

    private BoreholeSnapshotHole readHole(JsonNode node, int position, Set<String> codes) {
        if (node == null || !node.isObject()) {
            throw error(null, "holes[" + position + "]", "对象", null, "HOLE_NOT_OBJECT",
                    "holes 元素必须是对象");
        }
        String code = requiredText(node, "code", null, "holes[" + position + "].code", 64);
        if (!CODE.matcher(code).matches()) {
            throw error(code, "holes[" + position + "].code", "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}",
                    code, "CODE_INVALID", "孔编码不合法");
        }
        if (!codes.add(code)) {
            throw error(code, "holes[" + position + "].code", "快照内唯一", code, "CODE_DUPLICATE",
                    "孔编码重复：" + code);
        }
        String name = optionalText(node, "name", 160);
        JsonNode collar = node.get("collar");
        if (collar == null || !collar.isObject()) {
            throw error(code, "holes[" + position + "].collar", "包含 x/y/z", null,
                    "COLLAR_MISSING", "缺少孔口坐标 collar");
        }
        double x = finite(collar, "x", code, "holes[" + position + "].collar.x");
        double y = finite(collar, "y", code, "holes[" + position + "].collar.y");
        double z = finite(collar, "z", code, "holes[" + position + "].collar.z");
        double totalDepth = finite(node, "totalDepthM", code,
                "holes[" + position + "].totalDepthM");
        if (totalDepth < 0) {
            throw error(code, "holes[" + position + "].totalDepthM", ">= 0", totalDepth,
                    "TOTAL_DEPTH_INVALID", "孔深不能为负");
        }
        String sourceRef = requiredText(node, "sourceRef", code,
                "holes[" + position + "].sourceRef", 255);

        JsonNode segmentsNode = node.get("segments");
        if (segmentsNode == null || !segmentsNode.isArray()) {
            throw error(code, "holes[" + position + "].segments", "数组", null,
                    "SEGMENTS_MISSING", "缺少 segments 数组");
        }
        List<BoreholeSnapshotSegment> segments = new ArrayList<>(segmentsNode.size());
        Set<Integer> sequences = new HashSet<>();
        for (int s = 0; s < segmentsNode.size(); s++) {
            segments.add(readSegment(segmentsNode.get(s), position, s, code, totalDepth, sequences));
        }
        return new BoreholeSnapshotHole(code, name, x, y, z, totalDepth, sourceRef, segments);
    }

    private BoreholeSnapshotSegment readSegment(JsonNode node, int holePosition, int position,
                                                String holeCode, double totalDepth,
                                                Set<Integer> sequences) {
        String field = "holes[" + holePosition + "].segments[" + position + "]";
        if (node == null || !node.isObject()) {
            throw error(holeCode, field, "对象", null, "SEGMENT_NOT_OBJECT", "层段必须是对象");
        }
        int sequenceNo = integer(node, "sequenceNo", holeCode, field + ".sequenceNo");
        if (sequenceNo <= 0) {
            throw error(holeCode, field + ".sequenceNo", "> 0", sequenceNo,
                    "SEQUENCE_INVALID", "层段序号必须大于 0");
        }
        if (!sequences.add(sequenceNo)) {
            throw error(holeCode, field + ".sequenceNo", "孔内唯一", sequenceNo,
                    "SEQUENCE_DUPLICATE", "层段序号重复：" + sequenceNo);
        }
        String layerName = requiredText(node, "layerName", holeCode, field + ".layerName", 160);
        double top = finite(node, "topDepthM", holeCode, field + ".topDepthM");
        double bottom = finite(node, "bottomDepthM", holeCode, field + ".bottomDepthM");
        // xlsx 厚度舍入可能留下 -1e-14 量级的负顶深；导入侧用同一容差钳制，
        // 避免引擎跑完后才以 DEPTH_RANGE_INVALID 拒绝整包。
        if (top < 0 && top >= -DEPTH_ROUNDING_EPSILON) {
            top = 0.0d;
        }
        if (top < 0 || bottom < top || bottom > totalDepth) {
            throw error(holeCode, field + ".topDepthM/bottomDepthM",
                    "0 <= top <= bottom <= " + totalDepth,
                    "top=" + top + ", bottom=" + bottom, "DEPTH_RANGE_INVALID",
                    "层段深度必须满足 0 ≤ 顶深 ≤ 底深 ≤ 孔深");
        }
        String color = optionalText(node, "colorHex", 7);
        if (color != null && !COLOR.matcher(color).matches()) {
            throw error(holeCode, field + ".colorHex", "#RRGGBB", color, "COLOR_INVALID",
                    "颜色必须是 #RRGGBB");
        }
        String sourceRef = requiredText(node, "sourceRef", holeCode, field + ".sourceRef", 255);
        return new BoreholeSnapshotSegment(sequenceNo, layerName, top, bottom,
                color == null ? null : color.toLowerCase(), sourceRef);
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

    private String requiredText(JsonNode parent, String key, String code, String field, int max) {
        String value = optionalText(parent, key, max);
        if (value == null || value.isBlank()) {
            throw error(code, field, "1.." + max + " 字符", null, "TEXT_REQUIRED",
                    "字段不能为空");
        }
        return value;
    }

    private String optionalText(JsonNode parent, String key, int max) {
        JsonNode node = parent.get(key);
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isTextual() || node.asText().length() > max) {
            throw error(null, key, "<= " + max + " 字符", node.asText(), "TEXT_INVALID",
                    "字段必须是字符串且不超过 " + max + " 字符");
        }
        return node.asText();
    }

    private static DomainException error(String objectCode, String field, Object expected,
                                         Object actual, String reason, String message) {
        return new DomainException(ErrorCode.PACKAGE_INVALID, message,
                List.of(new FieldIssue(objectCode, field, "boreholeSnapshot",
                        expected == null ? null : String.valueOf(expected),
                        actual == null ? null : String.valueOf(actual),
                        reason)));
    }
}
