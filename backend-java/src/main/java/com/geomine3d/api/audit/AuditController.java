package com.geomine3d.api.audit;

import com.geomine3d.api.audit.dto.AuditEventView;
import com.geomine3d.api.common.ApiResponse;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.project.ProjectService;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 按项目查询审计（W2-04）。导入、发布、回滚都会留下带 traceId 的记录，
 * 可按 action 过滤，便于与响应头/日志对照核验。
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/audit-events")
public class AuditController {

    private static final int DEFAULT_LIMIT = 100;

    private final AuditService auditService;
    private final ProjectService projectService;

    public AuditController(AuditService auditService, ProjectService projectService) {
        this.auditService = auditService;
        this.projectService = projectService;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<AuditEventView>> list(
            @PathVariable long projectId,
            @RequestParam(value = "action", required = false) String action,
            @RequestParam(value = "limit", defaultValue = "" + DEFAULT_LIMIT) int limit) {
        projectService.get(projectId);
        return ApiResponse.of(auditService.list(projectId, action, limit).stream()
                .map(AuditEventView::from)
                .toList());
    }
}
