package com.geomine3d.controller.audit;

import com.geomine3d.controller.audit.dto.AuditEventView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.service.audit.AuditService;
import com.geomine3d.service.project.ProjectService;
import io.swagger.v3.oas.annotations.Operation;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 按项目查询审计。导入、发布、回滚及附属资产补录（action=AUXILIARY_REGISTER）均带 traceId，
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
    @Operation(summary = "查询项目审计事件",
            description = "按 action 过滤。AUXILIARY_REGISTER 返回版本附属资产补录、重放和失败记录。")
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
