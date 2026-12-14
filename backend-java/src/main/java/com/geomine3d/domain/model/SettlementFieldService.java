package com.geomine3d.domain.model;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.Validators;
import com.geomine3d.domain.model.AssetService.StagedFile;
import com.geomine3d.domain.model.SettlementManifest.Layer;
import com.geomine3d.domain.model.SettlementManifest.Manifest;
import com.geomine3d.domain.model.SettlementManifest.Stage;
import com.geomine3d.domain.port.AssetRepository;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.domain.port.SettlementFieldRepository;
import com.geomine3d.domain.port.TransactionRunner;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/**
 * 模拟沉陷场用例（P4）：登记、读取与沿勘探线剖面采样。
 *
 * <p>职责边界：</p>
 * <ul>
 *   <li>只接受 {@code dataKind=simulated} 的生成工具产物，登记前独立复验 manifest、
 *       数组长度/sha256、逐对象字节区间和阶段单调性；</li>
 *   <li>把逐对象 GLB 哈希与目标版本的 {@code model_assets.render_sha256} 对齐，
 *       确保位移场绑定的是同一份 8 对象网格，而不是同名旧包；</li>
 *   <li>数组与 manifest 原样存内容寻址 blob，下载接口直接回源，ETag=内容哈希；</li>
 *   <li>剖面采样在 Java 内完成（npz 顶点位置 + bin 竖向位移），浏览器不接触 Python。</li>
 * </ul>
 */
@Service
public class SettlementFieldService {

    private static final long MAX_MANIFEST_BYTES = 4L * 1024 * 1024;
    private static final long MAX_DATA_BYTES = 512L * 1024 * 1024;
    private static final long MAX_NPZ_BYTES = 512L * 1024 * 1024;
    private static final int DEFAULT_SAMPLES = 201;
    private static final int MAX_SAMPLES = 2001;
    private static final String SOURCE = "Java settlement-fields · simulated";

    private final ProjectService projects;
    private final VersionService versions;
    private final AssetService assets;
    private final AssetRepository assetRepository;
    private final SettlementFieldRepository fields;
    private final TransactionRunner transactions;
    private final AuditService audit;
    private final Clock clock;

