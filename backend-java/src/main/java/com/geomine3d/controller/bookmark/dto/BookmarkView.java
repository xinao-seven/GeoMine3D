package com.geomine3d.controller.bookmark.dto;

import com.geomine3d.service.bookmark.CameraState;
import com.geomine3d.service.bookmark.LayerState;
import com.geomine3d.service.bookmark.Point2;
import com.geomine3d.service.bookmark.Point3;
import com.geomine3d.service.bookmark.SectionBookmark;

import java.time.Instant;
import java.util.List;

/**
 * 书签视图：{@code id + BookmarkWrite 全部字段 + ownerId + updatedAt}（BREAKDOWN §2.2 P0-6）。
 * ID 均为十进制字符串，时间为 UTC。{@code modelVersionId} 是保存时固定的历史版本引用。
 */
public record BookmarkView(
        String id,
        String modelVersionId,
        String name,
        Point2View a,
        Point2View b,
        double corridorHalfWidthM,
        String retainedSide,
        double displayZScale,
        CameraView camera,
        List<LayerStateView> layerStates,
        String ownerId,
        Instant updatedAt
) {

    public static BookmarkView from(SectionBookmark bookmark) {
        return new BookmarkView(
                Long.toString(bookmark.id()),
                Long.toString(bookmark.modelVersionId()),
                bookmark.name(),
                point2(bookmark.a()),
                point2(bookmark.b()),
                bookmark.corridorHalfWidthM(),
                bookmark.retainedSide().name(),
                bookmark.displayZScale(),
                camera(bookmark.camera()),
                bookmark.layerStates().stream().map(BookmarkView::layer).toList(),
                Long.toString(bookmark.ownerId()),
                bookmark.updatedAt());
    }

    private static Point2View point2(Point2 point) {
        return new Point2View(point.x(), point.y());
    }

    private static Vec3View vec3(Point3 point) {
        return new Vec3View(point.x(), point.y(), point.z());
    }

    private static CameraView camera(CameraState camera) {
        return new CameraView(vec3(camera.positionM()), vec3(camera.targetM()),
                vec3(camera.up()), camera.zoom());
    }

    private static LayerStateView layer(LayerState state) {
        return new LayerStateView(state.objectCode(), state.visible(), state.opacity());
    }
}
