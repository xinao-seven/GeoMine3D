package com.geomine3d.service.preference;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.Map;

/**
 * 个人视觉参数。representation 保存按版本校验的类别、对象覆盖和一键组合。
 *
 * @param displayZScale       Z 轴显示缩放倍数（1..200）
 * @param hoverLabelEnabled   是否显示悬停标签
 * @param hoverLabelContent   标签内容：name | nameType | nameTypeElevation
 * @param backgroundEnabled   是否绘制场景背景
 * @param backgroundColor     背景色 #rrggbb（关闭时仍保留，便于再次开启）
 * @param gridEnabled         是否显示地面网格
 * @param reservedGroups      扩展分组，兼容 V6 文档
 */
public record VisualPreferences(
        double displayZScale,
        boolean hoverLabelEnabled,
        String hoverLabelContent,
        boolean backgroundEnabled,
        String backgroundColor,
        boolean gridEnabled,
        Map<String, JsonNode> reservedGroups
) {

    /** 预留分组名；P5-2 在这些 key 下扩展字段，不新增顶层字段。 */
    public static final String GROUP_REPRESENTATION = "representation";
    public static final String GROUP_SCALAR_COLORING = "scalarColoring";
    public static final String GROUP_OPACITY_MAPPING = "opacityMapping";
    public static final String GROUP_FEATURE_ANGLE = "featureAngle";
    public static final String GROUP_LABELS = "labels";
    public static final String GROUP_SCALAR_LEGEND = "scalarLegend";
    public static final String GROUP_VIEWPORT = "viewport";
    public static final String GROUP_ANIMATION = "animation";

    public VisualPreferences {
        reservedGroups = reservedGroups == null ? Map.of() : Map.copyOf(reservedGroups);
    }
}