    /**
     * 剖面采样缓存：npz 顶点位置按“npz 哈希 + 对象编码”缓存，位移数组按内容哈希缓存。
     * 均为有界 LRU，避免每次切阶段都从 MinIO 重读 20 MB 级文件。
     */
    private final Map<String, float[]> positionsCache = Collections.synchronizedMap(
            new LinkedHashMap<>(16, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, float[]> eldest) {
                    return size() > 8;
                }
            });
    private final Map<String, byte[]> dataCache = Collections.synchronizedMap(
            new LinkedHashMap<>(4, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, byte[]> eldest) {
                    return size() > 2;
                }
            });

    public SettlementFieldService(ProjectService projects, VersionService versions, AssetService assets,
                                  AssetRepository assetRepository, SettlementFieldRepository fields,
                                  TransactionRunner transactions, AuditService audit, Clock clock) {
        this.projects = projects;
        this.versions = versions;
        this.assets = assets;
        this.assetRepository = assetRepository;
        this.fields = fields;
        this.transactions = transactions;
        this.audit = audit;
        this.clock = clock;
    }

    // ------------------------------------------------------------------
    // 查询
    // ------------------------------------------------------------------

    public List<SettlementField> list(long projectId, long versionId) {
        versions.get(projectId, versionId);
        return fields.list(projectId, versionId);
    }

    public SettlementField get(long projectId, long versionId, long fieldId) {
        versions.get(projectId, versionId);
        return fields.find(projectId, versionId, fieldId)
                .orElseThrow(() -> DomainException.notFound("沉陷场不存在或不属于该版本"));
    }

    /** manifest 下载（ETag 由调用方按内容哈希生成）。 */
    public AssetFile manifestFile(long projectId, long versionId, long fieldId) {
        SettlementField field = get(projectId, versionId, fieldId);
        return assets.readBlob(field.manifestSha256(), "application/json");
    }

    /** float32 位移数组下载。 */
    public AssetFile dataFile(long projectId, long versionId, long fieldId) {
        SettlementField field = get(projectId, versionId, fieldId);
        return assets.readBlob(field.dataSha256(), "application/octet-stream");
    }

    // ------------------------------------------------------------------
    // 登记
    // ------------------------------------------------------------------

    public record Registration(SettlementField field, boolean reused) {
    }

    /**
     * 登记一份模拟沉陷场。{@code (version, fieldName)} 唯一；同内容重放幂等，
     * 同名不同内容返回 409，避免把两份场混在一条资产上。
     */
    public Registration register(long projectId, long versionId, long actor, String trace,
                                 String fieldName, PendingUpload manifestUpload,
                                 PendingUpload dataUpload, PendingUpload npzUpload) {
        String name = Validators.requireText(fieldName, "fieldName", 120);
        projects.requireWritable(projectId);
        ModelVersion version = versions.get(projectId, versionId);
        if (version.state() != com.geomine3d.domain.project.VersionState.READY) {
            throw new DomainException(ErrorCode.VERSION_NOT_READY,
                    "沉陷场只能绑定到已封存（READY）的正式版本");
        }

        StagedFile manifest = null;
        StagedFile data = null;
        StagedFile npz = null;
        try {
            manifest = stage(manifestUpload, MAX_MANIFEST_BYTES, "manifest");
            data = stage(dataUpload, MAX_DATA_BYTES, "位移数组");
            npz = npzUpload == null ? null : stage(npzUpload, MAX_NPZ_BYTES, "npz");

            byte[] manifestBytes = Files.readAllBytes(manifest.path());
            byte[] dataBytes = Files.readAllBytes(data.path());
            Manifest parsed = SettlementManifest.parse(manifestBytes, dataBytes, name);
            requireVersionBinding(version, parsed);

            byte[] npzBytes = npz == null ? null : Files.readAllBytes(npz.path());
            if (npzBytes != null && !parsed.layers().isEmpty()
                    && NpyReader.readPositions(npzBytes, parsed.layers().get(0).code()) == null) {
                throw SettlementManifest.invalid("npz 缺少 positions_"
                        + parsed.layers().get(0).code() + "，无法按任意剖面线采样");
            }

            try {
                for (StagedFile file : new StagedFile[]{manifest, data, npz}) {
                    if (file != null) {
                        assets.store(file);
                    }
                }
            } catch (DomainException error) {
                throw new DomainException(error.errorCode(), "保存沉陷场文件失败：" + error.getMessage());
            }

            StagedFile finalManifest = manifest;
            StagedFile finalData = data;
            StagedFile finalNpz = npz;
            return transactions.inTransaction(() -> registerBatch(version, actor, trace, name,
                    parsed, finalManifest, finalData, finalNpz));
        } catch (IOException error) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "读取上传文件失败：" + error.getMessage());
        } catch (RuntimeException failure) {
            ErrorCode code = failure instanceof DomainException domain
                    ? domain.errorCode() : ErrorCode.INTERNAL_ERROR;
            try {
                Map<String, Object> detail = new HashMap<>();
                detail.put("errorCode", code.name());
                detail.put("fieldName", name);
                detail.put("source", SOURCE);
                transactions.inTransaction(() -> audit.recordFailure(projectId, versionId, actor,
                        AuditAction.SETTLEMENT_FIELD_REGISTER, trace, detail));
            } catch (RuntimeException auditFailure) {
                failure.addSuppressed(auditFailure);
            }
            throw failure;
        } finally {
            closeQuietly(manifest);
            closeQuietly(data);
            closeQuietly(npz);
        }
    }

    private Registration registerBatch(ModelVersion version, long actor, String trace, String name,
                                       Manifest parsed, StagedFile manifest, StagedFile data,
                                       StagedFile npz) {
        long projectId = version.projectId();
        fields.lockProject(projectId);
        projects.requireWritable(projectId);
        Optional<SettlementField> existing = fields.findByName(projectId, version.id(), name);
        if (existing.isPresent()) {
            SettlementField current = existing.get();
            if (same(current.dataSha256(), data.sha256())
                    && same(current.manifestSha256(), manifest.sha256())
                    && same(current.npzSha256(), npz == null ? null : npz.sha256())) {
                audit.recordSuccess(projectId, version.id(), actor,
                        AuditAction.SETTLEMENT_FIELD_REGISTER, trace,
                        auditDetail(current, true));
                return new Registration(current, true);
            }
            throw new DomainException(ErrorCode.ASSET_CONFLICT,
                    "版本 " + version.versionNo() + " 已登记同名沉陷场「" + name + "」且内容不同");
        }

        Instant now = Instant.now(clock);
        assets.registerBlob(manifest, now);
        assets.registerBlob(data, now);
        if (npz != null) {
            assets.registerBlob(npz, now);
        }
        SettlementField inserted = new SettlementField(0L, projectId, version.id(), name,
                parsed.dataKind(), parsed.declaration(), parsed.generatedUtc(),
                parsed.maxSubsidenceM(), parsed.stages().size(), parsed.layers().size(),
                parsed.layers().stream().mapToInt(Layer::vertexCount).sum(),
                data.sha256(), manifest.sha256(), npz == null ? null : npz.sha256(),
                parsed.stagesJson(), actor, now);
        fields.insert(inserted);
        SettlementField saved = fields.findByName(projectId, version.id(), name)
                .orElseThrow(() -> new DomainException(ErrorCode.INTERNAL_ERROR, "沉陷场登记后无法读取"));
        audit.recordSuccess(projectId, version.id(), actor, AuditAction.SETTLEMENT_FIELD_REGISTER,
                trace, auditDetail(saved, false));
        return new Registration(saved, false);
    }

    /**
     * 绑定校验：版本的 catalog 哈希、逐对象 GLB 哈希与对象编码集合必须与 manifest 一致。
     * 这一步把“同名旧包/旧场”挡在登记之前。
     */
    private void requireVersionBinding(ModelVersion version, Manifest parsed) {
        String catalogHex = BlobKeys.toHex(version.catalogSha256());
        String manifestCatalog = parsed.root().path("modelPackage").path("catalogSha256").asText("");
        if (catalogHex == null || !catalogHex.equalsIgnoreCase(manifestCatalog)) {
            throw SettlementManifest.invalid("manifest 的 catalogSha256 与目标版本不一致"
                    + "（版本 " + catalogHex + " / manifest " + manifestCatalog + "）");
        }
        Map<String, ModelAsset> byCode = new HashMap<>();
        for (ModelAsset asset : assetRepository.findByVersionId(version.id())) {
            byCode.put(asset.code().toUpperCase(), asset);
        }
        if (byCode.size() != parsed.layers().size()) {
            throw SettlementManifest.invalid("目标版本有 " + byCode.size()
                    + " 个地层对象，manifest 有 " + parsed.layers().size() + " 个");
        }
        for (Layer layer : parsed.layers()) {
            ModelAsset asset = byCode.get(layer.code());
            if (asset == null) {
                throw SettlementManifest.invalid("manifest 对象 " + layer.code() + " 不在目标版本中");
            }
            if (!layer.glbSha256().equalsIgnoreCase(BlobKeys.toHex(asset.renderSha256()))) {
                throw SettlementManifest.invalid("对象 " + layer.code()
                        + " 的 GLB 哈希与目标版本资产不一致（可能传了旧包/旧场）");
            }
        }
    }

    private StagedFile stage(PendingUpload upload, long limit, String what) {
        if (upload == null) {
            throw SettlementManifest.invalid("缺少 " + what + " 文件");
        }
        if (upload.size() > limit) {
            throw new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                    what + " 超过限制 " + (limit / 1024 / 1024) + " MB");
        }
        return assets.stage(upload);
    }

    // ------------------------------------------------------------------
    // 剖面采样
    // ------------------------------------------------------------------

    /**
     * 沿 A→B（项目 CRS 绝对坐标或模型局部坐标）在某个阶段采样下沉曲线。
     * 位移场只有竖向分量（dx=dy=0），dz 为负表示下沉，单位米。
     */
    public SettlementProfileResult profile(long projectId, long versionId, long fieldId,
                                           double ax, double ay, double bx, double by,
                                           String layerCode, Integer stageParam, int samples) {
        SettlementField field = get(projectId, versionId, fieldId);
        ModelVersion version = versions.get(projectId, versionId);
        Manifest manifest = SettlementManifest.parseStored(
                readBlobBytes(field.manifestSha256(), MAX_MANIFEST_BYTES, "manifest"));
        if (manifest.stages().isEmpty() || manifest.layers().isEmpty()) {
            throw SettlementManifest.invalid("沉陷场 manifest 缺少 stages/layers");
        }
        int stageIndex = stageParam == null ? manifest.stages().size() - 1 : stageParam;
        if (stageIndex < 0 || stageIndex >= manifest.stages().size()) {
            throw SettlementManifest.invalid("阶段序号越界: " + stageIndex + "（共 "
                    + manifest.stages().size() + " 期）");
        }
        String code = (layerCode == null || layerCode.isBlank())
                ? manifest.layers().get(0).code() : layerCode.trim().toUpperCase();
        Layer layer = manifest.layers().stream().filter(item -> item.code().equals(code))
                .findFirst().orElseThrow(() -> DomainException.notFound("沉陷场里没有对象 " + code));
        Stage stage = manifest.stages().get(stageIndex);

        double localAx = toLocal(ax, version.originXm());
        double localAy = toLocal(ay, version.originYm());
        double localBx = toLocal(bx, version.originXm());
        double localBy = toLocal(by, version.originYm());
        double length = Math.hypot(localBx - localAx, localBy - localAy);
        if (length <= 1e-6) {
            throw SettlementManifest.invalid("剖面线长度为 0，请给出两个不同的端点");
        }
        int sampleCount = Math.max(2, Math.min(samples <= 0 ? DEFAULT_SAMPLES : samples, MAX_SAMPLES));

        float[] positions = field.npzSha256() == null ? null : loadPositions(field, code);
        List<SettlementProfileResult.Point> points;
        if (positions == null) {
            // npz 缺失时只能回退生成工具写入的默认剖面（且仅最终阶段）。
            points = defaultProfilePoints(manifest.root(), stageIndex, manifest.stages().size() - 1);
            if (points == null) {
                throw SettlementManifest.invalid("沉陷场缺少 npz 顶点位置，无法对任意剖面线采样");
            }
        } else {
            byte[] data = loadData(field);
            points = sampleLine(data, layer, stageIndex, positions, localAx, localAy,
                    localBx, localBy, length, sampleCount);
        }

        double minDz = 0;
        double maxAbs = 0;
        for (SettlementProfileResult.Point point : points) {
            minDz = Math.min(minDz, point.dz());
            maxAbs = Math.max(maxAbs, Math.abs(point.dz()));
        }
        String direction;
        String directionLabel;
        if (minDz < -1e-9) {
            direction = "downward";
            directionLabel = "竖向向下（负值为下沉）";
        } else if (maxAbs > 1e-9) {
            direction = "upward";
            directionLabel = "竖向向上（正值为抬升）";
        } else {
            direction = "none";
            directionLabel = "该阶段沿线无竖向位移";
        }

        return new SettlementProfileResult(field.id(), field.fieldName(), code, stageIndex,
                stage.months(), stage.label(), ax, ay, bx, by, length, direction, directionLabel,
                "Java 沉陷场资产 · " + field.declaration(), field.dataKind(), "m",
                points.size(), minDz, maxAbs, points);
    }

    private List<SettlementProfileResult.Point> sampleLine(byte[] data, Layer layer, int stageIndex,
                                                           float[] positions, double ax, double ay,
                                                           double bx, double by, double length,
                                                           int samples) {
        long start = layer.byteOffset() + (long) stageIndex * layer.stageStrideBytes();
        long end = start + (long) layer.vertexCount() * 12;
        if (start < 0 || end > data.length) {
            throw SettlementManifest.invalid("阶段 " + stageIndex + " 的字节区间越界");
        }
        ByteBuffer buffer = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int count = layer.vertexCount();
        List<SettlementProfileResult.Point> points = new ArrayList<>(samples);
        for (int i = 0; i < samples; i += 1) {
            double t = samples == 1 ? 0 : (double) i / (samples - 1);
            double x = ax + (bx - ax) * t;
            double y = ay + (by - ay) * t;
            int nearest = nearestVertex(positions, count, x, y);
            float dz = buffer.getFloat((int) (start + (long) nearest * 12 + 8));
            points.add(new SettlementProfileResult.Point(t * length, dz));
        }
        return points;
    }

    /** 最近顶点（XY 平面）；逐对象 8k–120k 顶点 × 201 采样，单线程毫秒级。 */
    private static int nearestVertex(float[] positions, int count, double x, double y) {
        int nearest = 0;
        double best = Double.MAX_VALUE;
        for (int v = 0; v < count; v += 1) {
            double dx = positions[v * 3] - x;
            double dy = positions[v * 3 + 1] - y;
            double distance = dx * dx + dy * dy;
            if (distance < best) {
                best = distance;
                nearest = v;
            }
        }
        return nearest;
    }

    /** 无 npz 时回退 manifest.defaultProfile（生成工具按最大工作面主轴给出，仅最终阶段）。 */
    private static List<SettlementProfileResult.Point> defaultProfilePoints(
            JsonNode root, int stageIndex, int finalStage) {
        if (stageIndex != finalStage) {
            return null;
        }
        JsonNode profile = root.path("defaultProfile");
        JsonNode points = profile.path("points");
        if (!points.isArray() || points.isEmpty()) {
            return null;
        }
        List<SettlementProfileResult.Point> result = new ArrayList<>(points.size());
        for (JsonNode point : points) {
            result.add(new SettlementProfileResult.Point(
                    point.path("s").asDouble(0), point.path("dz").asDouble(0)));
        }
        return result;
    }

    private float[] loadPositions(SettlementField field, String code) {
        String npzHex = BlobKeys.toHex(field.npzSha256());
        String key = npzHex + ":" + code;
        float[] cached = positionsCache.get(key);
        if (cached != null) {
            return cached;
        }
        byte[] npz = readBlobBytes(field.npzSha256(), MAX_NPZ_BYTES, "npz");
        float[] positions = NpyReader.readPositions(npz, code);
        if (positions != null) {
            positionsCache.put(key, positions);
        }
        return positions;
    }

    private byte[] loadData(SettlementField field) {
        String key = BlobKeys.toHex(field.dataSha256());
        byte[] cached = dataCache.get(key);
        if (cached != null) {
            return cached;
        }
        byte[] data = readBlobBytes(field.dataSha256(), MAX_DATA_BYTES, "位移数组");
        dataCache.put(key, data);
        return data;
    }

    private byte[] readBlobBytes(byte[] sha256, long limit, String what) {
        AssetFile file = assets.readBlob(sha256, "application/octet-stream");
        if (file.sizeBytes() > limit) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, what + " 超过服务端读取上限");
        }
        try (InputStream in = file.open()) {
            return in.readAllBytes();
        } catch (IOException error) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "读取" + what + "失败：" + error.getMessage());
        }
    }

    private static double toLocal(double value, Double origin) {
        // 项目 CRS 绝对坐标（Gauss-Kruger，量级 1e7）减去版本工程原点；
        // 量级较小的值视为已经是模型局部坐标（测试/夹具）。
        if (Math.abs(value) > 100000 && origin != null) {
            return value - origin;
        }
        return value;
    }

    // ------------------------------------------------------------------
    // 辅助
    // ------------------------------------------------------------------

    private static Map<String, Object> auditDetail(SettlementField field, boolean reused) {
        Map<String, Object> detail = new HashMap<>();
        detail.put("fieldId", Long.toString(field.id()));
        detail.put("fieldName", field.fieldName());
        detail.put("dataSha256", BlobKeys.toHex(field.dataSha256()));
        detail.put("manifestSha256", BlobKeys.toHex(field.manifestSha256()));
        detail.put("npzSha256", BlobKeys.toHex(field.npzSha256()));
        detail.put("stageCount", field.stageCount());
        detail.put("layerCount", field.layerCount());
        detail.put("vertexCount", field.vertexCount());
        detail.put("dataKind", field.dataKind());
        detail.put("reused", reused);
        detail.put("source", SOURCE);
        return detail;
    }

    private static boolean same(byte[] a, byte[] b) {
        return Objects.equals(BlobKeys.toHex(a), BlobKeys.toHex(b));
    }

    private static void closeQuietly(StagedFile file) {
        if (file != null) {
            file.close();
        }
    }
}
