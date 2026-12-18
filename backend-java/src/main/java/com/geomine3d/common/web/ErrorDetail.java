package com.geomine3d.common.web;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 字段级错误明细。即使字段为空也保留键（例如 {@code "actual": null}），
 * 与 BREAKDOWN §2.1 的 details 示例一致。
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
public record ErrorDetail(
        String objectCode,
        String field,
        String path,
        String expected,
        String actual,
        String reason
) {
}
