package com.geomine3d.geometry.section;

import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbPrimitive;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.operation.polygonize.Polygonizer;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Function;

/**
 * W3 竖直剖面纯计算核心。
 *
 * <p>求交阶段严格使用局部工程坐标，平面沿有序 A→B 左法向偏移 1 mm。
 * 共享边交点仅按键归并，保留全精度坐标。Polygonizer 沿平面图的有向边提取简单环，
 * 尖灭点可以属于多个环。外环、洞和岛按包含层数分类。
 * 大工程坐标不直接用于结点键，避免 double 在 3.7e7 数量级上的舍入误差。</p>
 */
public final class SectionGeometry {
    public static final double INTERSECTION_OFFSET_M = 0.001;
    public static final double ENDPOINT_GRID_M = 1e-7;
    public static final double AREA_FILTER_M2 = 1.0;
    private static final double DISTANCE_EPSILON_M = 1e-9;
    private static final GeometryFactory FACTORY = new GeometryFactory();

    private SectionGeometry() {}

    public record Plane(Point3 a, Point3 b, double lengthM, Point3 unitAlong, Point3 unitNormal) {
        public static Plane of(double ax, double ay, double bx, double by) {
            double dx = bx - ax, dy = by - ay;
            double length = Math.hypot(dx, dy);
            if (!(length > 0) || !Double.isFinite(length)) throw new IllegalArgumentException("剖面端点必须不同且有限");
            Point3 along = new Point3(dx / length, dy / length, 0);
            return new Plane(new Point3(ax, ay, 0), new Point3(bx, by, 0), length,
                    along, new Point3(-along.y(), along.x(), 0));
        }
        public Point3 anchorOffset() { return a.add(unitNormal.multiply(INTERSECTION_OFFSET_M)); }
    }

    public record Segment(SectionLine first, SectionLine second) {}
    public record Result(List<SectionRing> rings, int triangleCount, int segmentCount,
                         int pointTouchCount, int degenerateCount, int discardedRingCount) {
        public Result { rings = List.copyOf(rings); }
        public double netAreaM2() {
            return rings.stream().mapToDouble(r -> (r.hole() ? -1 : 1) * r.areaM2()).sum();
        }
    }

    /** 计算一个已 materialize 的 GLB 壳与竖直平面的交线和环。 */
    public static Result intersect(GlbMesh mesh, Plane plane, boolean clipToEndpoints) {
        return intersect(mesh, plane, clipToEndpoints, 0.0);
    }

    /**
     * 与上一个入口相同，但将 GLB 局部 z 恢复为真实工程标高。
     * GLB 顶点始终保持局部坐标；只有剖面结果在最后一步加回 zOrigin。
     */
    public static Result intersect(GlbMesh mesh, Plane plane, boolean clipToEndpoints, double zOrigin) {
        List<Segment> raw = new ArrayList<>();
        int triangles = 0, touches = 0, degenerate = 0;
        for (GlbPrimitive primitive : mesh.primitives()) {
            int[] indices = primitive.indices(); double[] p = primitive.positions();
            for (int i = 0; i < indices.length; i += 3) {
                triangles++;
                Point3[] v = new Point3[3]; double[] d = new double[3];
                for (int k = 0; k < 3; k++) {
                    int at = indices[i + k] * 3;
                    v[k] = new Point3(p[at], p[at + 1], p[at + 2]);
                    d[k] = v[k].subtract(plane.anchorOffset()).dot(plane.unitNormal());
                }
                List<Point3> hits = new ArrayList<>(2);
                for (int k = 0; k < 3; k++) {
                    int j = (k + 1) % 3;
                    // 与 Python crossing 布尔表达式逐字同义：只有一正一负且
                    // 二者都离开 ±1e-9 才算穿越；共面/点触边不参与。
                    if (!((d[k] > DISTANCE_EPSILON_M && d[j] < -DISTANCE_EPSILON_M)
                            || (d[k] < -DISTANCE_EPSILON_M && d[j] > DISTANCE_EPSILON_M))) {
                        if (Math.abs(d[k]) <= DISTANCE_EPSILON_M || Math.abs(d[j]) <= DISTANCE_EPSILON_M) touches++;
                        continue;
                    }
                    double t = d[k] / (d[k] - d[j]);
                    hits.add(v[k].add(v[j].subtract(v[k]).multiply(t)));
                }
                if (hits.size() != 2) continue;
                SectionLine a = toSection(hits.get(0), plane, zOrigin), b = toSection(hits.get(1), plane, zOrigin);
                if (clipToEndpoints) {
                    // 任意线按确认口径截取 0≤s≤L；边与端点的交点按线性插值裁剪。
                    Segment clipped = clip(new Segment(a, b), plane.lengthM());
                    if (clipped == null) { degenerate++; continue; }
                    a = clipped.first(); b = clipped.second();
                }
                if (a.s() == b.s() && a.z() == b.z()) { degenerate++; continue; }
                raw.add(new Segment(a, b));
            }
        }
        int segmentCount = raw.size();
        if (clipToEndpoints) {
            closeAtEndpoint(raw, 0);
            closeAtEndpoint(raw, plane.lengthM());
        }
        List<List<SectionLine>> loops = polygonize(raw);
        List<SectionRing> rings = ringsFromLoops(loops);
        return new Result(rings, triangles, segmentCount, touches, degenerate, loops.size() - rings.size());
    }

