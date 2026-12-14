package com.geomine3d.domain.preference;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.Map;

/**
 * 个人视觉参数（P5-1）。
 *
 * <p>前四项对应设置模态框第一版暴露的控件；{@code reservedGroups} 是 P5-2
 * 预留的扩展分组（representation、标量着色、透明度映射、特征角），
 * 本期只做结构保存与对象类型校验，不参与渲染。</p>
 *
 * @param displayZScale       Z 轴显示缩放倍数（1..200）
 * @param hoverLabelEnabled   是否显示悬停标签
 * @param hoverLabelContent   标签内容：name | nameType | nameTypeElevation
 * @param backgroundEnabled   是否绘制场景背景
 * @param backgroundColor     背景色 #rrggbb（关闭时仍保留，便于再次开启）
 * @param gridEnabled         是否显示地面网格
 * @param reservedGroups      预留分组，key 固定为四类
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

    public VisualPreferences {
        reservedGroups = reservedGroups == null ? Map.of() : Map.copyOf(reservedGroups);
    }
}
