package com.geomine3d.service.bookmark;

import java.time.Instant;
import java.util.List;

/**
 * 剖面书签（BREAKDOWN §2.2 P0-6）。
 *
 * <p>书签按项目和模型版本保存剖面端点、走廊半宽、保留侧、显示倍率、相机位姿和图层状态。
 * {@code modelVersionId} 在保存时固定：之后发布新版本不会改变旧书签的读取目标，
 * 恢复时按该历史版本读取资产与分析结果。</p>
 *
 * <p>书签是个人视图状态：每个账户只能读写自己的书签；ADMIN 可读全部以便审计。</p>
 */
public record SectionBookmark(
        long id,
        long projectId,
        long modelVersionId,
        long ownerId,
        String name,
        Point2 a,
        Point2 b,
        double corridorHalfWidthM,
        RetainedSide retainedSide,
        double displayZScale,
        CameraState camera,
        List<LayerState> layerStates,
        Instant createdAt,
        Instant updatedAt
) {
    public SectionBookmark {
        layerStates = layerStates == null ? List.of() : List.copyOf(layerStates);
    }
}
