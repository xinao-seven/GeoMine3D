package com.geomine3d.common.domain;

import java.util.List;
import java.util.regex.Pattern;

/**
 * 领域字段校验的公共入口。所有失败都抛出 {@link DomainException}（INVALID_REQUEST），
 * 并携带字段路径，便于前端定位。
 */
public final class Validators {

    private static final Pattern COLOR_HEX = Pattern.compile("^#[0-9A-Fa-f]{6}$");
    private static final Pattern ASSET_CODE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$");

    private Validators() {
    }

    public static String requireText(String value, String field, int maxLength) {
        String normalized = value == null ? "" : value.trim();
        if (normalized.isEmpty() || normalized.length() > maxLength) {
            throw DomainException.invalid(field + " 长度必须在 1.." + maxLength + " 之间",
                    List.of(FieldIssue.of(field, "1.." + maxLength, normalized.length(), "LENGTH_INVALID")));
        }
        return normalized;
    }

    public static String optionalText(String value, String field, int maxLength) {
        if (value == null) {
            return null;
        }
        String normalized = value.trim();
        if (normalized.length() > maxLength) {
            throw DomainException.invalid(field + " 长度不能超过 " + maxLength,
                    List.of(FieldIssue.of(field, "<= " + maxLength, normalized.length(), "LENGTH_INVALID")));
        }
        return normalized;
    }

    public static String requireColorHex(String value) {
        if (value == null || !COLOR_HEX.matcher(value).matches()) {
            throw DomainException.invalid("colorHex 必须为 #RRGGBB",
                    List.of(FieldIssue.of("colorHex", "#RRGGBB", value, "FORMAT_INVALID")));
        }
        // 统一小写，避免同一颜色出现两种字符串形式
        return value.toLowerCase();
    }

    public static String requireAssetCode(String value) {
        if (value == null || !ASSET_CODE.matcher(value).matches()) {
            throw DomainException.invalid("code 必须以字母或数字开头，且只含字母、数字、_ . -，长度 1..64",
                    List.of(FieldIssue.of("code", "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value,
                            "FORMAT_INVALID")));
        }
        return value;
    }

    public static int requireLayerIndex(int value) {
        if (value <= 0) {
            throw DomainException.invalid("layerIndex 必须大于 0",
                    List.of(FieldIssue.of("layerIndex", "> 0", value, "RANGE_INVALID")));
        }
        return value;
    }
}
