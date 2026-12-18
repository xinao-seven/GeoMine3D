package com.geomine3d.controller.packageimport;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.MultipartPendingUpload;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.controller.packageimport.dto.ImportRunView;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.packageimport.ImportRun;
import com.geomine3d.service.packageimport.PackageImportResult;
import com.geomine3d.service.packageimport.PackageImportService;
import com.geomine3d.port.PackageUpload;
import com.geomine3d.port.PendingUpload;
import com.geomine3d.service.project.ModelVersion;
import com.geomine3d.service.project.Project;
import com.geomine3d.service.project.ProjectService;
import com.geomine3d.service.project.VersionService;
import com.geomine3d.service.task.ImportJobService;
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
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * 交付包导入（W2-01/W2-03 同步 + W7-02 异步任务与 SSE）。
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
    private final ImportJobService importJobService;
    private final ImportJobEventStreamer importJobEventStreamer;

    public PackageImportController(PackageImportService packageImportService,
                                   ProjectService projectService,
                                   VersionService versionService,
                                   ImportJobService importJobService,
                                   ImportJobEventStreamer importJobEventStreamer) {
        this.packageImportService = packageImportService;
        this.projectService = projectService;
        this.versionService = versionService;
        this.importJobService = importJobService;
        this.importJobEventStreamer = importJobEventStreamer;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<ImportRunView>> importPackage(
            @PathVariable long projectId,
            @RequestParam(value = "label", required = false) String label,
            @RequestPart(value = "files", required = false) List<MultipartFile> files,
            @RequestPart(value = "archive", required = false) MultipartFile archive,
            @RequestPart(value = "boreholeSnapshot", required = false) MultipartFile boreholeSnapshot) {

        UploadParts parts = parseTransport(files, archive);
        byte[] snapshotBytes = readSnapshot(boreholeSnapshot);
        PackageImportResult result = packageImportService.importPackage(projectId, label,
                parts.folderUploads(), parts.archive(), snapshotBytes,
                SecurityContextUsers.currentUserId());

        Project project = projectService.get(projectId);
        ImportRunView view = ImportRunView.from(result.run(), result.version(),
                project.crsKey(), result.reused());
        HttpStatus status = result.reused() ? HttpStatus.OK : HttpStatus.CREATED;
        return ResponseEntity.status(status).body(ApiResponse.of(view));
    }

    /**
     * W7-02 异步导入：请求线程只做暂存并创建 PENDING 任务，立即返回 202。
     * 进度与终态通过 {@code GET .../{id}} 或 {@code GET .../{id}/events}（SSE）获取。
     */
    @PostMapping(value = "/async", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<ImportRunView>> importPackageAsync(
            @PathVariable long projectId,
            @RequestParam(value = "label", required = false) String label,
            @RequestPart(value = "files", required = false) List<MultipartFile> files,
            @RequestPart(value = "archive", required = false) MultipartFile archive,
            @RequestPart(value = "boreholeSnapshot", required = false) MultipartFile boreholeSnapshot) {

        UploadParts parts = parseTransport(files, archive);
        byte[] snapshotBytes = readSnapshot(boreholeSnapshot);
        ImportRun job = importJobService.submit(projectId, label, parts.folderUploads(),
                parts.archive(), snapshotBytes, SecurityContextUsers.currentUserId());
        Project project = projectService.get(projectId);
        ImportRunView view = ImportRunView.from(job, null, project.crsKey(), false);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(ApiResponse.of(view));
    }

    /**
     * 简单 SSE：先推送当前快照，状态变化时继续推送，终态发送 {@code done}/{@code failed}
     * 后关闭。断线重连再次调用本接口即可，服务端不需要持久事件流。
     *
     * <p>这里不做同步 404 预检：EventSource 只接受 {@code text/event-stream}，
     * 抛业务异常会因错误信封（JSON）与 Accept 不匹配而变成 500。任务不存在或
     * 不属于该项目时，事件流直接发送 {@code event:error} 后关闭；JSON 详情接口
     * 仍严格返回 404。</p>
     */
    @GetMapping(value = "/{importRunId}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public SseEmitter events(@PathVariable long projectId, @PathVariable long importRunId) {
        return importJobEventStreamer.stream(projectId, importRunId);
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

    /**
     * 解析两种传输形式：重复的 {@code files} 部分（filename 带包内相对路径），
     * 或单独的 {@code archive} ZIP。二选一与至少一个的校验在任何暂存之前完成。
     */
    private static UploadParts parseTransport(List<MultipartFile> files,
                                              MultipartFile archive) {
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
        return new UploadParts(uploads, hasArchive ? new MultipartPendingUpload(archive) : null);
    }

    private record UploadParts(List<PackageUpload> folderUploads, PendingUpload archive) {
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
