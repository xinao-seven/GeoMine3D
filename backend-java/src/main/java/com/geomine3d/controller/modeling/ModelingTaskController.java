package com.geomine3d.controller.modeling;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.controller.audit.dto.AuditEventView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.PageMeta;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.controller.modeling.dto.ModelingTaskView;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.common.domain.PageResult;
import com.geomine3d.service.modeling.ModelingParameters;
import com.geomine3d.service.modeling.ModelingTask;
import com.geomine3d.service.modeling.ModelingTaskService;
import com.geomine3d.service.modeling.ModelingTaskSettings;
import org.springframework.http.HttpHeaders;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 建模任务 REST（M03）。
 *
 * <p>提交为 multipart：位置表 + 层段表 + 可选支持表 + 可选参数 JSON；同步完成
 * M01 校验后返回 202 与任务详情链接。引擎执行、进度与产物导入在后台进行，
 * 前端通过详情轮询或 SSE 观察。</p>
 *
 * <p>权限沿用现有版本写权限：ADMIN/EDITOR 可提交与重试，VIEWER 只读。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/modeling-tasks")
public class ModelingTaskController {

    private final ModelingTaskService taskService;
    private final ModelingTaskEventStreamer eventStreamer;
    private final ModelingTaskSettings settings;
    private final ObjectMapper objectMapper;

    public ModelingTaskController(ModelingTaskService taskService,
                                  ModelingTaskEventStreamer eventStreamer,
                                  ModelingTaskSettings settings,
                                  ObjectMapper objectMapper) {
        this.taskService = taskService;
        this.eventStreamer = eventStreamer;
        this.settings = settings;
        this.objectMapper = objectMapper;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<ModelingTaskView>> submit(
            @PathVariable long projectId,
            @RequestPart("locationFile") MultipartFile locationFile,
            @RequestPart("strataFile") MultipartFile strataFile,
            @RequestPart(value = "terrainSupportFile", required = false) MultipartFile terrainSupportFile,
            @RequestPart(value = "roadSupportFile", required = false) MultipartFile roadSupportFile,
            // 可选通用支持表：等价于地形支持表，便于只上传一张支持表的调用方
            @RequestPart(value = "supportFile", required = false) MultipartFile supportFile,
            @RequestPart(value = "params", required = false) MultipartFile paramsFile,
            @RequestParam(value = "paramsJson", required = false) String paramsJson,
            @RequestParam(value = "label", required = false) String label,
            @RequestParam(value = "contractVersion", required = false) String contractVersion,
            @RequestParam(value = "depthConvention", required = false) String depthConvention) {

        if (terrainSupportFile != null && !terrainSupportFile.isEmpty()
                && supportFile != null && !supportFile.isEmpty()) {
            throw DomainException.invalid("terrainSupportFile 与 supportFile 只能提供一个",
                    List.of(FieldIssue.of("terrainSupportFile/supportFile", "二选一", "both",
                            "AMBIGUOUS_SUPPORT")));
        }
        byte[] location = readRequired(locationFile, "locationFile");
        byte[] strata = readRequired(strataFile, "strataFile");
        MultipartFile terrainPart = terrainSupportFile != null && !terrainSupportFile.isEmpty()
                ? terrainSupportFile : supportFile;
        byte[] terrain = readOptional(terrainPart, "terrainSupportFile");
        byte[] road = readOptional(roadSupportFile, "roadSupportFile");
        ModelingParameters parameters = parseParameters(paramsFile, paramsJson);

        ModelingTaskService.SubmitResult result = taskService.submit(projectId, label,
                contractVersion, depthConvention, location, strata, terrain, road, parameters,
                SecurityContextUsers.currentUserId());
        return accepted(projectId, result.task(), result.sameInputSuccess());
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<ModelingTaskView>> list(
            @PathVariable long projectId,
            @RequestParam(value = "status", required = false) String status,
            @RequestParam(value = "page", defaultValue = "1") int page,
            @RequestParam(value = "pageSize", defaultValue = "20") int pageSize) {
        PageResult<ModelingTask> result = taskService.list(projectId, status, page, pageSize);
        List<ModelingTaskView> views = result.items().stream()
                .map(ModelingTaskView::from).toList();
        return ApiResponse.ofPage(views, new PageMeta(result.page(), result.pageSize(),
                result.total()));
    }

    @GetMapping("/{taskId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<ModelingTaskView> get(@PathVariable long projectId,
                                             @PathVariable long taskId) {
        return ApiResponse.of(ModelingTaskView.from(taskService.detail(projectId, taskId)));
    }

    /**
     * 任务审计链（M05）：提交/重试 → 终态 → 导入 → 发布/回滚。
     *
     * <p>只读；按事件发生顺序返回，detail 中保留版本、导入运行与错误定位信息。</p>
     */
    @GetMapping("/{taskId}/audit")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<AuditEventView>> audit(@PathVariable long projectId,
                                                   @PathVariable long taskId) {
        return ApiResponse.of(taskService.auditChain(projectId, taskId).stream()
                .map(AuditEventView::from)
                .toList());
    }

    @PostMapping("/{taskId}/retry")
    @PreAuthorize("@authz.has('VERSION_WRITE')")
    public ResponseEntity<ApiResponse<ModelingTaskView>> retry(@PathVariable long projectId,
                                                               @PathVariable long taskId) {
        ModelingTask task = taskService.retry(projectId, taskId,
                SecurityContextUsers.currentUserId());
        return accepted(projectId, task);
    }

    /**
     * SSE：首次连接先收到当前快照；终态发 done/failed 后关闭。
     * 任务不存在或不属于该项目时按 W7-02 语义发 {@code event:error} 后关闭。
     */
    @GetMapping(value = "/{taskId}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public SseEmitter events(@PathVariable long projectId, @PathVariable long taskId) {
        return eventStreamer.stream(projectId, taskId);
    }

    // ------------------------------------------------------------------

    private static ResponseEntity<ApiResponse<ModelingTaskView>> accepted(long projectId,
                                                                          ModelingTask task) {
        return accepted(projectId, task, null);
    }

    private static ResponseEntity<ApiResponse<ModelingTaskView>> accepted(long projectId,
                                                                          ModelingTask task,
                                                                          ModelingTask sameInputSuccess) {
        String location = "/api/v1/projects/" + projectId + "/modeling-tasks/" + task.id();
        return ResponseEntity.status(HttpStatus.ACCEPTED)
                .header(HttpHeaders.LOCATION, location)
                .body(ApiResponse.of(ModelingTaskView.from(task, sameInputSuccess)));
    }

    private byte[] readRequired(MultipartFile file, String field) {
        if (file == null || file.isEmpty()) {
            throw DomainException.invalid("缺少必填文件：" + field,
                    List.of(FieldIssue.of(field, "非空文件", null, "FILE_REQUIRED")));
        }
        return readBytes(file, field);
    }

    private byte[] readOptional(MultipartFile file, String field) {
        if (file == null || file.isEmpty()) {
            return null;
        }
        return readBytes(file, field);
    }

    private byte[] readBytes(MultipartFile file, String field) {
        long max = settings.inputMaxBytes();
        if (file.getSize() > max) {
            throw new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                    field + " 超过 " + max + " 字节上限",
                    List.of(new FieldIssue(null, field, null, "<= " + max,
                            String.valueOf(file.getSize()), "FILE_TOO_LARGE")));
        }
        try {
            return file.getBytes();
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "读取上传文件失败：" + e.getMessage());
        }
    }

