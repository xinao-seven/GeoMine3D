package com.geomine3d.domain.packageimport;

import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.model.BlobKeys;
import com.geomine3d.domain.model.ModelAsset;
import com.geomine3d.domain.port.AssetRepository;
import com.geomine3d.domain.port.BoreholeRepository;
import com.geomine3d.domain.port.FileBlobRepository;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.domain.port.PackageStager;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.domain.port.ProjectRepository;
import com.geomine3d.domain.port.TraceContext;
import com.geomine3d.domain.port.TransactionRunner;
import com.geomine3d.domain.port.VersionRepository;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionState;
import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 交付包导入用例（W2-01/W2-03）。
 *
 * <p>流程：流式暂存 → catalog 契约校验 → 逐层 GLB 流式校验 → 钻孔快照校验 →
 * 生成包清单 → 内容寻址写对象存储 → 单事务登记版本/资产/钻孔/导入记录/审计 → 密封 READY。</p>
 *
 * <p>并发与回滚：</p>
 * <ul>
 *   <li>版本去重键 {@code (project_id, package_manifest_sha256, borehole_snapshot_sha256)}
 *       由数据库唯一约束收敛；同包并发时失败方在事务回滚后重新查询并复用已登记版本。</li>
 *   <li>校验失败不产生任何版本/资产；失败诊断在回滚后单独持久化为 FAILED 导入记录。</li>
 *   <li>对象存储先写、DB 后写，最坏留下孤儿对象，不会出现“DB 有记录但对象不存在”。</li>
 * </ul>
 *
 * <p>坐标约定：版本原点与资产三角形都保持真实工程坐标/真实比例；{@code display_z_scale}
 * 只写入版本显示属性，不参与任何计算。首版不登记 VTU、z20 与合并场景，catalog 引用它们时
 * 会返回可定位的 422。</p>
 */
@Service
public class PackageImportService {

    private static final long MAX_CATALOG_BYTES = 8L * 1024 * 1024;
    private static final int MAX_WARNING_PATHS = 20;
    private static final int MAX_ATTEMPTS = 3;
    private static final String DEFAULT_LABEL = "导入版本";

    private final ProjectService projectService;
    private final ProjectRepository projectRepository;
    private final VersionRepository versionRepository;
    private final AssetRepository assetRepository;
    private final FileBlobRepository fileBlobRepository;
    private final BoreholeRepository boreholeRepository;
    private final ImportRunRepository importRunRepository;
    private final ObjectStore objectStore;
    private final PackageStager packageStager;
    private final DeliveryCatalogReader catalogReader;
    private final BoreholeSnapshotReader snapshotReader;
    private final PackageManifestBuilder manifestBuilder;
    private final AuditService auditService;
    private final TransactionRunner transactionRunner;
    private final TraceContext traceContext;
    private final Clock clock;

    public PackageImportService(ProjectService projectService,
                                ProjectRepository projectRepository,
                                VersionRepository versionRepository,
                                AssetRepository assetRepository,
                                FileBlobRepository fileBlobRepository,
                                BoreholeRepository boreholeRepository,
                                ImportRunRepository importRunRepository,
                                ObjectStore objectStore,
                                PackageStager packageStager,
                                DeliveryCatalogReader catalogReader,
                                BoreholeSnapshotReader snapshotReader,
                                PackageManifestBuilder manifestBuilder,
                                AuditService auditService,
                                TransactionRunner transactionRunner,
                                TraceContext traceContext,
                                Clock clock) {
        this.projectService = projectService;
        this.projectRepository = projectRepository;
        this.versionRepository = versionRepository;
        this.assetRepository = assetRepository;
        this.fileBlobRepository = fileBlobRepository;
        this.boreholeRepository = boreholeRepository;
        this.importRunRepository = importRunRepository;
        this.objectStore = objectStore;
        this.packageStager = packageStager;
        this.catalogReader = catalogReader;
        this.snapshotReader = snapshotReader;
        this.manifestBuilder = manifestBuilder;
        this.auditService = auditService;
        this.transactionRunner = transactionRunner;
        this.traceContext = traceContext;
        this.clock = clock;
    }

