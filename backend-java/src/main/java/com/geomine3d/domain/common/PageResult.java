package com.geomine3d.domain.common;

import java.util.List;

/**
 * 通用分页结果。REST 层再包装为 {@code {data, meta:{page,pageSize,total}}}。
 */
public record PageResult<T>(List<T> items, int page, int pageSize, long total) {

    public PageResult {
        items = List.copyOf(items);
    }
}