    private ModelingParameters parseParameters(MultipartFile paramsFile, String paramsJson) {
        boolean hasFile = paramsFile != null && !paramsFile.isEmpty();
        boolean hasJson = paramsJson != null && !paramsJson.isBlank();
        if (hasFile && hasJson) {
            throw DomainException.invalid("params 与 paramsJson 只能提供一个",
                    List.of(FieldIssue.of("params/paramsJson", "二选一", "both",
                            "AMBIGUOUS_PARAMS")));
        }
        if (!hasFile && !hasJson) {
            return ModelingParameters.defaults();
        }
        try {
            byte[] bytes = hasFile ? readBytes(paramsFile, "params")
                    : paramsJson.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            if (bytes.length > settings.inputMaxBytes()) {
                throw new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                        "params 超过 " + settings.inputMaxBytes() + " 字节上限",
                        List.of(new FieldIssue(null, "params", null,
                                "<= " + settings.inputMaxBytes(),
                                String.valueOf(bytes.length), "FILE_TOO_LARGE")));
            }
            Map<String, Object> raw = objectMapper.readValue(bytes,
                    new TypeReference<LinkedHashMap<String, Object>>() {
                    });
            return ModelingParameters.fromMap(raw);
        } catch (DomainException e) {
            throw e;
        } catch (IOException e) {
            throw new DomainException(ErrorCode.MODELING_INPUT_INVALID,
                    "params JSON 不合法：" + e.getMessage(),
                    List.of(new FieldIssue(null, "params", "params.json", "JSON 对象",
                            null, "PARAMS_INVALID")));
        }
    }
}
