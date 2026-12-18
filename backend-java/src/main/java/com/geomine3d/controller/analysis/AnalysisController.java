package com.geomine3d.controller.analysis;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.service.analysis.AnalysisModels.CorridorResult;
import com.geomine3d.service.analysis.AnalysisModels.SectionRequest;
import com.geomine3d.service.analysis.AnalysisModels.SectionResult;
import com.geomine3d.service.analysis.AnalysisModels.VirtualRequest;
import com.geomine3d.service.analysis.AnalysisModels.VirtualResult;
import com.geomine3d.service.analysis.AnalysisService;
import jakarta.validation.Valid;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * W4 三个分析接口。请求使用项目 CRS 真实坐标；剖面与走廊复用端点和版本，
 * 虚拟孔采用固定最近 8 孔、IDW power=2，所有错误由统一信封附 traceId。
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/analysis")
public class AnalysisController {
    private final AnalysisService analysisService;
    public AnalysisController(AnalysisService analysisService) { this.analysisService = analysisService; }

    /** 剖面：对 READY 版本闭合壳求交，返回全精度顶点和两位小数后的合同面积。 */
    @PostMapping("/section")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<SectionResult> section(@org.springframework.web.bind.annotation.PathVariable long projectId,
                                                @Valid @RequestBody SectionRequest request) {
        return ApiResponse.of(analysisService.section(projectId, request));
    }

    /** 走廊：仅保留 0≤s≤L 且 |t|≤半宽的版本钻孔和全部层段。 */
    @PostMapping("/section-boreholes")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<CorridorResult> corridor(@org.springframework.web.bind.annotation.PathVariable long projectId,
                                                 @Valid @RequestBody SectionRequest request) {
        return ApiResponse.of(analysisService.corridor(projectId, request));
    }

    /** 虚拟孔：按二维水平距离的 IDW 从最近八孔聚合层段，保留来源追溯。 */
    @PostMapping("/virtual-borehole")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<VirtualResult> virtualBorehole(@org.springframework.web.bind.annotation.PathVariable long projectId,
                                                        @Valid @RequestBody VirtualRequest request) {
        return ApiResponse.of(analysisService.virtualBorehole(projectId, request));
    }
}
