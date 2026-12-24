package com.geomine3d.controller.version;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.controller.version.dto.VersionCreateRequest;
import com.geomine3d.controller.version.dto.VersionView;
import com.geomine3d.service.project.ModelVersion;
import com.geomine3d.service.project.Project;
import com.geomine3d.service.project.ProjectService;
import com.geomine3d.service.project.VersionDeletionService;
import com.geomine3d.service.project.VersionService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 项目下的模型版本。W1 只支持创建/读取草稿。 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions")
public class VersionController {

    private final VersionService versionService;
    private final ProjectService projectService;
    private final VersionDeletionService versionDeletionService;

    public VersionController(VersionService versionService, ProjectService projectService,
                             VersionDeletionService versionDeletionService) {
        this.versionService = versionService;
        this.projectService = projectService;
        this.versionDeletionService = versionDeletionService;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<VersionView>> list(@PathVariable long projectId) {
        Project project = projectService.get(projectId);
        List<VersionView> views = versionService.list(projectId).stream()
                .map(version -> VersionView.from(version, project.crsKey()))
                .toList();
        return ApiResponse.of(views);
    }

    @GetMapping("/{versionId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<VersionView> get(@PathVariable long projectId, @PathVariable long versionId) {
        Project project = projectService.get(projectId);
        ModelVersion version = versionService.get(projectId, versionId);
        return ApiResponse.of(VersionView.from(version, project.crsKey()));
    }

    @PostMapping
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<VersionView>> createDraft(
            @PathVariable long projectId,
            @Valid @RequestBody VersionCreateRequest request) {
        Project project = projectService.get(projectId);
        ModelVersion version = versionService.createDraft(projectId, request.label(),
                SecurityContextUsers.currentUserId());
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.of(VersionView.from(version, project.crsKey())));
    }

    /**
     * 删除非活动历史版本：清理全部版本级依赖并回收无引用 blob。
     * 活动版本、资源源版本、最后一个版本与进行中的建模任务冲突均返回 409。
     */
    @DeleteMapping("/{versionId}")
    @PreAuthorize("@authz.has('VERSION_DELETE')")
    public ResponseEntity<Void> delete(@PathVariable long projectId, @PathVariable long versionId) {
        versionDeletionService.delete(projectId, versionId,
                SecurityContextUsers.currentUserId());
        return ResponseEntity.noContent().build();
    }
}
