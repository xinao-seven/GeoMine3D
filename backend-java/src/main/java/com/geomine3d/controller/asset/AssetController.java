package com.geomine3d.controller.asset;

import com.geomine3d.controller.asset.dto.AssetView;
import com.geomine3d.controller.asset.dto.AssetWriteRequest;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.MultipartPendingUpload;
import com.geomine3d.service.model.AssetFile;
import com.geomine3d.service.model.AssetService;
import com.geomine3d.service.model.ModelAsset;
import jakarta.validation.Valid;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.List;

/**
 * 版本内资产 CRUD 与文件读取。
 *
 * <p>创建/修改都用 multipart：metadata 为 JSON 部分，renderGlb/shellGlb 必填，vtu 可选。
 * 文件读取的 ETag 为内容 SHA-256，便于前端与缓存层按内容校验。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions/{versionId}/assets")
public class AssetController {

    private final AssetService assetService;

    public AssetController(AssetService assetService) {
        this.assetService = assetService;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<AssetView>> list(@PathVariable long projectId,
                                             @PathVariable long versionId) {
        List<AssetView> views = assetService.list(projectId, versionId).stream()
                .map(AssetView::from)
                .toList();
        return ApiResponse.of(views);
    }

    @GetMapping("/{assetId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<AssetView> get(@PathVariable long projectId,
                                      @PathVariable long versionId,
                                      @PathVariable long assetId) {
        return ApiResponse.of(AssetView.from(assetService.get(projectId, versionId, assetId)));
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('ASSET_WRITE')")
    public ResponseEntity<ApiResponse<AssetView>> create(
            @PathVariable long projectId,
            @PathVariable long versionId,
            @RequestPart("metadata") @Valid AssetWriteRequest metadata,
            @RequestPart("renderGlb") MultipartFile renderGlb,
            @RequestPart("shellGlb") MultipartFile shellGlb,
            @RequestPart(value = "vtu", required = false) MultipartFile vtu) {
        ModelAsset asset = assetService.create(projectId, versionId, metadata.toMetadata(),
                new MultipartPendingUpload(renderGlb),
                new MultipartPendingUpload(shellGlb),
                vtu == null || vtu.isEmpty() ? null : new MultipartPendingUpload(vtu));
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.of(AssetView.from(asset)));
    }

    /**
     * 只改元数据时 parts 可只传 metadata；替换文件时按需传 renderGlb/shellGlb/vtu。
     * 合同未要求清空 VTU，故不提供清除语义。
     */
    @PatchMapping(value = "/{assetId}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('ASSET_WRITE')")
    public ApiResponse<AssetView> update(
            @PathVariable long projectId,
            @PathVariable long versionId,
            @PathVariable long assetId,
            @RequestPart(value = "metadata", required = false) @Valid AssetWriteRequest metadata,
            @RequestPart(value = "renderGlb", required = false) MultipartFile renderGlb,
            @RequestPart(value = "shellGlb", required = false) MultipartFile shellGlb,
            @RequestPart(value = "vtu", required = false) MultipartFile vtu) {
        ModelAsset asset = assetService.update(projectId, versionId, assetId,
                metadata == null ? null : metadata.toMetadata(),
                renderGlb == null || renderGlb.isEmpty() ? null : new MultipartPendingUpload(renderGlb),
                shellGlb == null || shellGlb.isEmpty() ? null : new MultipartPendingUpload(shellGlb),
                vtu == null || vtu.isEmpty() ? null : new MultipartPendingUpload(vtu));
        return ApiResponse.of(AssetView.from(asset));
    }

    @DeleteMapping("/{assetId}")
    @PreAuthorize("@authz.has('ASSET_WRITE')")
    public ResponseEntity<Void> delete(@PathVariable long projectId,
                                       @PathVariable long versionId,
                                       @PathVariable long assetId) {
        assetService.delete(projectId, versionId, assetId);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    /** 下载指定轨道：variant=render|shell|vtu；ETag 为内容哈希。 */
    @GetMapping("/{assetId}/file")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ResponseEntity<InputStreamResource> readFile(@PathVariable long projectId,
                                                        @PathVariable long versionId,
                                                        @PathVariable long assetId,
                                                        @RequestParam("variant") String variant) {
        AssetFile file = assetService.readFile(projectId, versionId, assetId, variant);
        return ResponseEntity.ok()
                .header(HttpHeaders.ETAG, "\"" + file.sha256Hex() + "\"")
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        "inline; filename=\"" + assetId + "-" + variant + "\"")
                .contentType(MediaType.parseMediaType(file.contentType()))
                .contentLength(file.sizeBytes())
                .body(new InputStreamResource(file.open()));
    }
}