    /**
     * 同步导入一个交付包。
     *
     * @param label                 版本标签；为空时用 catalog.variant 或“导入版本”
     * @param folderFiles           文件夹 multipart 文件（带包内相对路径）
     * @param archive               ZIP 上传；与 folderFiles 二选一
     * @param boreholeSnapshotBytes 可选钻孔快照 JSON；为空表示 Q03 允许的无钻孔 READY 版本
     */
    public PackageImportResult importPackage(long projectId, String label,
                                             List<PackageUpload> folderFiles,
                                             PendingUpload archive,
                                             byte[] boreholeSnapshotBytes,
                                             long actorId) {
        String traceId = traceContext.currentTraceId();
        StagedPackage staged;
        try {
            staged = stagePackage(projectId, folderFiles, archive);
        } catch (DomainException e) {
            // 暂存阶段（路径穿越、限额等）失败也要留下 FAILED 诊断；此时还没有暂存目录可清理。
            persistFailure(projectId, actorId, traceId, e.details(), null);
            throw e;
        } catch (RuntimeException e) {
            persistFailure(projectId, actorId, traceId,
                    List.of(new FieldIssue(null, null, null, null, null, "IMPORT_FAILED")), null);
            throw e;
        }
        try {
            return importStaged(projectId, label, staged, boreholeSnapshotBytes, actorId,
                    traceId, null, ProgressListener.NOOP);
        } finally {
            packageStager.cleanup(staged);
        }
    }

    /**
     * 只做流式暂存，供 W7-02 异步导入在请求线程内先把上传落到临时目录。
     * 目录归调用方所有：异步任务结束（无论成败）必须调用 {@link PackageStager#cleanup}。
     */
    public StagedPackage stagePackage(long projectId, List<PackageUpload> folderFiles,
                                      PendingUpload archive) {
        projectService.requireWritable(projectId);
        return packageStager.stage(folderFiles, archive);
    }

    /**
     * 对已暂存的包执行校验与登记。
     *
     * <p>{@code jobId == null} 表示同步导入：按原有语义新建 SUCCESS/FAILED 运行记录。
     * 非空表示 W7-02 异步任务：把状态机行更新为 SUCCESS/FAILED，不额外插入记录。</p>
     */
    public PackageImportResult importStaged(long projectId, String label, StagedPackage staged,
                                            byte[] boreholeSnapshotBytes, long actorId,
                                            String traceId, Long jobId,
                                            ProgressListener progress) {
        ProgressListener listener = progress == null ? ProgressListener.NOOP : progress;
        try {
            Project project = projectService.requireWritable(projectId);
            StagedPackage effective = stripSingleWrapperRoot(staged);
            listener.report(10, "VALIDATING");
            ValidatedPackage data = validate(effective, project, boreholeSnapshotBytes);
            listener.report(45, "VALIDATED");
            String versionLabel = normalizeLabel(label, data.catalog());
            return persist(projectId, effective, data, versionLabel, actorId, traceId, jobId, listener);
        } catch (DomainException e) {
            persistFailure(projectId, actorId, traceId, e.details(), jobId);
            throw e;
        } catch (RuntimeException e) {
            persistFailure(projectId, actorId, traceId,
                    List.of(new FieldIssue(null, null, null, null, null, "IMPORT_FAILED")), jobId);
            throw e;
        }
    }

    /** 查询一次导入运行；不存在或不属于该项目都返回 404。 */
    public ImportRun getImportRun(long projectId, long importRunId) {
        projectService.get(projectId);
        return importRunRepository.findByProjectIdAndId(projectId, importRunId)
                .orElseThrow(() -> DomainException.notFound("导入记录不存在或不属于该项目"));
    }

    // ------------------------------------------------------------------
    // 校验
    // ------------------------------------------------------------------

