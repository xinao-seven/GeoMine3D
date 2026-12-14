package com.geomine3d.domain.analysis;

import com.geomine3d.domain.analysis.AnalysisModels.*;
import com.geomine3d.domain.borehole.Borehole;
import com.geomine3d.domain.borehole.BoreholeSegment;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.model.ModelAsset;
import com.geomine3d.domain.port.AnalysisResultStore;
import com.geomine3d.domain.port.AssetRepository;
import com.geomine3d.domain.port.BoreholeRepository;
import com.geomine3d.domain.port.FileBlobRepository;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import com.geomine3d.geometry.section.Point3;
import com.geomine3d.geometry.section.SectionGeometry;
import com.geomine3d.geometry.section.SectionLine;
import com.geomine3d.geometry.section.SectionRing;
import org.springframework.stereotype.Service;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * W4 剖面、走廊钻孔、虚拟孔用例。版本先校验项目归属和 READY 状态，
 * 然后只读资产/钻孔快照；真实工程坐标进入接口，20 倍显示倍率从不进入运算。
 *
 * <p>W4-04 起三个查询都经过 {@link AnalysisCacheService}：同版本、同端点、
 * 同走廊宽、同算法版本、同实现版本的结果直接复用；版本发布不清缓存，旧版本结果
 * 按指纹天然隔离。实现版本（默认应用版本号）让“代码变了但算法名没改”的旧缓存
 * 也不再命中。缓存不可用时本类行为与引入缓存前完全一致（直接计算）。</p>
 */
@Service
public class AnalysisService {
    private static final String SECTION_ALGORITHM = "frozen-python-section-v1";
    private static final String CORRIDOR_ALGORITHM = "corridor-projection-v1";
    private static final String VIRTUAL_ALGORITHM = "analysis_service.virtual_borehole@9bbdca6d";
    private final ProjectService projectService;
    private final VersionService versionService;
    private final AssetRepository assetRepository;
    private final BoreholeRepository boreholeRepository;
    private final FileBlobRepository fileBlobRepository;
    private final ObjectStore objectStore;
    private final AnalysisCacheService analysisCache;
    private final AnalysisAlgorithmRevision implementationRevision;
    private final Clock clock;

    public AnalysisService(ProjectService projectService, VersionService versionService,
                           AssetRepository assetRepository, BoreholeRepository boreholeRepository,
                           FileBlobRepository fileBlobRepository, ObjectStore objectStore,
                           AnalysisCacheService analysisCache,
                           AnalysisAlgorithmRevision implementationRevision, Clock clock) {
        this.projectService = projectService;
        this.versionService = versionService;
        this.assetRepository = assetRepository;
        this.boreholeRepository = boreholeRepository;
        this.fileBlobRepository = fileBlobRepository;
        this.objectStore = objectStore;
        this.analysisCache = analysisCache;
        this.implementationRevision = implementationRevision;
        this.clock = clock;
    }

    // 冻结契约的默认请求沿用原键。工作台全量钻孔按挂接来源和不可变日志批次隔离。
    private String revision(ModelVersion version, boolean resources) {
        return resources ? implementationRevision.value() + ":" + boreholeRepository.resourceRevision(version.id())
                : implementationRevision.value();
    }

    private List<Borehole> holes(ModelVersion version, boolean resources) {
        return resources ? boreholeRepository.findResources(version.id()) : boreholeRepository.findByVersionId(version.id());
    }

    public SectionResult section(long projectId, SectionRequest request) {
        Project project = projectService.get(projectId);
        ModelVersion version = resolveReady(projectId, request.modelVersionId());
        Input input = input(request.a(), request.b(), request.corridorHalfWidthM());
        AnalysisCacheKey.Key key = AnalysisCacheKey.section(version.id(), input.a, input.b,
                input.width, SECTION_ALGORITHM, revision(version, request.useResourceBoreholes()));
        return analysisCache.getOrCompute(key, SectionResult.class,
                dbEntry(key, version, input, SECTION_ALGORITHM),
                () -> computeSection(project, version, request, input));
    }

