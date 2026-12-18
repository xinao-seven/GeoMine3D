package com.geomine3d.controller.preference;

import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.controller.preference.dto.VisualPreferenceView;
import com.geomine3d.controller.preference.dto.VisualPreferenceWriteRequest;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.preference.StoredVisualPreferences;
import com.geomine3d.service.preference.VisualPreferenceService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 个人视觉参数（P5-1）。
 *
 * <p>路径固定为版本下的 {@code /visual-preferences/me}：账号取服务端认证主体，
 * 不接受客户端传 userId。GET 返回当前 revision 与 ETag；PUT 必须携带
 * {@code If-Match: "<revision>"}，服务端条件更新并返回新 revision。</p>
 *
 * <p>权限沿用 {@code PROJECT_READ}：个人显示配置对 VIEWER 也开放，
 * 但只能读写自己的记录（主键含版本 + 用户）。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/versions/{versionId}/visual-preferences")
@Tag(name = "个人视觉参数", description = "P5-1：按用户 + 版本保存的显示设置")
public class VisualPreferenceController {

    private static final String ETAG_PREFIX = "\"";

    private final VisualPreferenceService service;

    public VisualPreferenceController(VisualPreferenceService service) {
        this.service = service;
    }

    @GetMapping("/me")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    @Operation(summary = "读取我的视觉参数",
            description = "返回当前登录账号在该版本的设置；未保存过时返回默认值（revision=0）。"
                    + "ETag 与 revision 同值，PUT 时用 If-Match 提交。")
    public ResponseEntity<ApiResponse<VisualPreferenceView>> get(
            @PathVariable long projectId, @PathVariable long versionId) {
        StoredVisualPreferences stored = service.get(
                projectId, versionId, SecurityContextUsers.currentUserId());
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().mustRevalidate())
                .header(HttpHeaders.ETAG, etag(stored.revision()))
                .body(ApiResponse.of(VisualPreferenceView.from(stored)));
    }

    @PutMapping("/me")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    @Operation(summary = "保存我的视觉参数",
            description = "全量替换当前账号在该版本的设置。必须携带 If-Match: \"<revision>\"；"
                    + "revision 过期返回 409 REVISION_CONFLICT，前端应重新加载。"
                    + "字段校验覆盖 Z 缩放、悬停标签、背景色和网格开关。")
    public ResponseEntity<ApiResponse<VisualPreferenceView>> put(
            @PathVariable long projectId,
            @PathVariable long versionId,
            @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) String ifMatch,
            @RequestBody VisualPreferenceWriteRequest request) {
        long expectedRevision = parseIfMatch(ifMatch);
        StoredVisualPreferences stored = service.update(
                projectId, versionId, SecurityContextUsers.currentUserId(),
                expectedRevision, request == null ? null : request.toDomain());
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().mustRevalidate())
                .header(HttpHeaders.ETAG, etag(stored.revision()))
                .body(ApiResponse.of(VisualPreferenceView.from(stored)));
    }

    /**
     * 接受 {@code "3"}、{@code 3}、{@code W/"3"}；不接受通配符或缺失，
     * 否则无法判定并发版本，直接按请求不合法处理。
     */
    static long parseIfMatch(String header) {
        String raw = header == null ? "" : header.trim();
        if (raw.isEmpty()) {
            throw DomainException.invalid("缺少 If-Match 头：保存视觉参数必须携带当前 revision",
                    List.of(new FieldIssue(null, "If-Match", null,
                            "\"<revision>\"", null, "REQUIRED")));
        }
        if (raw.startsWith("W/")) raw = raw.substring(2).trim();
        if (raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
            raw = raw.substring(1, raw.length() - 1).trim();
        }
        try {
            long value = Long.parseLong(raw);
            if (value < 0) throw new NumberFormatException("negative");
            return value;
        } catch (NumberFormatException e) {
            throw DomainException.invalid("If-Match 必须是当前 revision 数字",
                    List.of(new FieldIssue(null, "If-Match", null,
                            "\"<revision>\"", header, "FORMAT_INVALID")));
        }
    }

    private static String etag(long revision) {
        return ETAG_PREFIX + revision + ETAG_PREFIX;
    }
}