    private ValidatedPackage validate(StagedPackage staged, Project project, byte[] snapshotBytes) {
        StagedPackageFile catalogFile = staged.catalog()
                .orElseThrow(PackageImportService::catalogMissing);
        if (catalogFile.sizeBytes() > MAX_CATALOG_BYTES) {
            throw new DomainException(ErrorCode.PACKAGE_INVALID, "catalog.json 过大",
                    List.of(new FieldIssue(null, "catalog.json", StagedPackage.CATALOG_PATH,
                            "<= " + MAX_CATALOG_BYTES + " 字节",
                            String.valueOf(catalogFile.sizeBytes()), "CATALOG_TOO_LARGE")));
        }
        byte[] catalogBytes = readCatalog(catalogFile);
        DeliveryCatalog catalog = catalogReader.read(catalogBytes);

        List<String> warnings = new ArrayList<>();
        Set<String> consumed = new LinkedHashSet<>();
        consumed.add(StagedPackage.CATALOG_PATH);
        for (int i = 0; i < catalog.layers().size(); i++) {
            DeliveryLayer layer = catalog.layers().get(i);
            String renderField = "layers[" + i + "].glb.path";
            String shellField = "layers[" + i + "].shell_glb.path";
            StagedPackageFile render = requireFile(staged, layer.renderPath(), layer.code(), renderField);
            StagedPackageFile shell = requireFile(staged, layer.shellPath(), layer.code(), shellField);
            GlbReader.validate(render.localPath(), new GlbSource(layer.code(), layer.renderPath()));
            GlbReader.validate(shell.localPath(), new GlbSource(layer.code(), layer.shellPath()));
            consumed.add(render.path());
            consumed.add(shell.path());
            if (BlobKeys.same(render.sha256(), shell.sha256())) {
                warnings.add(layer.code()
                        + ": 渲染轨与闭合壳逐字节相同，shared_geometry=true（共用同一内容寻址对象）");
            }
        }

        boolean snapshotProvided = snapshotBytes != null && snapshotBytes.length > 0;
        byte[] effectiveSnapshotBytes = snapshotProvided
                ? snapshotBytes : BoreholeSnapshot.EMPTY_CANONICAL_BYTES;
        BoreholeSnapshot snapshot = snapshotProvided
                ? snapshotReader.read(effectiveSnapshotBytes) : BoreholeSnapshot.emptySnapshot();
        if (snapshot.isEmpty()) {
            if (!snapshotProvided) {
                warnings.add("未提供钻孔快照：按 Q03 裁决密封一个真正无钻孔的 READY 版本");
            }
        } else {
            requireSnapshotCrs(project, snapshot);
        }
        byte[] snapshotSha = Digests.sha256(effectiveSnapshotBytes);

        List<String> unusedPaths = staged.files().stream()
                .map(StagedPackageFile::path)
                .filter(path -> !consumed.contains(path))
                .sorted()
                .toList();
        if (!unusedPaths.isEmpty()) {
            warnings.add(unusedWarning(unusedPaths));
        }

        byte[] manifestBytes = manifestBuilder.build(staged.files(),
                BlobKeys.toHex(catalogFile.sha256()), BlobKeys.toHex(snapshotSha));
        byte[] manifestSha = Digests.sha256(manifestBytes);

        LinkedHashMap<String, BlobPayload> blobs = new LinkedHashMap<>();
        addBlob(blobs, new BlobPayload(catalogFile.sha256(), catalogFile.sizeBytes(),
                catalogFile.localPath(), null, "application/json"));
        for (DeliveryLayer layer : catalog.layers()) {
            StagedPackageFile render = staged.find(layer.renderPath()).orElseThrow();
            StagedPackageFile shell = staged.find(layer.shellPath()).orElseThrow();
            addBlob(blobs, new BlobPayload(render.sha256(), render.sizeBytes(),
                    render.localPath(), null, "model/gltf-binary"));
            addBlob(blobs, new BlobPayload(shell.sha256(), shell.sizeBytes(),
                    shell.localPath(), null, "model/gltf-binary"));
        }
        addBlob(blobs, new BlobPayload(snapshotSha, effectiveSnapshotBytes.length,
                null, effectiveSnapshotBytes, "application/json"));
        addBlob(blobs, new BlobPayload(manifestSha, manifestBytes.length,
                null, manifestBytes, "application/json"));

        return new ValidatedPackage(catalog, snapshot, catalogFile.sha256(), manifestSha,
                snapshotSha, List.copyOf(blobs.values()), List.copyOf(warnings));
    }