    /** 剖面的真实计算；闭环之外只由缓存加载器调用。 */
    private SectionResult computeSection(Project project, ModelVersion version,
                                         SectionRequest request, Input input) {
        CorridorResult corridor = cachedCorridor(project, version, request, input);
        List<ObjectResult> objects = new ArrayList<>();
        List<String> skipped = new ArrayList<>();
        for (ModelAsset asset : assetRepository.findByVersionId(version.id())) {
            try {
                Path file = materialize(asset.shellSha256());
                GlbMesh mesh = GlbReader.read(file, new GlbSource(asset.code(), "shells/" + asset.code() + "_shell.glb"));
                double ox = version.originXm() == null ? 0.0 : version.originXm();
                double oy = version.originYm() == null ? 0.0 : version.originYm();
                // GLB 顶点是局部坐标，接口端点是工程真实坐标；只在几何核心入口减原点。
                SectionGeometry.Plane plane = SectionGeometry.Plane.of(
                        input.a.x() - ox, input.a.y() - oy,
                        input.b.x() - ox, input.b.y() - oy);
                // Q05：任意线在接口层按 0≤s≤L 截取；完全落在区间内的段保持原值，
                // 因此 B—B′ 全量剖面与冻结 Golden 逐位一致。
                SectionGeometry.Result result = SectionGeometry.intersect(mesh, plane, true,
                        version.originZm() == null ? 0.0 : version.originZm());
                List<Ring> rings = new ArrayList<>();
                for (int i = 0; i < result.rings().size(); i++) {
                    SectionRing ring = result.rings().get(i);
                    // Q04 双精度口径：vertices 必须是求交得到的全精度 (s,z)，供前端
                    // 绘制与后续计算；verticesRounded 才是两位小数的论文核验副本。
                    // 此前 DTO 直接取了几何核心的舍入序列，浏览器端到端因此只拿到 0.01 m。
                    List<List<Double>> vertices = ring.vertices().stream()
                            .map(p -> List.of(p.s(), p.z())).toList();
                    List<List<Double>> verticesRounded = ring.roundedVertices().stream()
                            .map(p -> List.of(p.s(), p.z())).toList();
                    String parent = ring.parentIndex() == null ? null : asset.code() + "-r" + ring.parentIndex();
                    rings.add(new Ring(asset.code() + "-r" + i, parent, ring.depth(),
                            ring.hole() ? "HOLE" : "EXTERIOR", vertices, verticesRounded,
                            ring.hole() ? -1 : 1, ring.areaM2()));
                }
                Bounds bounds = bounds(result.rings());
                objects.add(new ObjectResult(asset.code(), asset.layerIndex(), asset.name(), asset.colorHex(),
                        result.netAreaM2(), bounds, rings));
                Files.deleteIfExists(file);
            } catch (RuntimeException | java.io.IOException e) {
                skipped.add(asset.code() + ": " + e.getMessage());
            }
        }
        objects.sort(Comparator.comparingInt(ObjectResult::layerIndex));
        int ringCount = objects.stream().mapToInt(o -> o.rings().size()).sum();
        double netArea = objects.stream().mapToDouble(ObjectResult::netAreaM2).sum();
        // 包围盒与 zRangeM 按两位小数口径统计（与 Golden bounds/zRangeM 一致）；
        // 环顶点本身仍返回全精度，二者用途不同，不可互相替代。
        double zMin = objects.stream().flatMap(o -> o.rings().stream()).flatMap(r -> r.verticesRounded().stream())
                .mapToDouble(v -> v.get(1)).min().orElse(Double.NaN);
        double zMax = objects.stream().flatMap(o -> o.rings().stream()).flatMap(r -> r.verticesRounded().stream())
                .mapToDouble(v -> v.get(1)).max().orElse(Double.NaN);
        Plane responsePlane = new Plane(input.a, new AnalysisModels.Point3(-0.0, 1.0, 0.0), SectionGeometry.INTERSECTION_OFFSET_M);
        return new SectionResult(Long.toString(version.id()), project.crsKey(), SECTION_ALGORITHM,
                request.a(), request.b(), input.length, input.width, responsePlane, objects, objects.size(), ringCount,
                List.of(zMin, zMax), netArea, skipped, corridor);
    }

