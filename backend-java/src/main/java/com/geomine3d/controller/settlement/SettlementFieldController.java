package com.geomine3d.controller.settlement;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.MultipartPendingUpload;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.common.web.TraceIdFilter;
import com.geomine3d.controller.settlement.dto.SettlementFieldView;
import com.geomine3d.controller.settlement.dto.SettlementProfileView;
import com.geomine3d.service.model.AssetFile;
import com.geomine3d.service.model.SettlementFieldService;
import com.geomine3d.service.model.SettlementFieldService.Registration;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.CacheControl;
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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * 模拟沉陷场端点（P4，Java 唯一业务入口）。
 *
 * <ul>
 *   <li>{@code GET    /settlement-fields}：按版本列出沉陷场；</li>
 *   <li>{@code POST   /settlement-fields}：ADMIN 登记 manifest + float32 数组 + 可选 npz；</li>
 *   <li>{@code GET    /{fieldId}/manifest}：原始 manifest，ETag=manifest SHA-256；</li>
 *   <li>{@code GET    /{fieldId}/data}：原始 float32 数组，ETag=data SHA-256；</li>
 *   <li>{@code GET    /{fieldId}/profile}：沿 A→B 采样下沉曲线（Java 内完成邻近顶点查询）。</li>
 * </ul>
 *
 * <p>鉴权、版本归属与 If-None-Match 的顺序固定为：先 service 校验项目和版本归属，
 * 再比较 ETag；这样跨项目/跨版本请求即使携带匹配 ETag 也只能得到 404。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions/{versionId}/settlement-fields")
public class SettlementFieldController {

    /** 数据可在同名场重登记后变化，必须回源校验；省流量靠 ETag/304。 */
    private static final CacheControl NO_CACHE = CacheControl.noCache().mustRevalidate();

    private final SettlementFieldService service;
    private final ObjectMapper objectMapper;

    public SettlementFieldController(SettlementFieldService service, ObjectMapper objectMapper) {
        this.service = service;
        this.objectMapper = objectMapper;
    }

    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<List<SettlementFieldView>> list(@PathVariable long projectId,
                                                       @PathVariable long versionId) {
        return ApiResponse.of(service.list(projectId, versionId).stream()
                .map(field -> SettlementFieldView.from(field, objectMapper)).toList());
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@authz.has('SETTLEMENT_REGISTER')")
    public ApiResponse<RegistrationView> register(
            @PathVariable long projectId, @PathVariable long versionId,
            @RequestParam("fieldName") String fieldName,
            @RequestPart("manifest") MultipartFile manifest,
            @RequestPart("data") MultipartFile data,
            @RequestPart(value = "npz", required = false) MultipartFile npz) {
        Registration registration = service.register(projectId, versionId,
                SecurityContextUsers.currentUserId(), TraceIdFilter.currentTraceId(), fieldName,
                new MultipartPendingUpload(manifest), new MultipartPendingUpload(data),
                npz == null || npz.isEmpty() ? null : new MultipartPendingUpload(npz));
        return ApiResponse.of(new RegistrationView(
                SettlementFieldView.from(registration.field(), objectMapper), registration.reused()));
    }

    @GetMapping("/{fieldId}/manifest")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ResponseEntity<InputStreamResource> manifest(
            @PathVariable long projectId, @PathVariable long versionId, @PathVariable long fieldId,
            @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch) {
        AssetFile file = service.manifestFile(projectId, versionId, fieldId);
        String etag = quote(file.sha256Hex());
        if (matches(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).header(HttpHeaders.ETAG, etag)
                    .cacheControl(NO_CACHE).build();
        }
        return ResponseEntity.ok().header(HttpHeaders.ETAG, etag)
                .cacheControl(NO_CACHE)
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        "inline; filename=\"settlement-field-" + fieldId + "-manifest.json\"")
                .contentType(MediaType.APPLICATION_JSON)
                .contentLength(file.sizeBytes())
                .body(new InputStreamResource(file.open()));
    }

    @GetMapping("/{fieldId}/data")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ResponseEntity<InputStreamResource> data(
            @PathVariable long projectId, @PathVariable long versionId, @PathVariable long fieldId,
            @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch) {
        AssetFile file = service.dataFile(projectId, versionId, fieldId);
        String etag = quote(file.sha256Hex());
        if (matches(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).header(HttpHeaders.ETAG, etag)
                    .cacheControl(NO_CACHE).build();
        }
        return ResponseEntity.ok().header(HttpHeaders.ETAG, etag)
                .cacheControl(NO_CACHE)
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        "inline; filename=\"settlement-field-" + fieldId + ".bin\"")
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .contentLength(file.sizeBytes())
                .body(new InputStreamResource(file.open()));
    }

    @GetMapping("/{fieldId}/profile")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    public ApiResponse<SettlementProfileView> profile(
            @PathVariable long projectId, @PathVariable long versionId, @PathVariable long fieldId,
            @RequestParam("ax") double ax, @RequestParam("ay") double ay,
            @RequestParam("bx") double bx, @RequestParam("by") double by,
            @RequestParam(value = "layer", required = false) String layer,
            @RequestParam(value = "stage", required = false) Integer stage,
            @RequestParam(value = "samples", defaultValue = "201") int samples) {
        return ApiResponse.of(SettlementProfileView.from(service.profile(projectId, versionId,
                fieldId, ax, ay, bx, by, layer, stage, samples)));
    }

    private static String quote(String sha256Hex) {
        return "\"" + sha256Hex + "\"";
    }

    private static boolean matches(String ifNoneMatch, String etag) {
        if (ifNoneMatch == null) {
            return false;
        }
        return Arrays.stream(ifNoneMatch.split(",")).map(String::trim)
                .anyMatch(candidate -> "*".equals(candidate) || etag.equals(candidate)
                        || ("W/" + etag).equals(candidate));
    }

    /** 登记结果：初次与重放都返回 200，reused 标识是否复用已有内容。 */
    public record RegistrationView(SettlementFieldView field, boolean reused) {
    }

    /** 供 OpenAPI 说明用的常量（不参与序列化）。 */
    static final Map<String, String> ERROR_CODES = Map.of(
            "SETTLEMENT_FIELD_INVALID", "422 manifest/数组/剖面参数不合法",
            "ASSET_CONFLICT", "409 同名沉陷场内容不同",
            "VERSION_NOT_READY", "409 只能绑定 READY 版本",
            "NOT_FOUND", "404 项目/版本/场/对象不存在或不属于该版本");
}