    private static void requireSnapshotCrs(Project project, BoreholeSnapshot snapshot) {
        if (snapshot.crsKey() == null || snapshot.crsKey().isBlank()) {
            throw new DomainException(ErrorCode.PACKAGE_INVALID,
                    "钻孔快照缺少 crsKey，无法确认与项目 CRS 一致",
                    List.of(new FieldIssue(null, "crsKey", "boreholeSnapshot",
                            project.crsKey(), null, "SNAPSHOT_CRS_MISSING")));
        }
        if (!snapshot.crsKey().equalsIgnoreCase(project.crsKey())) {
            throw new DomainException(ErrorCode.PACKAGE_INVALID,
                    "钻孔快照 CRS 与项目不一致",
                    List.of(new FieldIssue(null, "crsKey", "boreholeSnapshot",
                            project.crsKey(), snapshot.crsKey(), "SNAPSHOT_CRS_MISMATCH")));
        }
    }

    private static String unusedWarning(List<String> unusedPaths) {
        List<String> shown = unusedPaths.size() <= MAX_WARNING_PATHS
                ? unusedPaths
                : unusedPaths.subList(0, MAX_WARNING_PATHS);
        String suffix = unusedPaths.size() > MAX_WARNING_PATHS
                ? " 等 " + unusedPaths.size() + " 个" : "";
        return "包内存在首版未消费的辅助文件（VTU/z20/合并场景等只计入包清单，不登记为资产）："
                + shown + suffix;
    }

    private static StagedPackageFile requireFile(StagedPackage staged, String path, String code,
                                                 String field) {
        return staged.find(path).orElseThrow(() -> new DomainException(ErrorCode.PACKAGE_INVALID,
                "交付包缺少文件：" + path,
                List.of(new FieldIssue(code, field, path, "存在且可解析的 GLB", null, "MISSING_FILE"))));
    }

    private static DomainException catalogMissing() {
        return new DomainException(ErrorCode.PACKAGE_INVALID,
                "交付包根目录缺少 catalog.json（或存在多个包装目录导致无法定位）",
                List.of(new FieldIssue(null, "catalog.json", StagedPackage.CATALOG_PATH,
                        "包根目录 catalog.json", null, "MISSING_CATALOG")));
    }

    private static byte[] readCatalog(StagedPackageFile catalogFile) {
        try {
            return Files.readAllBytes(catalogFile.localPath());
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "读取暂存 catalog.json 失败：" + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // 登记（事务 + 并发复用）
    // ------------------------------------------------------------------

    private PackageImportResult persist(long projectId, StagedPackage staged, ValidatedPackage data,
                                        String label, long actorId, String traceId, Long jobId,
                                        ProgressListener progress) {
        progress.report(55, "STORING");
        storeBlobs(data.blobs());
        progress.report(70, "STORED");

        Optional<ModelVersion> existing = versionRepository.findByProjectIdAndManifestAndSnapshot(
                projectId, data.manifestSha256(), data.snapshotSha256());
        if (existing.isPresent()) {
            return reuse(projectId, existing.get(), data, actorId, traceId, jobId);
        }

        DomainException lastConflict = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                progress.report(85, "REGISTERING");
                return transactionRunner.inTransaction(
                        () -> insertNew(projectId, staged, data, label, actorId, traceId, jobId));
            } catch (DomainException e) {
                if (e.errorCode() != ErrorCode.CONFLICT) {
                    // 失败诊断统一由 importStaged 的外层 catch 持久化，避免重复记录
                    throw e;
                }
                // 同包并发：唯一约束让一方失败；重新查询已登记版本并复用
                Optional<ModelVersion> concurrent = versionRepository
                        .findByProjectIdAndManifestAndSnapshot(
                                projectId, data.manifestSha256(), data.snapshotSha256());
                if (concurrent.isPresent()) {
                    return reuse(projectId, concurrent.get(), data, actorId, traceId, jobId);
                }
                lastConflict = e;
            } catch (RuntimeException e) {
                // 失败诊断统一由 importStaged 的外层 catch 持久化
                throw e;
            }
        }
        throw lastConflict == null
                ? new DomainException(ErrorCode.CONFLICT, "并发导入冲突，请重试")
                : lastConflict;
    }