    public CorridorResult corridor(long projectId, SectionRequest request) {
        Project project = projectService.get(projectId);
        ModelVersion version = resolveReady(projectId, request.modelVersionId());
        Input input = input(request.a(), request.b(), request.corridorHalfWidthM());
        return cachedCorridor(project, version, request, input);
    }

    /**
     * 走廊结果的缓存包装：剖面结果内嵌同一份走廊，因此剖面计算也走这里，
     * 两者共用 {@code corridor-projection-v1} 指纹，先算走廊再算剖面可直接复用。
     */
    private CorridorResult cachedCorridor(Project project, ModelVersion version,
                                          SectionRequest request, Input input) {
        AnalysisCacheKey.Key key = AnalysisCacheKey.corridor(version.id(), input.a, input.b,
                input.width, CORRIDOR_ALGORITHM, revision(version, request.useResourceBoreholes()));
        return analysisCache.getOrCompute(key, CorridorResult.class,
                dbEntry(key, version, input, CORRIDOR_ALGORITHM),
                () -> corridor(project, version, input, request.useResourceBoreholes()));
    }

    public VirtualResult virtualBorehole(long projectId, VirtualRequest request) {
        Project project = projectService.get(projectId);
        ModelVersion version = resolveReady(projectId, request.modelVersionId());
        validatePoint(request.point());
        AnalysisCacheKey.Key key = AnalysisCacheKey.virtualBorehole(version.id(), request.point(),
                VIRTUAL_ALGORITHM, revision(version, request.useResourceBoreholes()));
        // 虚拟孔输入是单点，没有 section_results 对应列，只使用 Redis 热层。
        return analysisCache.getOrCompute(key, VirtualResult.class, null,
                () -> computeVirtualBorehole(project, version, request));
    }

