package com.geomine3d.api.packageimport;

import com.geomine3d.api.common.ApiResponse;
import com.geomine3d.api.common.MultipartPendingUpload;
import com.geomine3d.api.common.SecurityContextUsers;
import com.geomine3d.api.packageimport.dto.ImportRunView;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.ImportRun;
import com.geomine3d.domain.packageimport.PackageImportResult;
import com.geomine3d.domain.packageimport.PackageImportService;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * 交付包同步导入（W2-01/W2-03）。
 *
 * <p>两种传输形式：</p>
 * <ul>
 *   <li>文件夹 multipart：重复的 {@code files} 部分，filename 带包内相对路径；</li>
 *   <li>ZIP：{@code archive} 部分，或 {@code files} 中唯一的 {@code *.zip}。</li>
 * </ul>
 * <p>{@code boreholeSnapshot} 为可选 JSON，来自 W2-03 的 SQLite 只读导出。
 * 未提供时按 Q03 裁决密封一个真正无钻孔的 READY 版本。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/package-imports")
public class PackageImportController {

    /** 钻孔快照 JSON 上限；12-04 导出约几十 KB，16 MB 足够且能挡住误传大文件。 */
    private static final long MAX_SNAPSHOT_BYTES = 16L * 1024 * 1024;

    private final PackageImportService packageImportService;
    private final ProjectService projectService;
    private final VersionService versionService;

    public PackageImportController(PackageImportService packageImportService,
                                   ProjectService projectService,
                                   VersionService versionService) {
        this.packageImportService = packageImportService;
        this.projectService = projectService;
        this.versionService = versionService;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<ImportRunView>> importPackage(
            @PathVariable long projectId,
            @RequestParam(value = "label", required = false) String label,
            @RequestPart(value = "files", required = false) List<MultipartFile> files,
            @RequestPart(value = "archive", required = false) MultipartFile archive,
            @RequestPart(value = "boreholeSnapshot", required = false) MultipartFile boreholeSnapshot) {

        boolean hasFiles = files != null && files.stream()
                .anyMatch(file -> file != null && !file.isEmpty());
        boolean hasArchive = archive != null && !archive.isEmpty();
        if (hasFiles && hasArchive) {
            throw DomainException.invalid("files 与 archive 只能二选一",
                    List.of(FieldIssue.of("files/archive", "二选一", "both", "AMBIGUOUS_TRANSPORT")));
        }
        if (!hasFiles && !hasArchive) {
            throw DomainException.invalid("必须提供 files（文件夹）或 archive（ZIP）",
                    List.of(FieldIssue.of("files/archive", "至少一个", null, "TRANSPORT_MISSING")));
        }

        List<PackageUpload> uploads = new ArrayList<>();
        if (hasFiles) {
            for (MultipartFile file : files) {
                if (file == null || file.isEmpty()) {
                    continue;
                }
                uploads.add(new PackageUpload(file.getOriginalFilename(),
                        new MultipartPendingUpload(file)));
            }
        }

        byte[] snapshotBytes = readSnapshot(boreholeSnapshot);
        PackageImportResult result = packageImportService.importPackage(projectId, label,
                uploads,
                hasArchive ? new MultipartPendingUpload(archive) : null,
                snapshotBytes,
                SecurityContextUsers.currentUserId());

        Project project = projectService.get(projectId);
        ImportRunView view = ImportRunView.from(result.run(), result.version(),
                project.crsKey(), result.reused());
        HttpStatus status = result.reused() ? HttpStatus.OK : HttpStatus.CREATED;
        return ResponseEntity.status(status).body(ApiResponse.of(view));
    }

    @GetMapping("/{importRunId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<ImportRunView> get(@PathVariable long projectId,
                                          @PathVariable long importRunId) {
        ImportRun run = packageImportService.getImportRun(projectId, importRunId);
        Project project = projectService.get(projectId);
        ModelVersion version = run.modelVersionId() == null
                ? null
                : versionService.get(projectId, run.modelVersionId());
        // reused 不是持久化字段：列表/详情按“本次是否新建”无法回溯，固定返回 false
        return ApiResponse.of(ImportRunView.from(run, version, project.crsKey(), false));
    }

    private static byte[] readSnapshot(MultipartFile snapshot) {
        if (snapshot == null || snapshot.isEmpty()) {
            return null;
        }
        if (snapshot.getSize() > MAX_SNAPSHOT_BYTES) {
            throw new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                    "钻孔快照超过 " + MAX_SNAPSHOT_BYTES + " 字节上限",
                    List.of(new FieldIssue(null, "boreholeSnapshot", null,
                            "<= " + MAX_SNAPSHOT_BYTES, String.valueOf(snapshot.getSize()),
                            "SNAPSHOT_TOO_LARGE")));
        }
        try {
            return snapshot.getBytes();
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "读取钻孔快照失败：" + e.getMessage());
        }
    }
}
