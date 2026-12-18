package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 建模引擎的 4 个几何参数与外部修正开关（M02 的 {@code params.json} 契约）。
 *
 * <p>字段名与 Python 引擎完全一致，不做别名：{@code gridSpacing}、{@code margin}、
 * {@code pinchThreshold}、{@code displayScale}、{@code externalCorrections}。
 * 默认值 200/0/0.15/20/on 是论文 12-04 交付的逐字节复现口径：引擎的
 * {@code margin} 语义是“冻结范围之外额外外扩”，论文口径固定为 0，不能沿用
 * UI 侧的 200 m 外扩习惯。默认参数必须产出 {@code thesisProfile=true}。</p>
 *
 * <p>Java 侧在提交任务时先做与引擎相同的范围校验，非法参数直接返回
 * {@code MODELING_INPUT_INVALID}（422），避免把明显错误的任务送进容器。</p>
 */
public record ModelingParameters(
        double gridSpacing,
        double margin,
        double pinchThreshold,
        double displayScale,
        String externalCorrections
) {

    public static final double DEFAULT_GRID_SPACING = 200.0d;
    /** 引擎论文口径：冻结范围之外不再外扩（不是 UI 习惯的 200 m 缓冲）。 */
    public static final double DEFAULT_MARGIN = 0.0d;
    public static final double DEFAULT_PINCH_THRESHOLD = 0.15d;
    public static final double DEFAULT_DISPLAY_SCALE = 20.0d;
    public static final String DEFAULT_EXTERNAL_CORRECTIONS = "on";

    public ModelingParameters {
        externalCorrections = externalCorrections == null
                ? DEFAULT_EXTERNAL_CORRECTIONS
                : externalCorrections.trim().toLowerCase();
    }

    /** 论文 B 管线默认口径。 */
    public static ModelingParameters defaults() {
        return new ModelingParameters(DEFAULT_GRID_SPACING, DEFAULT_MARGIN,
                DEFAULT_PINCH_THRESHOLD, DEFAULT_DISPLAY_SCALE, DEFAULT_EXTERNAL_CORRECTIONS);
    }

    /**
     * 从请求 JSON 对象解析参数；缺省字段取默认值。
     *
     * <p>只接受 JSON 数字/布尔/字符串；字符串数字或布尔型几何参数按非法处理，
     * 与引擎“字段必须是对应类型”的口径一致。</p>
     */
    public static ModelingParameters fromMap(Map<String, Object> raw) {
        Map<String, Object> data = raw == null ? Map.of() : raw;
        ModelingParameters parameters = new ModelingParameters(
                number(data, "gridSpacing", DEFAULT_GRID_SPACING),
                number(data, "margin", DEFAULT_MARGIN),
                number(data, "pinchThreshold", DEFAULT_PINCH_THRESHOLD),
                number(data, "displayScale", DEFAULT_DISPLAY_SCALE),
                corrections(data.get("externalCorrections")));
        parameters.validate();
        return parameters;
    }

    /** 规范化 JSON 对象，供落库、审计与写入 params.json。 */
    public Map<String, Object> toMap() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("gridSpacing", gridSpacing);
        map.put("margin", margin);
        map.put("pinchThreshold", pinchThreshold);
        map.put("displayScale", displayScale);
        map.put("externalCorrections", externalCorrections);
        return map;
    }

    /** 与 Python {@code gpr_engine.config._validate} 相同的范围与枚举校验。 */
    public void validate() {
        requireRange("gridSpacing", gridSpacing, 50.0d, 1000.0d);
        requireRange("margin", margin, 0.0d, 5000.0d);
        requireRange("pinchThreshold", pinchThreshold, 0.0d, 10.0d);
        requireRange("displayScale", displayScale, 1.0d, 100.0d);
        if (!"on".equals(externalCorrections) && !"off".equals(externalCorrections)) {
            throw paramsInvalid("externalCorrections", "\"on\" 或 \"off\"",
                    externalCorrections, "参数 externalCorrections 只能是 on/off");
        }
    }

    private static void requireRange(String field, double value, double min, double max) {
        if (!Double.isFinite(value) || value < min || value > max) {
            throw paramsInvalid(field, min + ".." + max, value,
                    "参数 " + field + " 必须在 " + min + ".." + max + " 之间");
        }
    }

    private static double number(Map<String, Object> data, String field, double fallback) {
        Object value = data.get(field);
        if (value == null) {
            return fallback;
        }
        if (value instanceof Boolean || !(value instanceof Number number)) {
            throw paramsInvalid(field, "数字", value, "参数 " + field + " 必须是数字");
        }
        return number.doubleValue();
    }

    private static String corrections(Object value) {
        if (value == null) {
            return DEFAULT_EXTERNAL_CORRECTIONS;
        }
        if (value instanceof Boolean bool) {
            return bool ? "on" : "off";
        }
        if (value instanceof String text) {
            String normalized = text.trim().toLowerCase();
            if ("on".equals(normalized) || "off".equals(normalized)) {
                return normalized;
            }
        }
        throw paramsInvalid("externalCorrections", "\"on\" 或 \"off\"", value,
                "参数 externalCorrections 只能是 on/off");
    }

    private static DomainException paramsInvalid(String field, String expected, Object actual,
                                                 String message) {
        return new DomainException(ErrorCode.MODELING_INPUT_INVALID, message,
                java.util.List.of(new FieldIssue(null, field, "params", expected,
                        actual == null ? null : String.valueOf(actual), "PARAMS_INVALID")));
    }
}
