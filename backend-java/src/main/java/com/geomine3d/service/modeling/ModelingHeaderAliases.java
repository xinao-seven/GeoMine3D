package com.geomine3d.service.modeling;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * 表头字段别名与规范化。
 *
 * <p>契约字段名与真实源数据的中文表头映射到同一内部字段，列序不敏感：</p>
 * <ul>
 *   <li>{@code borehole_id} ← {@code borehole_id} / {@code 钻孔名称} / {@code 孔号} / {@code 钻孔编号} / {@code name}</li>
 *   <li>{@code x} / {@code y} / {@code z} 保持原字段名</li>
 *   <li>{@code layer_name} ← {@code layer_name} / {@code 地层名称} / {@code 层名} / {@code 标准层名称}</li>
 *   <li>{@code top_depth} ← {@code top_depth} / {@code 层顶埋深} / {@code 层顶深度} / {@code 深度}</li>
 *   <li>{@code bottom_depth} ← {@code bottom_depth} / {@code 层底埋深} / {@code 层底深度} / {@code 厚度}</li>
 * </ul>
 *
 * <p>{@code 深度/厚度} 是旧中文表的歧义列名：在 M01 里先归一为
 * {@code top_depth/bottom_depth} 列，再由校验器按整表数据推断是
 * {@code top_bottom} 还是 {@code bottom_thickness} 语义。这样既能吃下
 * “标准建模表”（深度=层底、厚度=层厚），也不会把规范的层顶/层底表读错。</p>
 */
final class ModelingHeaderAliases {

    /** 去掉表头末尾的单位括号，例如 {@code 深度（m）}、{@code x(m)}。 */
    private static final Pattern UNIT_SUFFIX = Pattern.compile("[（(][^）)]*[)）]\\s*$");

    private ModelingHeaderAliases() {
    }

    /**
     * 把原始表头单元格映射到契约字段名。
     *
     * @return 契约字段名；未知列返回小写后的原名，供“忽略额外列”逻辑使用
     */
    static String canonical(String raw) {
        String name = normalize(raw);
        return switch (name) {
            case "borehole_id", "钻孔名称", "孔号", "钻孔编号", "name" -> "borehole_id";
            case "x" -> "x";
            case "y" -> "y";
            case "z" -> "z";
            case "layer_name", "地层名称", "层名", "标准层名称" -> "layer_name";
            case "top_depth", "层顶埋深", "层顶深度", "深度" -> "top_depth";
            case "bottom_depth", "层底埋深", "层底深度", "厚度" -> "bottom_depth";
            default -> name;
        };
    }

    /** 是否为歧义的中文深度列；是则校验器需要推断整表方言。 */
    static boolean isLegacyDepthHeader(String raw) {
        String name = normalize(raw);
        return "深度".equals(name) || "厚度".equals(name);
    }

    /** 缺列诊断中展示的可接受表头，兼顾契约名与中文别名。 */
    static String displayName(String canonical) {
        return switch (canonical) {
            case "borehole_id" -> "borehole_id / name / 钻孔名称 / 孔号 / 钻孔编号";
            case "layer_name" -> "layer_name / 地层名称 / 层名 / 标准层名称";
            case "top_depth" -> "top_depth / 层顶埋深 / 层顶深度 / 深度";
            case "bottom_depth" -> "bottom_depth / 层底埋深 / 层底深度 / 厚度";
            default -> canonical;
        };
    }

    /** 表头规范化：去 BOM、去单位括号、去首尾空白、英文转小写。 */
    static String normalize(String raw) {
        String text = raw == null ? "" : raw.trim();
        if (!text.isEmpty() && text.charAt(0) == '﻿') {
            text = text.substring(1).trim();
        }
        text = UNIT_SUFFIX.matcher(text).replaceFirst("").trim();
        return text.toLowerCase(Locale.ROOT);
    }

    /** 把一行表头映射为规范化列名集合，供 XLSX 选表/选表头使用。 */
    static List<String> canonicalRow(List<String> cells) {
        List<String> names = new ArrayList<>(cells.size());
        for (String cell : cells) {
            names.add(canonical(cell));
        }
        return names;
    }
}
