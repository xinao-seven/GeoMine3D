package com.geomine3d.service.analysis;

import java.util.List;

/** W4 分析领域 DTO；坐标均为项目 CRS 的真实米制坐标，显示倍率不参与计算。 */
public final class AnalysisModels {
    private AnalysisModels() {}
    public record Point2(double x, double y) {}
    public record Point3(double x, double y, double z) {}
    public record SectionRequest(Long modelVersionId, Point2 a, Point2 b, Double corridorHalfWidthM, boolean useResourceBoreholes) {}
    public record VirtualRequest(Long modelVersionId, Point2 point, boolean useResourceBoreholes) {}
    public record Plane(Point2 anchor, Point3 normal, double intersectionOffsetM) {}
    public record Bounds(double sMinM, double sMaxM, double zMinM, double zMaxM) {}
    /**
     * 剖面环。{@code vertices} 为全精度 (s,z)，用于计算与三维/二维绘制；
     * {@code verticesRounded} 为同一批点逐点两位小数后的论文核验口径，仅供展示对照。
     * 两者同序同长，均可能未显式重复闭合首点（与冻结 Golden 一致）。
     */
    public record Ring(String ringId, String parentRingId, int depth, String role,
                       List<List<Double>> vertices, List<List<Double>> verticesRounded,
                       int netSign, double areaM2) {}

    public record ObjectResult(String objectCode, int layerIndex, String name, String colorHex,
                               double netAreaM2, Bounds bounds, List<Ring> rings) {}
    public record SectionResult(String modelVersionId, String crsKey, String algorithmVersion,
                                Point2 a, Point2 b, double lengthM, double corridorHalfWidthM,
                                Plane plane, List<ObjectResult> objects, int objectCount, int ringCount,
                                List<Double> zRangeM, double netAreaM2, List<String> skipped,
                                CorridorResult corridor) {}
    public record CorridorSegment(String segmentId, int sequenceNo, String layerName,
                                  double topDepthM, double bottomDepthM, double thicknessM,
                                  double topElevationM, double bottomElevationM, String colorHex,
                                  String sourceRef) {}
    /** 走廊孔：sM 为沿 A→B 的里程，offsetM 按左法向带符号（左正右负），与 Golden 一致。 */
    public record CorridorHole(String boreholeId, String code, String name, String sourceRef,
                               Point3 collar, double totalDepthM, Point2 projected, double sM,
                               double offsetM, List<CorridorSegment> segments) {}
    public record CorridorResult(String modelVersionId, String crsKey, String algorithmVersion,
                                 Point2 a, Point2 b, double lengthM, double corridorHalfWidthM,
                                 int holeCount, int segmentCount, List<CorridorHole> holes) {}
    public record Neighbor(String boreholeId, String code, double distanceM, String sourceRef) {}
    public record LayerSample(String layerName, double topDepthM, double bottomDepthM,
                              double thicknessM, String colorHex, int sampleCount,
                              int contributingNeighborCount, List<Source> sources) {}
    public record Source(String boreholeId, String segmentId, String sourceRef) {}
    public record VirtualResult(String modelVersionId, String crsKey, String algorithmVersion,
                                Point2 point, int maxNeighbors, double power, int usedNeighbors,
                                Double nearestDistanceM, List<Neighbor> neighbors, List<LayerSample> layers) {}
}
