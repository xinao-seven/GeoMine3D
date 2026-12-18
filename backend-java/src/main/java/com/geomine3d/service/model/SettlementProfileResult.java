package com.geomine3d.service.model;

import java.util.List;

/**
 * 沿勘探线采样的下沉曲线（P4）。
 *
 * <p>约定：{@code s} 为从 A 端沿线的里程（m，范围 [0, lengthM]），
 * {@code dz} 为竖向位移（m，负值表示下沉）。source 固定标注 Java 沉陷场资产
 * 与“模拟数据（非实测）”，前端必须原样展示，不能改写成实测结论。</p>
 */
public record SettlementProfileResult(
        long fieldId,
        String fieldName,
        String layer,
        int stageIndex,
        double stageMonths,
        String stageLabel,
        double ax,
        double ay,
        double bx,
        double by,
        double lengthM,
        String direction,
        String directionLabel,
        String source,
        String dataKind,
        String unit,
        int sampleCount,
        double minDzM,
        double maxAbsDzM,
        List<Point> points
) {
    public record Point(double s, double dz) {
    }
}
