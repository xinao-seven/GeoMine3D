package com.geomine3d.service.project;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.port.AssetRepository;
import com.geomine3d.port.AuxiliaryModelRepository;
import com.geomine3d.port.FileBlobRepository;
import com.geomine3d.port.ObjectStore;
import com.geomine3d.port.ProjectRepository;
import com.geomine3d.port.SettlementFieldRepository;
import com.geomine3d.port.TraceContext;
import com.geomine3d.port.TransactionRunner;
import com.geomine3d.port.VersionDeletionRepository;
import com.geomine3d.port.VersionRepository;
import com.geomine3d.service.audit.AuditAction;
import com.geomine3d.service.audit.AuditService;
import com.geomine3d.service.model.AuxiliaryModel;
import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.service.model.ModelAsset;
import com.geomine3d.service.model.SettlementField;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 删除历史版本（非活动版本）。
 *
 * <p>规则：</p>
 * <ul>
 *   <li>项目/版本必须存在且版本属于 URL 项目，跨项目按 404 处理；</li>
 *   <li>当前活动版本、被其他版本作为钻孔资源源版本引用的版本、最后一个版本均拒绝（409）；</li>
 *   <li>同一事务内按外键顺序清理全部版本级依赖；历史审计保留但把 {@code model_version_id} 置空；</li>
 *   <li>内容寻址 blob 仅在删除后无任何引用时才回收，MinIO 对象在事务提交后删除；</li>
 *   <li>项目 revision 自增，保持项目级乐观锁语义。</li>
 * </ul>
 */
@Service
public class VersionDeletionService {

    private static final Logger log = LoggerFactory.getLogger(VersionDeletionService.class);

    private final VersionRepository versionRepository;
    private final AssetRepository assetRepository;
    private final AuxiliaryModelRepository auxiliaryModelRepository;
    private final SettlementFieldRepository settlementFieldRepository;
    private final FileBlobRepository fileBlobRepository;
    private final ProjectRepository projectRepository;
    private final VersionDeletionRepository deletionRepository;
    private final ObjectStore objectStore;
    private final AuditService auditService;
    private final TransactionRunner transactionRunner;
    private final TraceContext traceContext;
    private final Clock clock;

    public VersionDeletionService(VersionRepository versionRepository,
                                  AssetRepository assetRepository,
                                  AuxiliaryModelRepository auxiliaryModelRepository,
                                  SettlementFieldRepository settlementFieldRepository,
                                  FileBlobRepository fileBlobRepository,
                                  ProjectRepository projectRepository,
                                  VersionDeletionRepository deletionRepository,
                                  ObjectStore objectStore,
                                  AuditService auditService,
                                  TransactionRunner transactionRunner,
                                  TraceContext traceContext,
                                  Clock clock) {
        this.versionRepository = versionRepository;
        this.assetRepository = assetRepository;
        this.auxiliaryModelRepository = auxiliaryModelRepository;
        this.settlementFieldRepository = settlementFieldRepository;
        this.fileBlobRepository = fileBlobRepository;
        this.projectRepository = projectRepository;
        this.deletionRepository = deletionRepository;
        this.objectStore = objectStore;
        this.auditService = auditService;
        this.transactionRunner = transactionRunner;
        this.traceContext = traceContext;
        this.clock = clock;
    }

    /**
     * 删除指定历史版本；成功后返回 204（控制器负责），对象存储回收失败只记日志。
     */
    public void delete(long projectId, long versionId, long actorId) {
        String traceId = traceContext.currentTraceId();
        List<String> objectKeys = transactionRunner.inTransaction(
                () -> deleteInTransaction(projectId, versionId, actorId, traceId));
        for (String key : objectKeys) {
            try {
                objectStore.delete(key);
            } catch (RuntimeException e) {
                // 数据库删除已提交，对象删除失败只留下孤儿对象，不回滚/不报错
                log.warn("版本删除后回收对象失败（key={}）：{}", key, e.getClass().getSimpleName());
            }
        }
    }

    private List<String> deleteInTransaction(long projectId, long versionId, long actorId,
                                             String traceId) {
        // 先锁项目行：与发布/其他删除串行化，避免“删除与发布同时进行”的竞态
        VersionDeletionRepository.LockedProject project = deletionRepository.lockProject(projectId);
        if (project == null) {
            throw DomainException.notFound("项目不存在");
        }
        if (project.archived()) {
            throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，无法删除版本");
        }
        ModelVersion version = versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> DomainException.notFound("版本不存在或不属于该项目"));

