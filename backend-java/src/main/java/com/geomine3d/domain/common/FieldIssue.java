package com.geomine3d.domain.common;

/**
 * 可逐项定位的字段级问题（BREAKDOWN §2.1 的 details 元素）。
 *
 * <p>例如交付包缺文件时会带 objectCode/path；W1 的项目、版本、资产校验也会用它
 * 指出具体字段，便于前端定位。</p>
 */
public record FieldIssue(
        String objectCode,
        String field,
        String path,
        String expected,
        String actual,
        String reason
) {
    public static FieldIssue of(String field, String reason) {
        return new FieldIssue(null, field, null, null, null, reason);
    }

    public static FieldIssue of(String field, Object expected, Object actual, String reason) {
        return new FieldIssue(null, field, null,
                expected == null ? null : String.valueOf(expected),
                actual == null ? null : String.valueOf(actual),
                reason);
    }
}
