package com.geomine3d.geometry.section;

/** 真实工程坐标（米），z 为标高；不混入显示原点或竖向倍率。 */
public record Point3(double x, double y, double z) {
    public Point3 add(Point3 other) { return new Point3(x + other.x, y + other.y, z + other.z); }
    public Point3 subtract(Point3 other) { return new Point3(x - other.x, y - other.y, z - other.z); }
    public Point3 multiply(double value) { return new Point3(x * value, y * value, z * value); }
    public double dot(Point3 other) { return x * other.x + y * other.y + z * other.z; }
    public double distance(Point3 other) { return Math.sqrt(distanceSquared(other)); }
    public double distanceSquared(Point3 other) {
        double dx = x - other.x, dy = y - other.y, dz = z - other.z;
        return dx * dx + dy * dy + dz * dz;
    }
}
