package com.geomine3d.api.borehole;

import com.geomine3d.api.borehole.dto.BoreholeView;
import com.geomine3d.api.common.ApiResponse;
import com.geomine3d.domain.borehole.BoreholeQueryService;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 版本内钻孔与层段只读接口；W4 走廊/虚拟孔会复用同一批快照数据。 */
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
                                                @PathVariable long versionId) {
        return ApiResponse.of(boreholeQueryService.list(projectId, versionId).stream()
                .map(BoreholeView::from)
                .toList());
    }
}
