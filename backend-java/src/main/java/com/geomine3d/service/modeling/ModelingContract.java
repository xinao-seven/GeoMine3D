package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 二期建模输入（M01）的双纵表契约。
 *
 * <p>本契约与 12-04 正式交付管线（管线 B）一致，固定为两张 CSV 长表：</p>
 * <ul>
 *   <li><b>位置表</b> {@code borehole_id,x,y,z}：每孔一行。{@code x} 为东坐标、
 *       {@code y} 为北坐标、{@code z} 为孔口高程，单位均为米；坐标系为
 *       CGCS2000 高斯-克吕格 3 度带 37 带，东坐标带 37 带号前缀（形如
 *       {@code 37433000.36}），高程基准为 1985 国家高程基准。</li>
 *   <li><b>层段表</b> {@code borehole_id,layer_name,top_depth,bottom_depth}：
 *       每个层段一行。深度单位为米，自孔口向下累计；固定 {@code top_bottom}
 *       语义，即 {@code top_depth} 为层顶埋深、{@code bottom_depth} 为层底埋深。</li>
 * </ul>
 *
 * <p>实际参考样例的列序可能是 {@code borehole_id,y,x,z}，因此解析必须按字段名
 * 取值而不是按列序。旧 {@code bottom_thickness} 方言（深度=层底、厚度=层厚）
 * 不在本版接收范围，需等 Q01 裁决后再加适配层。</p>
 */
public final class ModelingContract {

    /** 双表契约版本；随字段或语义变化升级。 */
    public static final String VERSION = "borehole-csv/v1";

    /** 深度语义：层顶埋深 / 层底埋深。 */
    public static final String DEPTH_CONVENTION = "top_bottom";

    /**
     * 旧中文表的深度语义：{@code 深度}=层底埋深、{@code 厚度}=层厚。
     * 仅在中文别名表头下按整表数据推断，推断后转换为规范 top/bottom。
     */
    public static final String DEPTH_CONVENTION_BOTTOM_THICKNESS = "bottom_thickness";

    /** 工程坐标系：CGCS2000 高斯-克吕格 3 度带 37 带。 */
    public static final String CRS_KEY = "CGCS2000_GK_37";

    /** 诊断中的逻辑文件名：位置表。 */
    public static final String LOCATION_FILE = "locationFile";

    /** 诊断中的逻辑文件名：层段表。 */
    public static final String STRATA_FILE = "strataFile";

    /** 位置表固定字段（顺序即规范化输出列序）。 */
    public static final List<String> LOCATION_COLUMNS = List.of("borehole_id", "x", "y", "z");

    /** 层段表固定字段（顺序即规范化输出列序）。 */
    public static final List<String> STRATA_COLUMNS =
            List.of("borehole_id", "layer_name", "top_depth", "bottom_depth");

    /** 37 带的带号前缀区间：{@code [37_000_000, 38_000_000)}。 */
    public static final double MIN_ZONED_EASTING = 37_000_000d;
    public static final double MAX_ZONED_EASTING = 38_000_000d;

    /**
     * 37 带东坐标的合理区间。3 度带中央经线两侧各约 1.5°，
     * 在矿区纬度上约 ±130 km；这里取 ±200 km 的宽松边界，只拦截明显的
     * 带号缺失、单位错误或坐标轴交换。
     */
    public static final double MIN_EASTING = 37_300_000d;
    public static final double MAX_EASTING = 37_700_000d;

    /** 北坐标合理区间（中国境内高斯-克吕格北坐标大致范围）。 */
    public static final double MIN_NORTHING = 1_000_000d;
    public static final double MAX_NORTHING = 6_500_000d;

    /** 1985 国家高程基准下孔口高程的合理区间（米）。 */
    public static final double MIN_ELEVATION = -500d;
    public static final double MAX_ELEVATION = 9_000d;

    /** 深度比较容差（米）：小于 1 微米视为零厚或相接。 */
    public static final double DEPTH_EPSILON = 1.0e-6d;

    /**
     * 浮点舍入容差（米）：xlsx 把厚度四舍五入后再用“深度 − 厚度”派生层顶，
     * 可能出现 -1.95e-14 这类微小负值。|depth| ≤ 该值按 0 处理并告警，
     * 不能因此拒绝整表导入。
     */
    public static final double DEPTH_ROUNDING_EPSILON = 1.0e-9d;

    /** 坐标重合判定精度：按毫米取整后比较平面位置。 */
    public static final double COINCIDENT_SCALE = 1_000d;

    /** 终孔深的派生来源标记，写入规范化摘要，供 M04 生成钻孔快照时追溯。 */
    public static final String TOTAL_DEPTH_SOURCE_DERIVED = "DERIVED_FROM_MAX_BOTTOM";

    private ModelingContract() {
    }
}
