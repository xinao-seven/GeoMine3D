package com.geomine3d.controller.bookmark.dto;

import com.geomine3d.service.bookmark.Point2;

/** 二维工程坐标（米）。请求中用包装类型以便区分“缺失”和 0。 */
public record Point2View(Double x, Double y) {

    public Point2 toDomain() {
        return new Point2(x, y);
    }
}
