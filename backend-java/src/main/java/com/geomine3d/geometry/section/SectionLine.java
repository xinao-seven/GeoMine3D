package com.geomine3d.geometry.section;

/**
 * (s,z) 剖面坐标，同时保留求交点的局部 x/y 供 Python 端点键语义复刻。
 * Python 参照在 3D 交点上 round(x/y/z*1e4)，不能只用投影后的 s/z 键替代。
 */
public record SectionLine(double s, double z, double x, double y, double localZ) {
    public SectionLine(double s, double z) { this(s, z, Double.NaN, Double.NaN, Double.NaN); }
    public SectionLine(double s, double z, double x, double y) { this(s, z, x, y, z); }
    public boolean hasSpatialPoint() { return Double.isFinite(x) && Double.isFinite(y) && Double.isFinite(localZ); }
}