        if (project.activeVersionId() != null && project.activeVersionId() == versionId) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "活动版本不能删除，请先设为其他版本/切换活动版本");
        }
        if (deletionRepository.countResourceSourceReferences(projectId, versionId) > 0) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该版本被其他版本引用为钻孔资源源版本，不能删除");
        }
        if (deletionRepository.countVersions(projectId) <= 1) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "项目至少需要保留一个版本，最后一个版本不能删除");
        }
        if (deletionRepository.countExternalBoreholeLogReferences(versionId) > 0) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该版本的钻孔被其他版本的实测层段引用，无法安全删除");
        }
        if (deletionRepository.countActiveModelingTasks(projectId, versionId) > 0) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该版本关联的建模任务仍在进行中，请等待任务结束后再删除");
        }
        if (deletionRepository.countExternalModelingTaskReferences(projectId, versionId) > 0) {
            throw new DomainException(ErrorCode.CONFLICT,
                    "该版本的建模任务被其他建模任务引用，无法安全删除");
        }

        Set<String> hashes = collectBlobHashes(projectId, versionId, version);

        int sectionJobs = deletionRepository.deleteSectionJobs(versionId);
        int sectionResults = deletionRepository.deleteSectionResults(versionId);
        // 建模任务自引用（retry_of / input_ref_task_id）先置空，再删除任务，最后删 import_runs
        deletionRepository.clearModelingTaskSelfReferences(projectId, versionId);
        int modelingTasks = deletionRepository.deleteModelingTasks(projectId, versionId);
        int importRuns = deletionRepository.deleteImportRuns(projectId, versionId);

        int publicationsTo = deletionRepository.deletePublicationsToVersion(projectId, versionId);
        int publicationsFrom = deletionRepository.detachPublicationsFromVersion(projectId, versionId);
        int bookmarks = deletionRepository.deleteSectionBookmarks(projectId, versionId);
        int visualPreferences = deletionRepository.deleteVisualPreferences(projectId, versionId);
        int auxiliaryModels = deletionRepository.deleteAuxiliaryModels(projectId, versionId);
        int settlementFields = deletionRepository.deleteSettlementFields(projectId, versionId);
        int logSegments = deletionRepository.deleteBoreholeLogSegments(versionId);
        int resourceSources = deletionRepository.deleteBoreholeResourceSources(projectId, versionId);
        int boreholeSegments = deletionRepository.deleteBoreholeSegments(versionId);
        int boreholes = deletionRepository.deleteBoreholes(versionId);
        int auditDetached = deletionRepository.detachAuditEvents(projectId, versionId);
        int modelAssets = deletionRepository.deleteModelAssets(versionId);
        int modelVersions = deletionRepository.deleteVersion(projectId, versionId);

        List<String> objectKeys = new ArrayList<>();
        for (String hex : hashes) {
            byte[] sha256 = BlobKeys.fromHex(hex);
            if (fileBlobRepository.countReferences(sha256) == 0) {
                fileBlobRepository.delete(sha256);
                objectKeys.add(BlobKeys.objectKey(hex));
            }
        }

        Instant now = Instant.now(clock);
        if (!projectRepository.touchRevision(projectId, now)) {
            throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，无法删除版本");
        }

        Map<String, Object> deleted = new LinkedHashMap<>();
        deleted.put("modelAssets", modelAssets);
        deleted.put("boreholes", boreholes);
        deleted.put("boreholeSegments", boreholeSegments);
        deleted.put("boreholeLogSegments", logSegments);
        deleted.put("boreholeResourceSources", resourceSources);
        deleted.put("sectionJobs", sectionJobs);
        deleted.put("sectionResults", sectionResults);
        deleted.put("importRuns", importRuns);
        deleted.put("modelingTasks", modelingTasks);
        deleted.put("publicationsRemoved", publicationsTo);
        deleted.put("publicationsDetached", publicationsFrom);
        deleted.put("sectionBookmarks", bookmarks);
        deleted.put("visualPreferences", visualPreferences);
        deleted.put("auxiliaryModels", auxiliaryModels);
        deleted.put("settlementFields", settlementFields);
        deleted.put("auditEventsDetached", auditDetached);
        deleted.put("modelVersions", modelVersions);

        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("versionId", Long.toString(versionId));
        detail.put("versionNo", version.versionNo());
        detail.put("label", version.label());
        detail.put("state", version.state().name());
        detail.put("deleted", deleted);
        detail.put("reclaimedBlobCount", objectKeys.size());

        // 历史审计已在上方把 model_version_id 置空；新审计同样不指向被删版本
        auditService.recordSuccess(projectId, null, actorId, AuditAction.VERSION_DELETE,
                traceId, detail);
        return objectKeys;
    }

    /**
     * 收集被删版本及附属行引用的全部内容哈希（去重）。
     * 必须在任何删除语句之前读取。
     */
    private Set<String> collectBlobHashes(long projectId, long versionId, ModelVersion version) {
        Set<String> hashes = new LinkedHashSet<>();
        addHash(hashes, version.catalogSha256());
        addHash(hashes, version.packageManifestSha256());
        addHash(hashes, version.boreholeSnapshotSha256());
        for (ModelAsset asset : assetRepository.findByVersionId(versionId)) {
            addHash(hashes, asset.renderSha256());
            addHash(hashes, asset.shellSha256());
            addHash(hashes, asset.vtuSha256());
        }
        for (AuxiliaryModel model : auxiliaryModelRepository.list(projectId, versionId)) {
            addHash(hashes, model.fileSha256());
            addHash(hashes, model.alignmentSha256());
        }
        for (SettlementField field : settlementFieldRepository.list(projectId, versionId)) {
            addHash(hashes, field.dataSha256());
            addHash(hashes, field.manifestSha256());
            addHash(hashes, field.npzSha256());
        }
        return hashes;
    }

    private static void addHash(Set<String> hashes, byte[] sha256) {
        if (sha256 != null) {
            hashes.add(BlobKeys.toHex(sha256));
        }
    }
}