    private PackageImportResult insertNew(long projectId, StagedPackage staged,
                                          ValidatedPackage data, String label,
                                          long actorId, String traceId, Long jobId) {
        Instant now = Instant.now(clock);
        for (BlobPayload blob : data.blobs()) {
            fileBlobRepository.insertIfAbsent(blob.sha256(), blob.sizeBytes(), now);
        }

        long versionNo = versionRepository.nextVersionNo(projectId);
        DeliveryCatalog catalog = data.catalog();
        // 数据库只存真实工程坐标；display_z_scale 只是显示属性
        ModelVersion version = new ModelVersion(
                0L, projectId, versionNo, label, VersionState.READY,
                catalog.originXm(), catalog.originYm(), catalog.originZm(),
                catalog.displayZScale(),
                data.catalogSha256(), data.manifestSha256(), data.snapshotSha256(),
                actorId, now, now);
        ModelVersion inserted = versionRepository.insert(version);

        for (DeliveryLayer layer : catalog.layers()) {
            StagedPackageFile render = staged.find(layer.renderPath()).orElseThrow();
            StagedPackageFile shell = staged.find(layer.shellPath()).orElseThrow();
            assetRepository.insert(new ModelAsset(
                    0L, inserted.id(), layer.code(), layer.layerIndex(), layer.name(),
                    layer.kind(), layer.colorHex(),
                    render.sha256(), shell.sha256(), null));
        }
        boreholeRepository.insertAll(inserted.id(), data.snapshot().holes());

        ImportRun run = recordSuccess(jobId, projectId, inserted.id(), actorId, traceId,
                data.warnings(), now);
        auditService.recordSuccess(projectId, inserted.id(), actorId, AuditAction.PACKAGE_IMPORT,
                traceId, auditDetail(data, false));
        if (!projectRepository.touchRevision(projectId, now)) {
            throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，导入未登记");
        }
        return new PackageImportResult(run, inserted, false, data.warnings());
    }

    private PackageImportResult reuse(long projectId, ModelVersion existing, ValidatedPackage data,
                                      long actorId, String traceId, Long jobId) {
        Instant now = Instant.now(clock);
        return transactionRunner.inTransaction(() -> {
            ImportRun run = recordSuccess(jobId, projectId, existing.id(), actorId, traceId,
                    data.warnings(), now);
            auditService.recordSuccess(projectId, existing.id(), actorId,
                    AuditAction.PACKAGE_IMPORT, traceId, auditDetail(data, true));
            return new PackageImportResult(run, existing, true, data.warnings());
        });
    }

    /**
     * 成功运行记录：同步导入新建一行；异步任务把既有任务行推进到 SUCCESS。
     * 二者都在业务事务内完成，保证“版本可见”与“任务终态”同时提交。
     */
    private ImportRun recordSuccess(Long jobId, long projectId, long modelVersionId, long actorId,
                                    String traceId, List<String> warnings, Instant now) {
        return jobId == null
                ? importRunRepository.insertSuccess(projectId, modelVersionId, actorId, traceId,
                        warnings, now)
                : importRunRepository.completeSuccess(jobId, modelVersionId, warnings, now);
    }

    /** 失败诊断在业务回滚后单独持久化；审计/记录失败不得掩盖原始错误（Q07）。 */
    private void persistFailure(long projectId, long actorId, String traceId,
                                List<FieldIssue> errors, Long jobId) {
        try {
            transactionRunner.inTransaction(() -> {
                Instant now = Instant.now(clock);
                List<FieldIssue> effective = errors == null ? List.of() : errors;
                ImportRun run = jobId == null
                        ? importRunRepository.insertFailure(projectId, null, actorId,
                        traceId, effective, now)
                        : importRunRepository.completeFailure(jobId, effective, now);
                Map<String, Object> detail = new LinkedHashMap<>();
                detail.put("errorCount", effective.size());
                if (!effective.isEmpty()) {
                    detail.put("firstReason", effective.get(0).reason());
                }
                auditService.recordFailure(projectId, null, actorId,
                        AuditAction.PACKAGE_IMPORT, traceId, detail);
                return run;
            });
        } catch (RuntimeException ignored) {
            // 审计/失败记录本身失败不得覆盖原始业务错误（Q07）
        }
    }

