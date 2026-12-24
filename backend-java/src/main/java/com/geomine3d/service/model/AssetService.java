package com.geomine3d.service.model;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.common.domain.Validators;
import com.geomine3d.port.AssetRepository;
import com.geomine3d.port.FileBlobRepository;
import com.geomine3d.port.ObjectStore;
import com.geomine3d.port.PendingUpload;
import com.geomine3d.port.TransactionRunner;
import com.geomine3d.port.VersionRepository;
import com.geomine3d.service.project.ModelVersion;
import com.geomine3d.service.project.ProjectService;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * 资产用例：草稿版本的资产 CRUD 与文件读取。
 *
 * <p>核心规则：</p>
 * <ul>
 *   <li>只允许写 DRAFT 版本；READY 版本密封后不可变（VERSION_IMMUTABLE）。</li>
 *   <li>文件按原始字节 SHA-256 内容寻址；同一份字节在多条资产间共享一个 file_blobs 记录
 *       与一个 MinIO 对象（12-04 正式包的渲染轨与壳就是逐字节相同）。</li>
 *   <li>先算哈希并写对象存储，再在同一 DB 事务内登记 blob 与资产；DB 失败最多留下
 *       孤儿对象（后续由回收任务处理），不会出现“DB 有记录但对象不存在”。</li>
 *   <li>删除草稿资产时先按引用计数回收 file_blobs，再删除 MinIO 对象；共享对象不删。</li>
 * </ul>
 */
@Service
public class AssetService {

    private final ProjectService projectService;
    private final VersionRepository versionRepository;
    private final AssetRepository assetRepository;
    private final FileBlobRepository fileBlobRepository;
    private final ObjectStore objectStore;
    private final TransactionRunner transactionRunner;
    private final Clock clock;

    public AssetService(ProjectService projectService,
                        VersionRepository versionRepository,
                        AssetRepository assetRepository,
                        FileBlobRepository fileBlobRepository,
                        ObjectStore objectStore,
                        TransactionRunner transactionRunner,
                        Clock clock) {
        this.projectService = projectService;
        this.versionRepository = versionRepository;
        this.assetRepository = assetRepository;
        this.fileBlobRepository = fileBlobRepository;
        this.objectStore = objectStore;
        this.transactionRunner = transactionRunner;
        this.clock = clock;
    }

    public List<ModelAsset> list(long projectId, long versionId) {
        projectService.get(projectId);
        requireVersion(projectId, versionId);
        return assetRepository.findByVersionId(versionId);
    }

    public ModelAsset get(long projectId, long versionId, long assetId) {
        projectService.get(projectId);
        requireVersion(projectId, versionId);
        return assetRepository.findByVersionIdAndId(versionId, assetId)
                .orElseThrow(() -> DomainException.notFound("资产不存在或不属于该版本"));
    }

