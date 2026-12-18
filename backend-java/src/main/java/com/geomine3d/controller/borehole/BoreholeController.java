package com.geomine3d.controller.borehole;

import com.geomine3d.controller.borehole.dto.BoreholeView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.service.borehole.BoreholeQueryService;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 默认返回版本原始快照。RESOURCE 返回已挂接的展示孔，响应保留真实来源版本。 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions/{versionId}/boreholes")
public class BoreholeController {

    private final BoreholeQueryService boreholeQueryService;

    public BoreholeController(BoreholeQueryService boreholeQueryService) {
        this.boreholeQueryService = boreholeQueryService;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<BoreholeView>> list(@PathVariable long projectId,
                                                @PathVariable long versionId,
                                                @RequestParam(defaultValue = "SNAPSHOT") BoreholeQueryService.Scope scope) {
        return ApiResponse.of(boreholeQueryService.list(projectId, versionId, scope).stream()
                .map(BoreholeView::from)
                .toList());
    }
}
