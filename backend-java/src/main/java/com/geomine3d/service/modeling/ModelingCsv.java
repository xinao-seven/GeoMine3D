package com.geomine3d.service.modeling;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

/**
 * 规范化 CSV 的序列化与哈希工具。
 *
 * <p>输出格式固定，保证同一输入产生完全相同的字节，便于任务幂等与验收比对：</p>
 * <ul>
 *   <li>UTF-8、LF 换行、末尾保留一个换行；</li>
 *   <li>表头与列序使用 {@link ModelingContract} 的固定定义；</li>
 *   <li>数值最多 6 位小数并去掉尾随零，避免浮点尾数污染；</li>
 *   <li>含逗号、引号或换行的字段按 RFC 4180 加引号。</li>
 * </ul>
 */
final class ModelingCsv {

    private static final int MAX_SCALE = 6;
    private static final HexFormat HEX = HexFormat.of();

    private ModelingCsv() {
    }

    /** 规范化位置表：{@code borehole_id,x,y,z}。 */
    static String locationCsv(List<NormalizedBorehole> boreholes) {
        StringBuilder builder = new StringBuilder();
        builder.append(String.join(",", ModelingContract.LOCATION_COLUMNS)).append('\n');
        for (NormalizedBorehole hole : boreholes) {
            builder.append(escape(hole.boreholeId())).append(',')
                    .append(formatNumber(hole.x())).append(',')
                    .append(formatNumber(hole.y())).append(',')
                    .append(formatNumber(hole.z())).append('\n');
        }
        return builder.toString();
    }

    /** 规范化层段表：{@code borehole_id,layer_name,top_depth,bottom_depth}。 */
    static String strataCsv(List<NormalizedBorehole> boreholes) {
        StringBuilder builder = new StringBuilder();
        builder.append(String.join(",", ModelingContract.STRATA_COLUMNS)).append('\n');
        for (NormalizedBorehole hole : boreholes) {
            for (NormalizedInterval interval : hole.intervals()) {
                builder.append(escape(hole.boreholeId())).append(',')
                        .append(escape(interval.layerName())).append(',')
                        .append(formatNumber(interval.topDepthM())).append(',')
                        .append(formatNumber(interval.bottomDepthM())).append('\n');
            }
        }
        return builder.toString();
    }

    /**
     * 数值的规范文本：最多 6 位小数（四舍五入到微米），去掉尾随零。
     * 例如 {@code 1251.20 -> "1251.2"}、{@code 0.0 -> "0"}。
     */
    static String formatNumber(double value) {
        if (!Double.isFinite(value)) {
            // 校验阶段已拒绝非有限数；这里兜底避免把 NaN/Infinity 写进建模输入
            throw new IllegalArgumentException("规范化数值必须是有限数");
        }
        BigDecimal decimal = BigDecimal.valueOf(value)
                .setScale(MAX_SCALE, RoundingMode.HALF_UP)
                .stripTrailingZeros();
        String text = decimal.toPlainString();
        return "-0".equals(text) ? "0" : text;
    }

    /** RFC 4180 字段转义；空字符串保持空。 */
    static String escape(String value) {
        if (value == null || value.isEmpty()) {
            return "";
        }
        boolean needsQuote = value.indexOf(',') >= 0 || value.indexOf('"') >= 0
                || value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0
                || !value.equals(value.trim());
        if (!needsQuote) {
            return value;
        }
        return '"' + value.replace("\"", "\"\"") + '"';
    }

    /** 计算 UTF-8 字节的 SHA-256，返回小写十六进制。 */
    static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HEX.formatHex(digest.digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            // JDK 必须提供 SHA-256；缺失属于运行环境错误
            throw new IllegalStateException("当前 JDK 不支持 SHA-256", e);
        }
    }

    static byte[] utf8(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
