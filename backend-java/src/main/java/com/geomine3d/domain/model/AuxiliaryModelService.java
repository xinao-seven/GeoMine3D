package com.geomine3d.domain.model;

import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.model.AssetService.StagedFile;
import com.geomine3d.domain.model.QaEngineeringSource.Fingerprint;
import com.geomine3d.domain.modeling.ModelingCrsMapping;
import com.geomine3d.domain.port.AuxiliaryModelRepository;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.domain.port.TransactionRunner;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;

@Service
public class AuxiliaryModelService {
    private final ProjectService projects;
    private final VersionService versions;
    private final AssetService assets;
    private final AuxiliaryModelRepository models;
    private final TransactionRunner transactions;
    private final AuditService audit;
    private final QaEngineeringSource qa;
    private final Clock clock;

    public AuxiliaryModelService(ProjectService projects, VersionService versions, AssetService assets,
                                 AuxiliaryModelRepository models, TransactionRunner transactions,
                                 AuditService audit, QaEngineeringSource qa, Clock clock) {
        this.projects = projects;
        this.versions = versions;
        this.assets = assets;
        this.models = models;
        this.transactions = transactions;
        this.audit = audit;
        this.qa = qa;
        this.clock = clock;
    }

    public List<AuxiliaryModel> list(long projectId, long versionId) {
        versions.get(projectId, versionId);
        return models.list(projectId, versionId);
    }

    public AssetFile file(long projectId, long versionId, long assetId) {
        AuxiliaryModel model = list(projectId, versionId).stream().filter(m -> m.id() == assetId)
                .findFirst().orElseThrow(() -> DomainException.notFound("附属资产不存在或不属于该版本"));
        AssetFile file = assets.readBlob(model.fileSha256(), "model/gltf-binary");
        return new AssetFile(file.sha256Hex(), file.sizeBytes(), file.contentType(), () -> {
            try {
                return file.open();
            } catch (DomainException e) {
                throw new DomainException(e.errorCode(), "读取附属文件失败");
            }
        });
    }

    public List<AuxiliaryModel> register(long projectId, long versionId, long actor, String trace,
                                         PendingUpload road, PendingUpload face, PendingUpload alignment) {
        ModelVersion target = versions.get(projectId, versionId);
        try {
            ModelingCrsMapping.requireContractCrs(projects.requireWritable(projectId).crsKey());
            QaEngineeringSource.requireTarget(target);
            try (var roadway = verify(qa.roadway, road);
                 var workingFace = verify(qa.workingFace, face);
                 var registration = verify(qa.alignment, alignment)) {
                // 与地层上传相同，先按哈希 putIfAbsent，不在持有项目锁时等待对象存储。
                try {
                    for (var part : List.of(roadway, workingFace, registration)) assets.store(part);
                } catch (DomainException e) {
                    throw new DomainException(e.errorCode(), "保存附属文件失败");
                }
                return transactions.inTransaction(() ->
                        registerBatch(target, actor, trace, roadway, workingFace, registration));
            }
        } catch (RuntimeException failure) {
            ErrorCode code = failure instanceof DomainException e ? e.errorCode() : ErrorCode.INTERNAL_ERROR;
            try {
                transactions.inTransaction(() -> audit.recordFailure(projectId, versionId, actor,
                        AuditAction.AUXILIARY_REGISTER, trace,
                        Map.of("errorCode", code.name(), "source", QaEngineeringSource.SOURCE)));
            } catch (RuntimeException auditFailure) {
                failure.addSuppressed(auditFailure);
            }
            throw failure;
        }
    }

    private List<AuxiliaryModel> registerBatch(ModelVersion version, long actor, String trace,
                                               StagedFile road, StagedFile face, StagedFile alignment) {
        long projectId = version.projectId();
        models.lockProject(projectId);
        String crs = projects.requireWritable(projectId).crsKey();
        List<AuxiliaryModel> before = models.list(projectId, version.id());
        if (before.isEmpty()) {
            Instant now = clock.instant();
            for (var part : List.of(road, face, alignment)) assets.registerBlob(part, now);
            models.insert(model(version, crs, qa.roadway.part(), road, alignment, actor, now));
            models.insert(model(version, crs, qa.workingFace.part(), face, alignment, actor, now));
        } else if (before.size() != 2 || !matches(before, qa.roadway, road, alignment)
                || !matches(before, qa.workingFace, face, alignment)) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT, "已有附属登记与本次补录不一致");
        }
        List<AuxiliaryModel> after = models.list(projectId, version.id());
        audit.recordSuccess(projectId, version.id(), actor, AuditAction.AUXILIARY_REGISTER, trace,
                Map.of("before", summary(before), "after", summary(after),
                        "reused", !before.isEmpty(), "source", QaEngineeringSource.SOURCE));
        return after;
    }

    private StagedFile verify(Fingerprint expected, PendingUpload upload) {
        if (upload.size() != expected.size()) {
            throw new DomainException(ErrorCode.PACKAGE_INVALID, expected.part() + " 与 QA 文件大小不符");
        }
        StagedFile file = assets.stage(upload);
        try {
            expected.verify(file.sizeBytes(), file.sha256());
            return file;
        } catch (RuntimeException ex) {
            file.close();
            throw ex;
        }
    }

    private static AuxiliaryModel model(ModelVersion v, String crs, String kind, StagedFile glb,
                                         StagedFile alignment, long actor, Instant now) {
        return new AuxiliaryModel(0, v.projectId(), v.id(), kind, QaEngineeringSource.SOURCE, crs,
                v.originXm(), v.originYm(), v.originZm(), "Z", 1, QaEngineeringSource.SHIFT_Z_M, true,
                glb.sha256(), alignment.sha256(), actor, now);
    }

    private static boolean matches(List<AuxiliaryModel> rows, Fingerprint expected, StagedFile glb,
                                   StagedFile alignment) {
        return rows.stream().anyMatch(m -> m.kind().equals(expected.part())
                && BlobKeys.same(m.fileSha256(), glb.sha256())
                && BlobKeys.same(m.alignmentSha256(), alignment.sha256()));
    }

    private static List<Map<String, Object>> summary(List<AuxiliaryModel> rows) {
        return rows.stream().map(m -> Map.<String, Object>of("id", Long.toString(m.id()), "kind", m.kind(),
                "fileSha256", BlobKeys.toHex(m.fileSha256()), "alignmentSha256", BlobKeys.toHex(m.alignmentSha256()),
                "shiftM", m.shiftZM(), "shiftApplied", m.shiftApplied())).toList();
    }
}
