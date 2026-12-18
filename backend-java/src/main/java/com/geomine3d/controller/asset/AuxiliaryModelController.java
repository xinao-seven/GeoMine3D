package com.geomine3d.controller.asset;

import com.geomine3d.controller.asset.dto.AuxiliaryModelView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.MultipartPendingUpload;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.common.web.TraceIdFilter;
import com.geomine3d.service.model.AssetFile;
import com.geomine3d.service.model.AuxiliaryModelService;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.Arrays;
import java.util.List;

@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions/{versionId}/auxiliary-models")
public class AuxiliaryModelController {
    private final AuxiliaryModelService service;

    public AuxiliaryModelController(AuxiliaryModelService service) {
        this.service = service;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<AuxiliaryModelView>> list(@PathVariable long projectId, @PathVariable long versionId) {
        return ApiResponse.of(service.list(projectId, versionId).stream().map(AuxiliaryModelView::from).toList());
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('AUXILIARY_REGISTER')")
    public ApiResponse<List<AuxiliaryModelView>> register(
            @PathVariable long projectId, @PathVariable long versionId,
            @RequestPart("roadway") MultipartFile roadway,
            @RequestPart("workingFace") MultipartFile workingFace,
            @RequestPart("alignment") MultipartFile alignment) {
        return ApiResponse.of(service.register(projectId, versionId, SecurityContextUsers.currentUserId(),
                TraceIdFilter.currentTraceId(), new MultipartPendingUpload(roadway),
                new MultipartPendingUpload(workingFace), new MultipartPendingUpload(alignment))
                .stream().map(AuxiliaryModelView::from).toList());
    }

    @GetMapping("/{assetId}/file")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ResponseEntity<InputStreamResource> file(
            @PathVariable long projectId, @PathVariable long versionId, @PathVariable long assetId,
            @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch) {
        AssetFile file = service.file(projectId, versionId, assetId);
        String tag = "\"" + file.sha256Hex() + "\"";
        if (ifNoneMatch != null && Arrays.stream(ifNoneMatch.split(",")).map(String::trim)
                .anyMatch(t -> "*".equals(t) || tag.equals(t) || ("W/" + tag).equals(t))) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).header(HttpHeaders.ETAG, tag).build();
        }
        return ResponseEntity.ok().header(HttpHeaders.ETAG, tag)
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"auxiliary-" + assetId + ".glb\"")
                .contentType(MediaType.parseMediaType(file.contentType()))
                .contentLength(file.sizeBytes())
                .body(new InputStreamResource(file.open()));
    }
}
