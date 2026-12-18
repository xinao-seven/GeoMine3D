package com.geomine3d.controller.version;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.controller.version.dto.PublicationRequest;
import com.geomine3d.controller.version.dto.PublicationView;
import com.geomine3d.service.project.PublicationService;
import com.geomine3d.service.project.VersionPublication;
import jakarta.validation.Valid;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 版本发布/回滚（W2-02）。
 *
 * <p>发布与回滚都在同一事务内移动 {@code projects.active_version_id} 并写履历；
 * {@code expectedRevision} 不匹配返回 409 REVISION_CONFLICT。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}")
public class PublicationController {

    private final PublicationService publicationService;

    public PublicationController(PublicationService publicationService) {
        this.publicationService = publicationService;
    }

    @PostMapping("/versions/{versionId}/publish")
    @PreAuthorize("@authz.has('PUBLISH')")
    public ApiResponse<PublicationView> publish(@PathVariable long projectId,
                                                @PathVariable long versionId,
                                                @Valid @RequestBody PublicationRequest request) {
        VersionPublication publication = publicationService.publish(projectId, versionId,
                request.expectedRevision(), SecurityContextUsers.currentUserId());
        return ApiResponse.of(PublicationView.from(publication, request.expectedRevision() + 1));
    }

    @PostMapping("/versions/{versionId}/rollback")
    @PreAuthorize("@authz.has('ROLLBACK')")
    public ApiResponse<PublicationView> rollback(@PathVariable long projectId,
                                                 @PathVariable long versionId,
                                                 @Valid @RequestBody PublicationRequest request) {
        VersionPublication publication = publicationService.rollback(projectId, versionId,
                request.expectedRevision(), SecurityContextUsers.currentUserId());
        return ApiResponse.of(PublicationView.from(publication, request.expectedRevision() + 1));
    }

    @GetMapping("/version-publications")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<PublicationView>> list(@PathVariable long projectId) {
        return ApiResponse.of(publicationService.list(projectId).stream()
                .map(publication -> PublicationView.from(publication, null))
                .toList());
    }
}