    private Map<String, Object> auditDetail(ValidatedPackage data, boolean reused) {
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("reused", reused);
        detail.put("catalogSha256", BlobKeys.toHex(data.catalogSha256()));
        detail.put("packageManifestSha256", BlobKeys.toHex(data.manifestSha256()));
        detail.put("boreholeSnapshotSha256", BlobKeys.toHex(data.snapshotSha256()));
        detail.put("assetCount", data.catalog().layers().size());
        detail.put("holeCount", data.snapshot().holeCount());
        detail.put("segmentCount", data.snapshot().segmentCount());
        detail.put("warnings", data.warnings());
        return detail;
    }

    // ------------------------------------------------------------------
    // 对象存储 / 暂存包整理
    // ------------------------------------------------------------------

    private void storeBlobs(List<BlobPayload> blobs) {
        for (BlobPayload blob : blobs) {
            String key = BlobKeys.objectKey(blob.sha256());
            if (blob.path() != null) {
                objectStore.putIfAbsent(key, blob.path(), blob.sizeBytes(), blob.contentType());
            } else {
                objectStore.putIfAbsent(key, blob.bytes(), blob.contentType());
            }
        }
    }

    private static void addBlob(Map<String, BlobPayload> blobs, BlobPayload blob) {
        blobs.putIfAbsent(BlobKeys.toHex(blob.sha256()), blob);
    }

    /**
     * 兼容“把父目录一起打包”的常见上传：如果根目录没有 catalog.json，
     * 但所有文件都在唯一一层包装目录下，则剥掉该前缀。多包装目录/混合结构仍拒绝。
     */
    private static StagedPackage stripSingleWrapperRoot(StagedPackage staged) {
        if (staged.catalog().isPresent()) {
            return staged;
        }
        List<StagedPackageFile> wrapped = staged.files().stream()
                .filter(file -> file.path().matches("[^/]+/catalog\\.json"))
                .toList();
        if (wrapped.size() != 1) {
            throw catalogMissing();
        }
        String prefix = wrapped.get(0).path()
                .substring(0, wrapped.get(0).path().length() - StagedPackage.CATALOG_PATH.length());
        for (StagedPackageFile file : staged.files()) {
            if (!file.path().startsWith(prefix)) {
                throw catalogMissing();
            }
        }
        List<StagedPackageFile> stripped = staged.files().stream()
                .map(file -> new StagedPackageFile(file.path().substring(prefix.length()),
                        file.localPath(), file.sizeBytes(), file.sha256()))
                .toList();
        return new StagedPackage(staged.root(), stripped);
    }

    private static String normalizeLabel(String label, DeliveryCatalog catalog) {
        if (label != null && !label.isBlank()) {
            String trimmed = label.trim();
            if (trimmed.length() > 120) {
                throw DomainException.invalid("label 长度不能超过 120",
                        List.of(FieldIssue.of("label", "<= 120", trimmed.length(), "LENGTH_INVALID")));
            }
            return trimmed;
        }
        String variant = catalog.variant();
        if (variant != null && !variant.isBlank()) {
            String trimmed = variant.trim();
            return trimmed.length() <= 120 ? trimmed : trimmed.substring(0, 120);
        }
        return DEFAULT_LABEL;
    }

    // ------------------------------------------------------------------
    // 内部值对象
    // ------------------------------------------------------------------

    private record BlobPayload(byte[] sha256, long sizeBytes, Path path, byte[] bytes,
                               String contentType) {
    }

    private record ValidatedPackage(
            DeliveryCatalog catalog,
            BoreholeSnapshot snapshot,
            byte[] catalogSha256,
            byte[] manifestSha256,
            byte[] snapshotSha256,
            List<BlobPayload> blobs,
            List<String> warnings
    ) {
    }
}
