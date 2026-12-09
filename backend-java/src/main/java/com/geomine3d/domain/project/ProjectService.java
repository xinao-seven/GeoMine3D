package com.geomine3d.domain.project;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.PageResult;
import com.geomine3d.domain.common.Validators;
import com.geomine3d.domain.port.ProjectRepository;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.List;

/**
 * 项目用例：CRUD 与归档。
 *
 * <p>项目归档是软删除：保留历史版本与发布记录，但停止新增版本和发布。
 * 所有修改都要求调用方传入 {@code expectedRevision}，防止并发覆盖。</p>
 */
@Service
public class ProjectService {

    private static final int MAX_PAGE_SIZE = 100;

    private final ProjectRepository projectRepository;
    private final Clock clock;

    public ProjectService(ProjectRepository projectRepository, Clock clock) {
        this.projectRepository = projectRepository;
        this.clock = clock;
    }

    public Project create(String name, String description, String crsKey) {
        String normalizedName = Validators.requireText(name, "name", 160);
        String normalizedCrs = Validators.requireText(crsKey, "crsKey", 100);
        String normalizedDescription = Validators.optionalText(description, "description", 20000);
        Instant now = Instant.now(clock);
        Project project = new Project(0, normalizedName, normalizedDescription, normalizedCrs,
                null, 0, null, now, now);
        return projectRepository.insert(project);
    }

    public PageResult<Project> list(int page, int pageSize, boolean includeArchived) {
        if (page < 1) {
            throw DomainException.invalid("page 必须 >= 1");
        }
        if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
            throw DomainException.invalid("pageSize 必须在 1.." + MAX_PAGE_SIZE + " 之间");
        }
        long total = projectRepository.count(includeArchived);
        long offset = (long) (page - 1) * pageSize;
        List<Project> items = offset >= total
                ? List.of()
                : projectRepository.findPage((int) offset, pageSize, includeArchived);
        return new PageResult<>(items, page, pageSize, total);
    }

    public Project get(long id) {
        return projectRepository.findById(id)
                .orElseThrow(() -> DomainException.notFound("项目不存在"));
    }

    public Project patch(long id, String name, String description, long expectedRevision) {
        Project current = get(id);
        requireWritable(current);
        if (current.revision() != expectedRevision) {
            throw new DomainException(ErrorCode.REVISION_CONFLICT,
                    "项目修订号不匹配：期望 " + expectedRevision + "，当前 " + current.revision());
        }
        String newName = name == null ? current.name() : Validators.requireText(name, "name", 160);
        String newDescription = description == null
                ? current.description()
                : Validators.optionalText(description, "description", 20000);
        boolean updated = projectRepository.updateMetadata(id, newName, newDescription,
                expectedRevision, Instant.now(clock));
        if (!updated) {
            throw new DomainException(ErrorCode.REVISION_CONFLICT, "项目修订号不匹配或项目已归档");
        }
        return get(id);
    }

    /**
     * 归档项目（合同用 If-Match 传项目修订号）。
     *
     * @param expectedRevision 来自 If-Match；为空表示客户端未提供
     */
    public void archive(long id, Long expectedRevision) {
        if (expectedRevision == null) {
            throw DomainException.invalid("归档项目必须在 If-Match 头中提供项目修订号");
        }
        Project current = get(id);
        if (current.archived()) {
            if (current.revision() == expectedRevision) {
                return; // 幂等
            }
            throw new DomainException(ErrorCode.REVISION_CONFLICT,
                    "项目已归档且修订号不匹配");
        }
        if (current.revision() != expectedRevision) {
            throw new DomainException(ErrorCode.REVISION_CONFLICT,
                    "项目修订号不匹配：期望 " + expectedRevision + "，当前 " + current.revision());
        }
        if (!projectRepository.archive(id, expectedRevision, Instant.now(clock))) {
            throw new DomainException(ErrorCode.REVISION_CONFLICT, "项目修订号不匹配");
        }
    }

    /** 供版本/资产用例复用：项目存在且未归档才允许写入。 */
    public Project requireWritable(long projectId) {
        Project project = get(projectId);
        requireWritable(project);
        return project;
    }

    private static void requireWritable(Project project) {
        if (project.archived()) {
            throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，停止新增与发布");
        }
    }
}
