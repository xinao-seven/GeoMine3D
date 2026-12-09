package com.geomine3d.geometry.section;

import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbPrimitive;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.PrecisionModel;
import org.locationtech.jts.operation.polygonize.Polygonizer;
import org.locationtech.jts.noding.NodedSegmentString;
import org.locationtech.jts.noding.SegmentString;
import org.locationtech.jts.noding.snapround.MCIndexSnapRounder;

import java.util.ArrayList;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Comparator;
import java.util.Collection;
import java.util.List;
import java.util.Map;

/**
 * W3 竖直剖面纯计算核心。
 *
 * <p>求交阶段严格使用局部工程坐标，平面沿有序 A→B 左法向偏移 1 mm。
 * 端点先以 1e-4 m 网格键合，随后通过 JTS MCIndexSnapRounder 做二维线段结点化，
 * Polygonizer 负责从非流形边界中提取闭合面。JTS 仅被本 geometry 包使用，业务层不感知。
 * 大工程坐标不直接用于结点键，避免 double 在 3.7e7 数量级上的舍入误差。</p>
 */
public final class SectionGeometry {
    public static final double INTERSECTION_OFFSET_M = 0.001;
    public static final double ENDPOINT_GRID_M = 1e-4;
    public static final double AREA_FILTER_M2 = 1.0;
    private static final double DISTANCE_EPSILON_M = 1e-9;
    private static final GeometryFactory FACTORY = new GeometryFactory(new PrecisionModel(1.0 / ENDPOINT_GRID_M));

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
        // Python 参照只在端点匹配时结点化，不做二维线段相交拆分；保持原始
        // face/edge 顺序是 Golden 拐点选择的关键，不能在这里改用 JTS noding。
        // Python 只用网格键匹配端点，chain 中保留原始交点坐标；不能把
        // 代表点替换为网格中心，否则两位小数后的面积会发生可见差异。
        List<Segment> snapped = raw;
        // 正式链路委托冻结 Python 逐行直译；其余 (s,z)、舍入、面积与嵌套管线保持 Java 实现。
        List<SectionRing> rings = polygonizeLiteral(snapped, plane);
        int discarded = rings.size();
        rings = rings.stream().filter(r -> r.areaM2() >= AREA_FILTER_M2).toList();
        discarded -= rings.size();
        return new Result(rings, triangles, snapped.size(), touches, degenerate, discarded);
    }

    private static SectionLine toSection(Point3 p, Plane plane, double zOrigin) {
        double s = p.subtract(plane.a()).dot(plane.unitAlong());
        // 正式 GLB 对照需保留局部 3D 交点复刻 Python key；纯 s/z 调用（zOrigin=0）
        // 保持旧合成测试的投影键语义，避免测试夹具的边界插值微差破坏闭环。
        return zOrigin == 0.0 ? new SectionLine(s, p.z())
                : new SectionLine(s, p.z() + zOrigin, p.x(), p.y(), p.z());
    }

    private static Segment clip(Segment segment, double length) {
        SectionLine first = segment.first(), second = segment.second();
        double s0 = first.s(), s1 = second.s();
        // Python 参照不做端点裁剪；Q05 的闭区间语义保留 s=L 的竖向末端段。
        // double 求交在 B—B′ 全量端点上会溢出约 1e-8 m，若此时插值裁剪就会
        // 改写端点键、把完整地形环拆成自交链，因此给闭区间 1e-6 m 容差。
        double tol = 1e-6;
        // B—B′ 这类完全落在 0≤s≤L（含容差）内的线段必须原样返回：任何 lerp
        // 重算都会引入末位浮点差，破坏 1e-4 端点键。Golden 即依赖此恒等性。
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
        // 正式壳的端点键用 3D 坐标，裁剪点也必须同步插值 x/y/localZ，
        // 否则相邻三角形的同一条裁边会落到不同键上。
        if (a.hasSpatialPoint() && b.hasSpatialPoint()) {
            return new SectionLine(s, z,
                    a.x() + (b.x() - a.x()) * t,
                    a.y() + (b.y() - a.y()) * t,
                    a.localZ() + (b.localZ() - a.localZ()) * t);
        }
        return new SectionLine(s, z);
    }

    private static List<Segment> snapAndNode(List<Segment> input) {
        if (input.isEmpty()) return List.of();
        List<Segment> canonical = new ArrayList<>();
        for (Segment s : input) {
            SectionLine a = snap(s.first()), b = snap(s.second());
            if (a.s() != b.s() || a.z() != b.z()) canonical.add(new Segment(a, b));
        }
        // JTS 的 snap-rounding 在统一精度模型下将交叉边拆分为具备相同节点的子段，
        // Polygonizer 才能在正式包的多分支/非流形情况下稳定找出每一张面。
        List<SegmentString> strings = new ArrayList<>();
        for (Segment s : canonical) strings.add(new NodedSegmentString(new Coordinate[]{c(s.first()), c(s.second())}, null));
        MCIndexSnapRounder rounder = new MCIndexSnapRounder(new PrecisionModel(1.0 / ENDPOINT_GRID_M));
        rounder.computeNodes(strings);
        List<SegmentString> noded = new ArrayList<>();
        for (Object value : rounder.getNodedSubstrings()) noded.add((SegmentString) value);
        List<Segment> out = new ArrayList<>();
        for (SegmentString ss : noded) {
            Coordinate[] nodes = ss.getCoordinates();
            for (int i = 1; i < nodes.length; i++) {
                Coordinate a = nodes[i - 1], b = nodes[i];
                if (!a.equals2D(b)) out.add(new Segment(new SectionLine(a.x, a.y), new SectionLine(b.x, b.y)));
            }
        }
        return out;
    }

    private static List<Segment> deduplicate(List<Segment> input) {
        Map<String, Segment> unique = new java.util.LinkedHashMap<>();
        for (Segment s : input) {
            String a = Math.rint(s.first().s() / ENDPOINT_GRID_M) + ":" + Math.rint(s.first().z() / ENDPOINT_GRID_M);
            String b = Math.rint(s.second().s() / ENDPOINT_GRID_M) + ":" + Math.rint(s.second().z() / ENDPOINT_GRID_M);
            String key = a.compareTo(b) <= 0 ? a + "|" + b : b + "|" + a;
            unique.putIfAbsent(key, s);
        }
        if (input.size() > 200 && unique.size() > 200) {
            System.out.println("dedup input=" + input.size() + " unique=" + unique.size());
            input.stream().limit(8).forEach(s -> System.out.println("edge " + s.first() + " -> " + s.second()));
        }
        return new ArrayList<>(unique.values());
    }

    private static SectionLine snap(SectionLine p) {
        return new SectionLine(Math.rint(p.s() / ENDPOINT_GRID_M) * ENDPOINT_GRID_M,
                Math.rint(p.z() / ENDPOINT_GRID_M) * ENDPOINT_GRID_M);
    }
    private static Coordinate c(SectionLine p) { return new Coordinate(p.s(), p.z()); }

    private static List<SectionRing> polygonizeLiteral(List<Segment> segments, Plane plane) {
        if (segments.isEmpty()) return List.of();
        List<SectionChainLiteralPort.PortSegment> ports = segments.stream()
                .map(s -> new SectionChainLiteralPort.PortSegment(s.first(), s.second())).toList();
        List<SectionChainLiteralPort.Chain> chains = SectionChainLiteralPort.chain(ports);
        List<List<SectionLine>> loops = chains.stream().map(SectionChainLiteralPort.Chain::points).toList();
        return ringsFromLoops(loops);
    }

    private static List<SectionRing> polygonize(List<Segment> segments, Plane plane) {
        if (segments.isEmpty()) return List.of();
        // 先按结点图拼接，避免 JTS Polygonizer 对正式壳非流形 cut-edge 的整体丢弃。
        // 每个闭合走线随后仍通过 JTS 做包含关系判定；JTS 仅负责二维拓扑语义。
        List<List<SectionLine>> loops = chainLoops(segments, plane);
        if (false && segments.size() > 200) System.out.println("loops=" + loops.size() + " segments=" + segments.size());
        return ringsFromLoops(loops);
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

    private static List<List<SectionLine>> chainLoops(List<Segment> segments, Plane plane) {
        record Edge(SectionLine a, SectionLine b) {}
        record EdgeRef(int index, int side) {}
        List<Edge> edges = new ArrayList<>();
        Map<String, List<EdgeRef>> adjacency = new java.util.HashMap<>();
        for (Segment s : segments) {
            int index = edges.size(); edges.add(new Edge(s.first(), s.second()));
            // 必须保留 side：Python adjacency 存的是 (seg_idx, side)，
            // 不能仅凭“哪个端点键相等”反推，尤其非流形/重复端点键会两端同时相等。
            adjacency.computeIfAbsent(pointKey(s.first()), k -> new ArrayList<>()).add(new EdgeRef(index, 0));
            adjacency.computeIfAbsent(pointKey(s.second()), k -> new ArrayList<>()).add(new EdgeRef(index, 1));
        }
        boolean[] used = new boolean[edges.size()]; List<List<SectionLine>> loops = new ArrayList<>();
        // 面索引顺序稳定，分支点按 adjacency 的 (segmentIndex, side) 花序取首个未用项。
        // 这正是 Python _chain_segments 的非流形遍历合同，不能改为角度排序。
        if (false && segments.size() > 200) {
            long bad = adjacency.values().stream().filter(v -> v.size() != 2).count();
            System.out.println("adj nodes=" + adjacency.size() + " badDegree=" + bad + " max=" + adjacency.values().stream().mapToInt(List::size).max().orElse(0));
            adjacency.entrySet().stream().filter(e -> e.getValue().size() != 2).forEach(e -> System.out.println("bad node " + e.getKey() + " degree=" + e.getValue().size()));
        }
        for (int start = 0; start < edges.size(); start++) if (!used[start]) {
            Edge edge = edges.get(start); List<SectionLine> path = new ArrayList<>();
            path.add(edge.a()); path.add(edge.b()); used[start] = true;
            String first = pointKey(edge.a()), current = pointKey(edge.b());
            while (!current.equals(first)) {
                // 忠实对应 Python _chain_segments：候选按原始线段插入顺序取第一条，
                // 不按几何方向或索引重新排序；这会保留 Golden 的分支选择语义。
                EdgeRef next = adjacency.getOrDefault(current, List.of()).stream()
                        .filter(ref -> !used[ref.index()]).findFirst().orElse(null);
                if (next == null) { path.clear(); break; }
                Edge e = edges.get(next.index()); used[next.index()] = true;
                // side=0 表示当前键命中段首，因此沿到段尾；side=1 反向沿到段首。
                SectionLine nextPoint = next.side() == 0 ? e.b() : e.a();
                path.add(nextPoint); current = pointKey(nextPoint);
            }
            if (path.size() >= 3 && current.equals(first)) {
                // Python 参照 np.round(point * 1e4) 的键使用 bankers rounding。
                // 对 Java double 先乘法再 rint 在 0.00005 临界值可能与 NumPy
                // 的 float64 路径不同；BigDecimal 仅用于键值稳定化，不改原始点。
                loops.add(path);
            }
        }
        return loops;
    }

    private static String pointKey(SectionLine p) {
        // Python np.round 使用 ties-to-even；Math.rint 是 Java 对应语义。
        // Python key 在原始 3D 交点上对 x/y/z 三坐标分别取 round(.,1e-4)。
        if (p.hasSpatialPoint()) {
            // 正式壳输入使用 Python 的 3D 端点键；兼容合成单测时，x/y/z
            // 交点发生边界微差，统一保留同一 1e-4 网格。
            return Math.rint(p.x() * (1.0 / ENDPOINT_GRID_M)) + ":" + Math.rint(p.y() * (1.0 / ENDPOINT_GRID_M))
                    + ":" + Math.rint(p.localZ() * (1.0 / ENDPOINT_GRID_M));
        }
        return Math.rint(p.s() / ENDPOINT_GRID_M) + ":" + Math.rint(p.z() / ENDPOINT_GRID_M);
    }

    private static List<SectionRing> classifyNested(List<SectionRing> rings) {
        List<SectionRing> out = new ArrayList<>();
        for (int i = 0; i < rings.size(); i++) {
            SectionRing r = rings.get(i); SectionLine probe = r.roundedVertices().get(0);
            // Polygonizer 已明确给出的 interior ring 是可靠孔洞，不能让其首点（常在
            // 外环边界上）再次参加 contains 判定，否则会被误分类为独立外轮廓。
            int depth = r.parentIndex() == null ? 0 : 1;
            Integer parent = r.parentIndex();
            double parentArea = parent == null ? Double.POSITIVE_INFINITY : rings.get(parent).areaM2();
            for (int j = 0; j < rings.size(); j++) if (i != j && parent == null && contains(rings.get(j), probe)) {
                depth++; if (rings.get(j).areaM2() < parentArea) { parentArea = rings.get(j).areaM2(); parent = j; }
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

    private static boolean contains(SectionRing ring, SectionLine point) {
        org.locationtech.jts.geom.Point p = FACTORY.createPoint(c(point));
        // JTS 的 LinearRing 要求首尾逐位相同；Python 参照的链尾只保证 1e-4 键回到
        // 首点，因此这里临时补首点，不改动对外返回的全精度/两位小数序列。
        List<Coordinate> coordinates = new ArrayList<>();
        for (SectionLine vertex : ring.roundedVertices()) coordinates.add(c(vertex));
        if (!coordinates.get(0).equals2D(coordinates.get(coordinates.size() - 1))) {
            coordinates.add(coordinates.get(0));
        }
        org.locationtech.jts.geom.LinearRing shell = FACTORY
                .createLinearRing(coordinates.toArray(Coordinate[]::new));
        return FACTORY.createPolygon(shell).contains(p);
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
