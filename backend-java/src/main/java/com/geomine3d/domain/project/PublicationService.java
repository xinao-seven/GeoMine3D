package com.geomine3d.domain.project;

import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.ProjectRepository;
import com.geomine3d.domain.port.PublicationRepository;
import com.geomine3d.domain.port.TraceContext;
import com.geomine3d.domain.port.TransactionRunner;
import com.geomine3d.domain.port.VersionRepository;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 版本发布与回滚（W2-02）。
 *
 * <p>规则：</p>
 * <ul>
 *   <li>目标版本必须属于项目且为 READY；</li>
 *   <li>回滚目标还必须出现在既往发布履历中（{@code to_version_id}）；</li>
 *   <li>{@code expectedRevision} 是项目级乐观锁，指针移动与履历写入在同一事务；</li>
 *   <li>版本数据本身不可变，这里只移动项目指针，不修改任何版本/资产行。</li>
 * </ul>
 */
@Service
public class PublicationService {

    private final ProjectService projectService;
    private final ProjectRepository projectRepository;
    private final VersionRepository versionRepository;
    private final PublicationRepository publicationRepository;
    private final AuditService auditService;
    private final TransactionRunner transactionRunner;
    private final TraceContext traceContext;
    private final Clock clock;

    public PublicationService(ProjectService projectService,
                              ProjectRepository projectRepository,
                              VersionRepository versionRepository,
                              PublicationRepository publicationRepository,
                              AuditService auditService,
                              TransactionRunner transactionRunner,
                              TraceContext traceContext,
                              Clock clock) {
        this.projectService = projectService;
        this.projectRepository = projectRepository;
        this.versionRepository = versionRepository;
        this.publicationRepository = publicationRepository;
        this.auditService = auditService;
        this.transactionRunner = transactionRunner;
        this.traceContext = traceContext;
        this.clock = clock;
    }

    public VersionPublication publish(long projectId, long versionId, long expectedRevision,
                                      long actorId) {
        return move(projectId, versionId, expectedRevision, actorId, PublicationAction.PUBLISH);
    }

    public VersionPublication rollback(long projectId, long versionId, long expectedRevision,
                                       long actorId) {
        return move(projectId, versionId, expectedRevision, actorId, PublicationAction.ROLLBACK);
    }

    public List<VersionPublication> list(long projectId) {
        projectService.get(projectId);
        return publicationRepository.findByProjectId(projectId);
    }

    private VersionPublication move(long projectId, long versionId, long expectedRevision,
                                    long actorId, PublicationAction action) {
        Project project = projectService.requireWritable(projectId);
        if (project.revision() != expectedRevision) {
            throw new DomainException(ErrorCode.REVISION_CONFLICT,
                    "项目修订号不匹配：期望 " + expectedRevision + "，当前 " + project.revision());
        }
        ModelVersion version = versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> DomainException.notFound("版本不存在或不属于该项目"));
        if (version.state() != VersionState.READY) {
            throw new DomainException(ErrorCode.VERSION_NOT_READY,
                    "只有 READY 版本可以发布或回滚");
        }
        if (project.activeVersionId() != null && project.activeVersionId() == versionId) {
            throw new DomainException(ErrorCode.CONFLICT, "该版本已经是当前生效版本");
        }
        if (action == PublicationAction.ROLLBACK
                && !publicationRepository.wasPublished(projectId, versionId)) {
            throw new DomainException(ErrorCode.ROLLBACK_TARGET_INVALID,
                    "回滚目标必须是该项目既往发布过的版本");
        }

        Long fromVersionId = project.activeVersionId();
        String traceId = traceContext.currentTraceId();
        Instant now = Instant.now(clock);
        long newRevision = expectedRevision + 1;

        return transactionRunner.inTransaction(() -> {
            // 条件更新是真正的并发闸门：revision 不匹配（或项目刚被归档）时返回 0 行
            if (!projectRepository.updateActiveVersion(projectId, versionId,
                    expectedRevision, now)) {
                throw new DomainException(ErrorCode.REVISION_CONFLICT,
                        "项目修订号不匹配或项目已归档，发布/回滚未生效");
            }
            VersionPublication publication = publicationRepository.insert(
                    new VersionPublication(0L, projectId, fromVersionId, versionId,
                            action, actorId, traceId, now));

            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("action", action.name());
            detail.put("fromVersionId", fromVersionId);
            detail.put("toVersionId", versionId);
            detail.put("projectRevision", newRevision);
            auditService.recordSuccess(projectId, versionId, actorId,
                    action == PublicationAction.PUBLISH
                            ? AuditAction.VERSION_PUBLISH : AuditAction.VERSION_ROLLBACK,
                    traceId, detail);
            return publication;
        });
    }
}
