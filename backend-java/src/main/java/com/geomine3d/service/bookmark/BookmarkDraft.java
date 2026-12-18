package com.geomine3d.service.bookmark;

import java.util.List;

/**
 * 书签写入载荷（POST/PUT 共用）。空值语义由 {@link BookmarkService} 统一解释：
 * {@code corridorHalfWidthM=null} 取默认 300 m，{@code displayZScale=null} 取版本显示倍率。
 */
public record BookmarkDraft(
        Long modelVersionId,
        String name,
        Point2 a,
        Point2 b,
        Double corridorHalfWidthM,
        String retainedSide,
        Double displayZScale,
        CameraState camera,
        List<LayerState> layerStates
) {
}
