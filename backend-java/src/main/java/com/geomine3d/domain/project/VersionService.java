package com.geomine3d.domain.project;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.Validators;
import com.geomine3d.domain.port.ProjectRepository;
import com.geomine3d.domain.port.TransactionRunner;
import com.geomine3d.domain.port.VersionRepository;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;

/**
 * 模型版本用例。W1 只创建/读取草稿；密封（READY）在 W2-01 导入链路完成。
 *
 * <p>创建版本会对项目 revision 自增，因为版本集合属于项目级结构变化，
 * 这样并发发布/归档能通过修订号发现冲突。</p>
 */
@Service
public class VersionService {

    private final ProjectService projectService;
    private final ProjectRepository projectRepository;
    private final VersionRepository versionRepository;
    private final TransactionRunner transactionRunner;
    private final Clock clock;

    public VersionService(ProjectService projectService,
                          ProjectRepository projectRepository,
                          VersionRepository versionRepository,
                          TransactionRunner transactionRunner,
                          Clock clock) {
        this.projectService = projectService;
        this.projectRepository = projectRepository;
        this.versionRepository = versionRepository;
        this.transactionRunner = transactionRunner;
        this.clock = clock;
    }

    public List<ModelVersion> list(long projectId) {
        projectService.get(projectId);
        return versionRepository.findByProjectId(projectId);
    }

    public ModelVersion get(long projectId, long versionId) {
        projectService.get(projectId);
        return versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> DomainException.notFound("版本不存在或不属于该项目"));
    }

    public ModelVersion createDraft(long projectId, String label, long actorId) {
        String normalizedLabel = Validators.requireText(label, "label", 120);
        return transactionRunner.inTransaction(() -> {
            projectService.requireWritable(projectId);
            Instant now = Instant.now(clock);
            long versionNo = versionRepository.nextVersionNo(projectId);
            ModelVersion draft = new ModelVersion(
                    0L, projectId, versionNo, normalizedLabel, VersionState.DRAFT,
                    null, null, null,
                    // display_z_scale 默认 1；正式包的 20 由导入目录写回。该值只影响显示。
                    1.0d,
                    null, null, null,
                    actorId, now, null);
            ModelVersion inserted = versionRepository.insert(draft);
            if (!projectRepository.touchRevision(projectId, now)) {
                throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，无法创建版本");
            }
            return inserted;
        });
    }
}
