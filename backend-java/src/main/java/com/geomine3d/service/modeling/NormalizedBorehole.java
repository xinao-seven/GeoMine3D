package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 一个规范化钻孔：位置 + 终孔深 + 按层顶排序的层段。
 *
 * @param boreholeId       规范化孔号（取位置表中的原始孔号，已去首尾空白）
 * @param x                东坐标（CGCS2000 GK 37 带，米）
 * @param y                北坐标（米）
 * @param z                孔口高程（1985 国家高程基准，米）
 * @param totalDepthM      终孔深（米）
 * @param totalDepthSource 终孔深来源；M01 固定为
 *                         {@link ModelingContract#TOTAL_DEPTH_SOURCE_DERIVED}
 * @param intervals        按层顶埋深升序排列的层段
 */
public record NormalizedBorehole(
        String boreholeId,
        double x,
        double y,
        double z,
        double totalDepthM,
        String totalDepthSource,
        List<NormalizedInterval> intervals
) {

    public NormalizedBorehole {
        intervals = List.copyOf(intervals);
    }
}
