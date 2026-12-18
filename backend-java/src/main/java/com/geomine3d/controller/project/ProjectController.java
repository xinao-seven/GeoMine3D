package com.geomine3d.controller.project;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.IfMatchHeader;
import com.geomine3d.common.web.PageMeta;
import com.geomine3d.controller.project.dto.ProjectPatchRequest;
import com.geomine3d.controller.project.dto.ProjectView;
import com.geomine3d.controller.project.dto.ProjectWriteRequest;
import com.geomine3d.common.domain.PageResult;
import com.geomine3d.service.project.Project;
import com.geomine3d.service.project.ProjectService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

import java.net.URI;
import java.util.List;

/** 项目 CRUD 与归档。 */
@RestController
@RequestMapping("/api/v1/projects")
public class ProjectController {

    private final ProjectService projectService;

    public ProjectController(ProjectService projectService) {
        this.projectService = projectService;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<ProjectView>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "20") int pageSize,
            @RequestParam(defaultValue = "false") boolean includeArchived) {
        PageResult<Project> result = projectService.list(page, pageSize, includeArchived);
        return ApiResponse.ofPage(
                result.items().stream().map(ProjectView::from).toList(),
                new PageMeta(result.page(), result.pageSize(), result.total()));
    }

    @PostMapping
    @PreAuthorize("@authz.has('PROJECT_WRITE')")
    public ResponseEntity<ApiResponse<ProjectView>> create(
            @Valid @RequestBody ProjectWriteRequest request) {
        Project project = projectService.create(request.name(), request.description(), request.crsKey());
        URI location = ServletUriComponentsBuilder.fromCurrentRequest()
                .path("/{id}").buildAndExpand(project.id()).toUri();
        return ResponseEntity.created(location).body(ApiResponse.of(ProjectView.from(project)));
    }

    @GetMapping("/{projectId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<ProjectView> get(@PathVariable long projectId) {
        return ApiResponse.of(ProjectView.from(projectService.get(projectId)));
    }

    @PatchMapping("/{projectId}")
    @PreAuthorize("@authz.has('PROJECT_WRITE')")
    public ApiResponse<ProjectView> patch(@PathVariable long projectId,
                                          @Valid @RequestBody ProjectPatchRequest request) {
        Project project = projectService.patch(projectId, request.name(), request.description(),
                request.expectedRevision());
        return ApiResponse.of(ProjectView.from(project));
    }

    /** 归档（软删除）；修订号通过 If-Match 传入。W2 起仅 ADMIN 可归档。 */
    @DeleteMapping("/{projectId}")
    @PreAuthorize("@authz.has('PROJECT_ARCHIVE')")
    public ResponseEntity<Void> archive(@PathVariable long projectId,
                                        @RequestHeader(value = "If-Match", required = false) String ifMatch) {
        projectService.archive(projectId, IfMatchHeader.parseRevision(ifMatch));
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }
}