    private VirtualResult computeVirtualBorehole(Project project, ModelVersion version,
                                                 VirtualRequest request) {
        List<Borehole> holes = holes(version, request.useResourceBoreholes());
        List<BoreholeDistance> nearest = holes.stream().map(h -> new BoreholeDistance(h,
                        Math.hypot(h.xM() - request.point().x(), h.yM() - request.point().y())))
                .sorted(Comparator.comparingDouble(BoreholeDistance::distance).thenComparing(v -> v.hole().code()))
                .limit(8).toList();
        // 恰好命中实测孔时直接给出原柱，避免 IDW 的无穷权重和重名岩性合并。
        if (request.useResourceBoreholes() && !nearest.isEmpty() && nearest.getFirst().distance() == 0) {
            var hole = nearest.getFirst().hole();
            String id = Long.toString(hole.id());
            var layers = hole.segments().stream().map(s -> new LayerSample(s.layerName(), s.topDepthM(),
                    s.bottomDepthM(), s.bottomDepthM() - s.topDepthM(), s.colorHex(), 1, 1,
                    List.of(new Source(id, Long.toString(s.id()), s.sourceRef())))).toList();
            return new VirtualResult(Long.toString(version.id()), project.crsKey(), VIRTUAL_ALGORITHM,
                    request.point(), 8, 2.0, 1, 0.0,
                    List.of(new Neighbor(id, hole.code(), 0.0, hole.sourceRef())), layers);
        }
        // 冻结 analysis_service.virtual_borehole 对外只给两位小数（round(.,2)）；
        // IDW 权重仍用全精度距离，输出再按 ties-to-even 舍入，保证与 Golden 同位。
        List<Neighbor> neighbors = nearest.stream().map(v -> new Neighbor(Long.toString(v.hole().id()), v.hole().code(),
                round2(v.distance()), v.hole().sourceRef())).toList();
        Map<String, List<WeightedSegment>> byLayer = new LinkedHashMap<>();
        for (BoreholeDistance value : nearest) {
            double weight = value.distance() == 0 ? Double.POSITIVE_INFINITY : 1.0 / Math.pow(value.distance(), 2);
            for (BoreholeSegment segment : value.hole().segments()) {
                byLayer.computeIfAbsent(segment.layerName(), ignored -> new ArrayList<>())
                        .add(new WeightedSegment(value.hole(), segment, weight));
            }
        }
        List<LayerSample> layers = new ArrayList<>();
        for (var entry : byLayer.entrySet()) {
            List<WeightedSegment> samples = entry.getValue();
            double den = samples.stream().mapToDouble(WeightedSegment::weight).sum();
            double top = samples.stream().mapToDouble(v -> v.segment().topDepthM() * v.weight()).sum() / den;
            double bottom = samples.stream().mapToDouble(v -> v.segment().bottomDepthM() * v.weight()).sum() / den;
            // 冻结参照：top/bottom 各自 round(.,2)，厚度由未舍入差值再 round(.,2)；
            // 不能用舍入后的 top/bottom 相减，否则 104.80/108.04→3.24 会偏离 3.23。
            double roundedTop = round2(top), roundedBottom = round2(bottom);
            String color = samples.stream().map(v -> v.segment().colorHex()).filter(v -> v != null).findFirst().orElse(null);
            List<Source> sources = samples.stream().map(v -> new Source(Long.toString(v.hole().id()),
                    Long.toString(v.segment().id()), v.segment().sourceRef())).toList();
            layers.add(new LayerSample(entry.getKey(), roundedTop, roundedBottom,
                    round2(bottom - top), color, samples.size(),
                    (int) samples.stream().map(v -> v.hole().id()).distinct().count(), sources));
        }
        return new VirtualResult(Long.toString(version.id()), project.crsKey(), VIRTUAL_ALGORITHM,
                request.point(), 8, 2.0, nearest.size(),
                nearest.isEmpty() ? null : round2(nearest.get(0).distance()), neighbors, layers);
    }

    private CorridorResult corridor(Project project, ModelVersion version, Input input, boolean resources) {
        List<CorridorHole> result = new ArrayList<>();
        for (Borehole hole : holes(version, resources)) {
            double dx = input.b.x() - input.a.x(), dy = input.b.y() - input.a.y();
            double s = ((hole.xM() - input.a.x()) * dx + (hole.yM() - input.a.y()) * dy) / (input.length * input.length);
            double projectedX = input.a.x() + s * dx, projectedY = input.a.y() + s * dy;
            // 偏距按 A→B 左法向给符号，与 Golden/论文一致：左侧为正、右侧为负。
            // 走廊筛选使用 |t|≤w，另按 Q05 限定 0≤s≤L。
            double offset = (hole.xM() - projectedX) * (-dy / input.length)
                    + (hole.yM() - projectedY) * (dx / input.length);
            if (Math.abs(offset) > input.width || s < 0 || s > 1) continue;
            List<CorridorSegment> segments = hole.segments().stream().map(seg -> new CorridorSegment(
                    Long.toString(seg.id()), seg.sequenceNo(), seg.layerName(), seg.topDepthM(), seg.bottomDepthM(),
                    seg.bottomDepthM() - seg.topDepthM(), hole.collarZM() - seg.topDepthM(),
                    hole.collarZM() - seg.bottomDepthM(), seg.colorHex(), seg.sourceRef())).toList();
            result.add(new CorridorHole(Long.toString(hole.id()), hole.code(), hole.name(), hole.sourceRef(),
                    new AnalysisModels.Point3(hole.xM(), hole.yM(), hole.collarZM()), hole.totalDepthM(),
                    new Point2(projectedX, projectedY), s * input.length,
                    offset, segments));
        }
        result.sort(Comparator.comparingDouble(CorridorHole::sM).thenComparing(CorridorHole::code));
        return new CorridorResult(Long.toString(version.id()), project.crsKey(), CORRIDOR_ALGORITHM,
                input.a, input.b, input.length, input.width, result.size(),
                result.stream().mapToInt(h -> h.segments().size()).sum(), result);
    }

