package com.geomine3d.controller.settlement.dto;

import com.geomine3d.service.model.SettlementProfileResult;

import java.util.List;

/** 沿勘探线的下沉曲线视图；dz 为负表示下沉，单位米。 */
public record SettlementProfileView(
        String fieldId,
        String fieldName,
        String layer,
        int stageIndex,
        double stageMonths,
        String stageLabel,
        Endpoint a,
        Endpoint b,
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
    public record Endpoint(double x, double y) {
    }

    public record Point(double s, double dz) {
    }

    public static SettlementProfileView from(SettlementProfileResult result) {
        return new SettlementProfileView(Long.toString(result.fieldId()), result.fieldName(),
                result.layer(), result.stageIndex(), result.stageMonths(), result.stageLabel(),
                new Endpoint(result.ax(), result.ay()), new Endpoint(result.bx(), result.by()),
                result.lengthM(), result.direction(), result.directionLabel(), result.source(),
                result.dataKind(), result.unit(), result.sampleCount(), result.minDzM(),
                result.maxAbsDzM(),
                result.points().stream().map(p -> new Point(p.s(), p.dz())).toList());
    }
}
