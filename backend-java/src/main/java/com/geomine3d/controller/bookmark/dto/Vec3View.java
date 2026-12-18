package com.geomine3d.controller.bookmark.dto;

import com.geomine3d.service.bookmark.Point3;

/** 三维工程坐标（米），z 为真实标高。 */
public record Vec3View(Double x, Double y, Double z) {

    public Point3 toDomain() {
        return new Point3(x, y, z);
    }
}
