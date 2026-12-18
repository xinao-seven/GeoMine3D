package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 把 M01 规范化结果转换为 Python 引擎可识别的任务目录 CSV。
 *
 * <p>M01 的标准表头是 {@code borehole_id,x,y,z} / {@code borehole_id,layer_name,
 * top_depth,bottom_depth}；M02 引擎的列名别名只接受 {@code name|hole|孔号} 与
 * {@code hole|name|孔号}，因此执行器必须在任务目录写引擎方言表头，不能直接把
 * 规范化 CSV 交给引擎。</p>
 */
public final class EngineInputFiles {

    public static final String LOCATION_HEADER = "name,x,y,z";
    public static final String STRATA_HEADER = "hole,layer,top_depth,bottom_depth";

    private EngineInputFiles() {
    }

    public static String locationCsv(List<NormalizedBorehole> boreholes) {
        StringBuilder builder = new StringBuilder(LOCATION_HEADER).append('\n');
        for (NormalizedBorehole hole : boreholes) {
            builder.append(ModelingCsv.escape(hole.boreholeId())).append(',')
                    .append(ModelingCsv.formatNumber(hole.x())).append(',')
                    .append(ModelingCsv.formatNumber(hole.y())).append(',')
                    .append(ModelingCsv.formatNumber(hole.z())).append('\n');
        }
        return builder.toString();
    }

    public static String strataCsv(List<NormalizedBorehole> boreholes) {
        StringBuilder builder = new StringBuilder(STRATA_HEADER).append('\n');
        for (NormalizedBorehole hole : boreholes) {
            for (NormalizedInterval interval : hole.intervals()) {
                builder.append(ModelingCsv.escape(hole.boreholeId())).append(',')
                        .append(ModelingCsv.escape(interval.layerName())).append(',')
                        .append(ModelingCsv.formatNumber(interval.topDepthM())).append(',')
                        .append(ModelingCsv.formatNumber(interval.bottomDepthM())).append('\n');
            }
        }
        return builder.toString();
    }
}
