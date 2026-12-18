package com.geomine3d.common.web;

import com.geomine3d.common.domain.DomainException;

/**
 * 解析 HTTP If-Match 头中的项目修订号。允许 {@code 3}、{@code "3"}、{@code W/"3"}。
 */
public final class IfMatchHeader {

    private IfMatchHeader() {
    }

    public static Long parseRevision(String header) {
        if (header == null || header.isBlank()) {
            return null;
        }
        String value = header.trim();
        if (value.startsWith("W/")) {
            value = value.substring(2).trim();
        }
        if (value.length() >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
            value = value.substring(1, value.length() - 1);
        }
        if ("*".equals(value)) {
            return null;
        }
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            throw DomainException.invalid("If-Match 必须是项目修订号");
        }
    }
}