    public ModelAsset create(long projectId,
                             long versionId,
                             AssetMetadata metadata,
                             PendingUpload renderGlb,
                             PendingUpload shellGlb,
                             PendingUpload vtu) {
        projectService.requireWritable(projectId);
        requireDraftVersion(projectId, versionId);
        AssetMetadata normalized = normalizeForCreate(metadata);
        if (renderGlb == null) {
            throw DomainException.invalid("renderGlb 不能为空",
                    List.of(FieldIssue.of("renderGlb", "NOT_NULL")));
        }
        if (shellGlb == null) {
            throw DomainException.invalid("shellGlb 不能为空",
                    List.of(FieldIssue.of("shellGlb", "NOT_NULL")));
        }
        if (assetRepository.existsByVersionIdAndCode(versionId, normalized.code())) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT, "资产编码已存在：" + normalized.code());
        }
        if (assetRepository.existsByVersionIdAndLayerIndex(versionId, normalized.layerIndex())) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT,
                    "层序已存在：" + normalized.layerIndex());
        }

        StagedFile render = null;
        StagedFile shell = null;
        StagedFile vtuFile = null;
        try {
            render = stageGlb(renderGlb);
            shell = stageGlb(shellGlb);
            vtuFile = vtu == null ? null : stage(vtu);
            store(render);
            store(shell);
            if (vtuFile != null) {
                store(vtuFile);
            }
            StagedFile finalRender = render;
            StagedFile finalShell = shell;
            StagedFile finalVtu = vtuFile;
            return transactionRunner.inTransaction(() -> {
                Instant now = Instant.now(clock);
                registerBlob(finalRender, now);
                registerBlob(finalShell, now);
                if (finalVtu != null) {
                    registerBlob(finalVtu, now);
                }
                ModelAsset asset = new ModelAsset(
                        0L, versionId,
                        normalized.code(), normalized.layerIndex(), normalized.name(),
                        normalized.kind(), normalized.colorHex(),
                        finalRender.sha256(), finalShell.sha256(),
                        finalVtu == null ? null : finalVtu.sha256());
                return assetRepository.insert(asset);
            });
        } finally {
            deleteQuietly(render);
            deleteQuietly(shell);
            deleteQuietly(vtuFile);
        }
    }

    /**
     * 修改草稿资产。metadata 中为 null 的字段视为不变；文件参数为 null 视为不替换。
     * 目前不支持清空已登记的 VTU（合同未要求）。
     */
    public ModelAsset update(long projectId,
                             long versionId,
                             long assetId,
                             AssetMetadata metadata,
                             PendingUpload renderGlb,
                             PendingUpload shellGlb,
                             PendingUpload vtu) {
        projectService.requireWritable(projectId);
        requireDraftVersion(projectId, versionId);
        ModelAsset current = assetRepository.findByVersionIdAndId(versionId, assetId)
                .orElseThrow(() -> DomainException.notFound("资产不存在或不属于该版本"));

        String code = current.code();
        int layerIndex = current.layerIndex();
        String name = current.name();
        String kind = current.kind();
        String colorHex = current.colorHex();
        if (metadata != null) {
            if (metadata.code() != null) {
                code = Validators.requireAssetCode(metadata.code());
            }
            if (metadata.layerIndex() != null) {
                layerIndex = Validators.requireLayerIndex(metadata.layerIndex());
            }
            if (metadata.name() != null) {
                name = Validators.requireText(metadata.name(), "name", 160);
            }
            if (metadata.kind() != null) {
                kind = Validators.optionalText(metadata.kind(), "kind", 40);
            }
            if (metadata.colorHex() != null) {
                colorHex = Validators.requireColorHex(metadata.colorHex());
            }
        }
        if (!code.equals(current.code()) && assetRepository.existsByVersionIdAndCode(versionId, code)) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT, "资产编码已存在：" + code);
        }
        if (layerIndex != current.layerIndex()
                && assetRepository.existsByVersionIdAndLayerIndex(versionId, layerIndex)) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT, "层序已存在：" + layerIndex);
        }

        StagedFile render = null;
        StagedFile shell = null;
        StagedFile vtuFile = null;
        Set<String> replacedHashes = new LinkedHashSet<>();
        try {
            render = renderGlb == null ? null : stageGlb(renderGlb);
            shell = shellGlb == null ? null : stageGlb(shellGlb);
            vtuFile = vtu == null ? null : stage(vtu);
            if (render != null) {
                store(render);
                replacedHashes.add(BlobKeys.toHex(current.renderSha256()));
            }
            if (shell != null) {
                store(shell);
                replacedHashes.add(BlobKeys.toHex(current.shellSha256()));
            }
            if (vtuFile != null) {
                store(vtuFile);
                if (current.vtuSha256() != null) {
                    replacedHashes.add(BlobKeys.toHex(current.vtuSha256()));
                }
            }

            StagedFile finalRender = render;
            StagedFile finalShell = shell;
            StagedFile finalVtu = vtuFile;
            // lambda 需要 effectively final 的局部变量
            final String finalCode = code;
            final int finalLayerIndex = layerIndex;
            final String finalName = name;
            final String finalKind = kind;
            final String finalColorHex = colorHex;
            ModelAsset updated = transactionRunner.inTransaction(() -> {
                Instant now = Instant.now(clock);
                if (finalRender != null) {
                    registerBlob(finalRender, now);
                }
                if (finalShell != null) {
                    registerBlob(finalShell, now);
                }
                if (finalVtu != null) {
                    registerBlob(finalVtu, now);
                }
                ModelAsset merged = new ModelAsset(
                        current.id(), current.modelVersionId(),
                        finalCode, finalLayerIndex, finalName, finalKind, finalColorHex,
                        finalRender == null ? current.renderSha256() : finalRender.sha256(),
                        finalShell == null ? current.shellSha256() : finalShell.sha256(),
                        finalVtu == null ? current.vtuSha256() : finalVtu.sha256());
                assetRepository.update(merged);
                return merged;
            });
            // 事务提交后再回收被替换且已无引用的内容；共享对象因引用计数 > 0 而保留
            cleanupOrphans(replacedHashes);
            return updated;
        } finally {
            deleteQuietly(render);
            deleteQuietly(shell);
            deleteQuietly(vtuFile);
        }
    }

    /** 删除草稿资产，并按引用回收内容寻址文件。 */
    public void delete(long projectId, long versionId, long assetId) {
        projectService.requireWritable(projectId);
        requireDraftVersion(projectId, versionId);
        ModelAsset current = assetRepository.findByVersionIdAndId(versionId, assetId)
                .orElseThrow(() -> DomainException.notFound("资产不存在或不属于该版本"));

        Set<String> hashes = new LinkedHashSet<>();
        hashes.add(BlobKeys.toHex(current.renderSha256()));
        hashes.add(BlobKeys.toHex(current.shellSha256()));
        if (current.vtuSha256() != null) {
            hashes.add(BlobKeys.toHex(current.vtuSha256()));
        }

        List<String> objectKeys = transactionRunner.inTransaction(() -> {
            assetRepository.delete(current.id());
            return reclaimUnreferenced(hashes);
        });
        objectKeys.forEach(this::deleteObjectQuietly);
    }

    /** 读取某条资产轨道；未登记的轨道返回 NOT_FOUND。 */
    public AssetFile readFile(long projectId, long versionId, long assetId, String variantRaw) {
        projectService.get(projectId);
        requireVersion(projectId, versionId);
        ModelAsset asset = assetRepository.findByVersionIdAndId(versionId, assetId)
                .orElseThrow(() -> DomainException.notFound("资产不存在或不属于该版本"));
        AssetVariant variant = AssetVariant.parse(variantRaw);
        if (variant == null) {
            throw DomainException.invalid("variant 必须是 render、shell 或 vtu",
                    List.of(FieldIssue.of("variant", "render|shell|vtu", variantRaw, "ENUM_INVALID")));
        }
        byte[] sha256 = switch (variant) {
            case RENDER -> asset.renderSha256();
            case SHELL -> asset.shellSha256();
            case VTU -> asset.vtuSha256();
        };
        if (sha256 == null) {
            throw DomainException.notFound("该资产未登记 " + variant.name().toLowerCase() + " 文件");
        }
        return readBlob(sha256, variant.contentType());
    }

    /** 仅在调用方已核对项目、版本和资产归属后使用。 */
    AssetFile readBlob(byte[] sha256, String contentType) {
        FileBlob blob = fileBlobRepository.find(sha256)
                .orElseThrow(() -> DomainException.notFound("文件元数据不存在"));
        String key = BlobKeys.objectKey(sha256);
        return new AssetFile(BlobKeys.toHex(sha256), blob.sizeBytes(), contentType,
                () -> objectStore.get(key));
    }

    // ------------------------------------------------------------------
    // 内部辅助
    // ------------------------------------------------------------------

    private ModelVersion requireVersion(long projectId, long versionId) {
        return versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> DomainException.notFound("版本不存在或不属于该项目"));
    }

    private ModelVersion requireDraftVersion(long projectId, long versionId) {
        ModelVersion version = requireVersion(projectId, versionId);
        if (!version.draft()) {
            throw new DomainException(ErrorCode.VERSION_IMMUTABLE, "版本已密封，资产不可修改");
        }
        return version;
    }

    private AssetMetadata normalizeForCreate(AssetMetadata metadata) {
        if (metadata == null) {
            throw DomainException.invalid("metadata 不能为空",
                    List.of(FieldIssue.of("metadata", "NOT_NULL")));
        }
        if (metadata.layerIndex() == null) {
            throw DomainException.invalid("layerIndex 不能为空",
                    List.of(FieldIssue.of("layerIndex", "NOT_NULL")));
        }
        return new AssetMetadata(
                Validators.requireAssetCode(metadata.code()),
                Validators.requireLayerIndex(metadata.layerIndex()),
                Validators.requireText(metadata.name(), "name", 160),
                Validators.optionalText(metadata.kind(), "kind", 40),
                Validators.requireColorHex(metadata.colorHex()));
    }

    private StagedFile stageGlb(PendingUpload upload) {
        StagedFile staged = stage(upload);
        try {
            com.geomine3d.geometry.glb.GlbReader.validate(staged.path(),
                    new com.geomine3d.geometry.glb.GlbSource("draft", "asset.glb"));
            return staged;
        } catch (RuntimeException failure) {
            staged.close();
            throw failure;
        }
    }

    /** 把上传流落到临时文件并计算 SHA-256（流式，不整包进内存）。 */
    StagedFile stage(PendingUpload upload) {
        if (upload.size() <= 0) {
            throw DomainException.invalid("文件为空：" + upload.originalFilename(),
                    List.of(FieldIssue.of("file", upload.originalFilename(), 0, "EMPTY_FILE")));
        }
        Path temp = null;
        try {
            temp = Files.createTempFile("geomine3d-upload-", ".bin");
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total;
            try (InputStream in = upload.open();
                 DigestInputStream digestIn = new DigestInputStream(in, digest);
                 OutputStream out = Files.newOutputStream(temp)) {
                total = 0;
                byte[] buffer = new byte[65536];
                int n;
                while ((n = digestIn.read(buffer)) >= 0) {
                    total += n;
                    if (total > upload.size() || total > (1L << 30)) {
                        throw new DomainException(ErrorCode.PACKAGE_TOO_LARGE, "资产文件超限");
                    }
                    out.write(buffer, 0, n);
                }
            }
            if (total <= 0) {
                deleteQuietly(new StagedFile(temp, null, 0));
                throw DomainException.invalid("文件为空：" + upload.originalFilename(),
                        List.of(FieldIssue.of("file", upload.originalFilename(), 0, "EMPTY_FILE")));
            }
            return new StagedFile(temp, digest.digest(), total);
        } catch (RuntimeException e) {
            deleteQuietly(temp == null ? null : new StagedFile(temp, null, 0));
            throw e;
        } catch (IOException e) {
            deleteQuietly(temp == null ? null : new StagedFile(temp, null, 0));
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "读取上传文件失败");
        } catch (NoSuchAlgorithmException e) {
            deleteQuietly(temp == null ? null : new StagedFile(temp, null, 0));
            throw new IllegalStateException("JVM 缺少 SHA-256", e);
        }
    }

    void store(StagedFile file) {
        objectStore.putIfAbsent(BlobKeys.objectKey(file.sha256()), file.path(), file.sizeBytes(),
                "application/octet-stream");
    }

    void registerBlob(StagedFile file, Instant now) {
        fileBlobRepository.insertIfAbsent(file.sha256(), file.sizeBytes(), now);
    }

    /**
     * 在事务内回收不再被任何资产/版本引用的 file_blobs 记录，返回需要删除的对象键。
     * 对象本身在事务提交后删除，避免 DB 回滚后对象已丢失。
     */
    private List<String> reclaimUnreferenced(Set<String> hashes) {
        List<String> objectKeys = new ArrayList<>();
        for (String hex : hashes) {
            byte[] sha256 = BlobKeys.fromHex(hex);
            if (fileBlobRepository.countReferences(sha256) == 0) {
                fileBlobRepository.delete(sha256);
                objectKeys.add(BlobKeys.objectKey(hex));
            }
        }
        return objectKeys;
    }

    private void cleanupOrphans(Set<String> hashes) {
        if (hashes.isEmpty()) {
            return;
        }
        List<String> objectKeys = transactionRunner.inTransaction(() -> reclaimUnreferenced(hashes));
        objectKeys.forEach(this::deleteObjectQuietly);
    }

    private void deleteObjectQuietly(String key) {
        try {
            objectStore.delete(key);
        } catch (RuntimeException ignored) {
            // 对象删除失败不影响业务；留给后续孤儿回收
        }
    }

    private static void deleteQuietly(StagedFile file) {
        if (file == null || file.path() == null) {
            return;
        }
        try {
            Files.deleteIfExists(file.path());
        } catch (IOException ignored) {
            // 临时文件清理失败不影响业务
        }
    }

    record StagedFile(Path path, byte[] sha256, long sizeBytes) implements AutoCloseable {
        @Override
        public void close() {
            deleteQuietly(this);
        }
    }
}