    // 有限勘探线可能起止于模型内部。按高度奇偶配对被截断的端点，
    // 已有竖向边或相切点的两个端点互相抵消，不能跨层补一条长边。
    private static void closeAtEndpoint(List<Segment> segments, double s) {
        var ends = new TreeMap<Long, SectionLine>();
        for (Segment edge : segments) {
            for (SectionLine p : List.of(edge.first(), edge.second())) {
                if (Math.abs(p.s() - s) > ENDPOINT_GRID_M) continue;
                long key = Math.round(p.z() / ENDPOINT_GRID_M);
                if (ends.remove(key) == null) ends.put(key, p);
            }
        }
        if (ends.size() % 2 != 0) return;
        var it = ends.values().iterator();
        while (it.hasNext()) segments.add(new Segment(it.next(), it.next()));
    }

    private static SectionLine toSection(Point3 p, Plane plane, double zOrigin) {
        double s = p.subtract(plane.a()).dot(plane.unitAlong());
        return new SectionLine(s, p.z() + zOrigin);
    }

    private static Segment clip(Segment segment, double length) {
        SectionLine first = segment.first(), second = segment.second();
        double s0 = first.s(), s1 = second.s();
        // Python 参照不做端点裁剪；Q05 的闭区间语义保留 s=L 的竖向末端段。
        // double 求交在 B—B′ 全量端点上会溢出约 1e-8 m，若此时插值裁剪就会
        // 改写端点键、把完整地形环拆成自交链，因此给闭区间 1e-6 m 容差。
        double tol = 1e-6;
        if (s0 >= -tol && s0 <= length + tol && s1 >= -tol && s1 <= length + tol) {
            return segment;
        }
        if (s0 == s1) {
            return (s0 >= -tol && s0 <= length + tol) ? segment : null;
        }
        // 参数 t 上求 s(t)∈[0,L] 的区间；两端都在边界外则整段丢弃。
        double tZero = (0.0 - s0) / (s1 - s0);
        double tLength = (length - s0) / (s1 - s0);
        double tLo = Math.max(0.0, Math.min(tZero, tLength));
        double tHi = Math.min(1.0, Math.max(tZero, tLength));
        // Python 参照不做端点裁剪；Q05 的闭区间语义要求 s=L 的竖向
        // 末端段保留，即使 double 误差使交点落在 L 外约 1e-8 m。
        if (!(tHi > tLo)) {
            if (Math.abs(s0 - length) <= 1e-6 && Math.abs(s1 - length) <= 1e-6) {
                return new Segment(
                        new SectionLine(length, first.z(), first.x(), first.y(), first.localZ()),
                        new SectionLine(length, second.z(), second.x(), second.y(), second.localZ()));
            }
            return null;
        }
        // 未越界的端点原样保留，只有真正越界的一端才插值，共享端点键仍可拼环。
        SectionLine a = tLo <= 0.0 ? first : lerp(first, second, tLo);
        SectionLine b = tHi >= 1.0 ? second : lerp(first, second, tHi);
        return new Segment(a, b);
    }
    private static SectionLine lerp(SectionLine a, SectionLine b, double t) {
        double s = a.s() + (b.s() - a.s()) * t;
        double z = a.z() + (b.z() - a.z()) * t;
        return new SectionLine(s, z);
    }

    private static Coordinate c(SectionLine p) { return new Coordinate(p.s(), p.z()); }

