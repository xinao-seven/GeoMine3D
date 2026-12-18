package com.geomine3d.common.web;

/**
 * 成功响应包装：实体为 {@code {data}}，列表为 {@code {data, meta}}（BREAKDOWN §2.1）。
 */
public record ApiResponse<T>(T data, PageMeta meta) {

    public static <T> ApiResponse<T> of(T data) {
        return new ApiResponse<>(data, null);
    }

    public static <T> ApiResponse<T> ofPage(T data, PageMeta meta) {
        return new ApiResponse<>(data, meta);
    }
}