    private ModelVersion resolveReady(long projectId, Long versionId) {
        // 分析版本必须由调用方显式提交；历史 READY 版本同样可读，供旧书签复现。
        // 不隐式选择项目 activeVersion，避免发布指针变化后同一请求改变语义。
        if (versionId == null) {
            throw DomainException.invalid("分析请求必须显式提供 modelVersionId",
                    List.of(new com.geomine3d.domain.common.FieldIssue(null, "modelVersionId",
                            null, "READY 版本 ID", null, "REQUIRED")));
        }
        ModelVersion version = versionService.get(projectId, versionId);
        if (version.draft()) throw new DomainException(ErrorCode.VERSION_NOT_READY, "分析只允许 READY/已发布版本");
        return version;
    }

    /** 冷层元数据：payload 由 {@link AnalysisCacheService} 在计算完成后填入。 */
    private AnalysisResultStore.Entry dbEntry(AnalysisCacheKey.Key key, ModelVersion version,
                                              Input input, String algorithmVersion) {
        return new AnalysisResultStore.Entry(key.fingerprint(), version.id(), algorithmVersion,
                input.a.x(), input.a.y(), input.b.x(), input.b.y(), input.width, null,
                Instant.now(clock));
    }

    private static Input input(Point2 a, Point2 b, Double width) {
        validatePoint(a); validatePoint(b);
        double length = Math.hypot(b.x() - a.x(), b.y() - a.y());
        if (!(length > 1e-6) || !Double.isFinite(length)) throw DomainException.invalid("剖面端点必须不同且有限");
        double w = width == null ? 300.0 : width;
        if (!(w > 0) || !Double.isFinite(w)) throw DomainException.invalid("corridorHalfWidthM 必须为正且有限");
        return new Input(a, b, length, w);
    }
    private static void validatePoint(Point2 point) {
        if (point == null || !Double.isFinite(point.x()) || !Double.isFinite(point.y()))
            throw DomainException.invalid("坐标必须是有限数值");
    }
    private static Bounds bounds(List<SectionRing> rings) {
        if (rings.isEmpty()) return null;
        // 包围盒沿用两位小数口径，与 Golden 的 bounds 逐值一致。
        return new Bounds(rings.stream().flatMap(r -> r.roundedVertices().stream()).mapToDouble(SectionLine::s).min().orElse(0),
                rings.stream().flatMap(r -> r.roundedVertices().stream()).mapToDouble(SectionLine::s).max().orElse(0),
                rings.stream().flatMap(r -> r.roundedVertices().stream()).mapToDouble(SectionLine::z).min().orElse(0),
                rings.stream().flatMap(r -> r.roundedVertices().stream()).mapToDouble(SectionLine::z).max().orElse(0));
    }
    private Path materialize(byte[] hash) {
        if (hash == null || fileBlobRepository.find(hash).isEmpty()) throw DomainException.notFound("资产文件元数据不存在");
        try {
            Path path = Files.createTempFile("geomine3d-analysis-", ".glb");
            try (InputStream input = objectStore.get(com.geomine3d.domain.model.BlobKeys.objectKey(hash))) {
                Files.copy(input, path, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
            return path;
        } catch (java.io.IOException e) { throw new DomainException(ErrorCode.INTERNAL_ERROR, "读取 GLB 临时文件失败"); }
    }
    private static double round2(double value) {
        // Python round(x, 2) 为 ties-to-even；Math.rint 与之一致。
        return Math.rint(value * 100.0) / 100.0;
    }
    private record Input(Point2 a, Point2 b, double length, double width) {}
    private record BoreholeDistance(Borehole hole, double distance) {}
    private record WeightedSegment(Borehole hole, BoreholeSegment segment, double weight) {}
}