    // 在尖灭点按读入顺序取下一段会串成 8 字。只取各有界面的外环，
    // 内环也会作为独立面的外环返回，过滤小环后统一确定父子关系。
    private static List<List<SectionLine>> polygonize(List<Segment> segments) {
        record Key(long s, long z) {}
        Map<Key, Coordinate> nodes = new HashMap<>();
        Function<SectionLine, Coordinate> node = p -> {
            Key key = new Key(Math.round(p.s() / ENDPOINT_GRID_M), Math.round(p.z() / ENDPOINT_GRID_M));
            return nodes.computeIfAbsent(key, ignored -> c(p));
        };
        // 共界的同层三角面成对抵消，避免生成零厚度边界。
        record Edge(Coordinate a, Coordinate b) {}
        var boundary = new LinkedHashSet<Edge>();
        for (Segment segment : segments) {
            Coordinate a = node.apply(segment.first()), b = node.apply(segment.second());
            if (a == b) continue;
            Edge edge = a.compareTo(b) < 0 ? new Edge(a, b) : new Edge(b, a);
            if (!boundary.add(edge)) boundary.remove(edge);
        }
        Polygonizer builder = new Polygonizer();
        for (Edge edge : boundary) {
            builder.add(FACTORY.createLineString(new Coordinate[]{edge.a(), edge.b()}));
        }
        List<List<SectionLine>> loops = new ArrayList<>();
        for (Object face : builder.getPolygons()) {
            Coordinate[] points = ((Polygon) face).getExteriorRing().getCoordinates();
            List<SectionLine> loop = new ArrayList<>(points.length);
            for (Coordinate point : points) loop.add(new SectionLine(point.x, point.y));
            loops.add(loop);
        }
        return loops;
    }

    private static List<SectionRing> ringsFromLoops(List<List<SectionLine>> loops) {
        List<SectionRing> result = new ArrayList<>();
        for (List<SectionLine> vertices : loops) {
            // Python 参照在 (s,z) 各自 round(., 2) 后才做面积过滤；全精度点
            // 原样保留给绘制与计算，两位小数副本只用于论文核验/面积口径。
            // 两条列表保持同序同长，不强制追加闭合首点（Golden 亦不追加）。
            List<SectionLine> fullVertices = new ArrayList<>(vertices);
            List<SectionLine> rounded = vertices.stream()
                    // Python round(x, 2) 为 binary float ties-to-even，Java 用 rint 对齐，
                    // 不能用 Math.round（其为 half-up，会使 L02 面积偏离 Golden）。
                    .map(p -> new SectionLine(Math.rint(p.s() * 100.0) / 100.0,
                            Math.rint(p.z() * 100.0) / 100.0)).toList();
            double signed = signedArea(rounded);
            if (Math.abs(signed) >= AREA_FILTER_M2) {
                result.add(new SectionRing(fullVertices, rounded, Math.abs(signed), 0, null, false));
            }
        }
        return classifyNested(result);
    }

    private static List<SectionRing> classifyNested(List<SectionRing> rings) {
        List<Polygon> polygons = rings.stream().map(r -> FACTORY.createPolygon(
                r.vertices().stream().map(SectionGeometry::c).toArray(Coordinate[]::new))).toList();
        List<SectionRing> out = new ArrayList<>();
        for (int i = 0; i < rings.size(); i++) {
            SectionRing r = rings.get(i);
            var probe = polygons.get(i).getInteriorPoint();
            int depth = 0;
            Integer parent = null;
            for (int j = 0; j < rings.size(); j++) {
                if (polygons.get(j).getArea() <= polygons.get(i).getArea() || !polygons.get(j).contains(probe)) continue;
                depth++;
                if (parent == null || polygons.get(j).getArea() < polygons.get(parent).getArea()) parent = j;
            }
            boolean hole = (depth & 1) == 1;
            // 绕向归一化同时作用于全精度与两位小数两条序列，保证 DTO 两个口径逐点同序。
            List<SectionLine> vertices = new ArrayList<>(r.vertices());
            List<SectionLine> rounded = new ArrayList<>(r.roundedVertices());
            double signed = signedArea(rounded);
            if ((!hole && signed < 0) || (hole && signed > 0)) {
                java.util.Collections.reverse(vertices);
                java.util.Collections.reverse(rounded);
            }
            out.add(new SectionRing(vertices, rounded, Math.abs(signed), depth, parent, hole));
        }
        return out;
    }

    private static double signedArea(List<SectionLine> v) {
        // 与 Python shoelace 一致：按 count 取模闭合，不要求列表里显式重复首点。
        double area = 0;
        for (int i = 0; i < v.size(); i++) {
            SectionLine a = v.get(i), b = v.get((i + 1) % v.size());
            area += a.s() * b.z() - b.s() * a.z();
        }
        return area / 2;
    }
}
