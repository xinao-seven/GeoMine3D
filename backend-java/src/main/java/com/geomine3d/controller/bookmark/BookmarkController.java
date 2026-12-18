package com.geomine3d.controller.bookmark;

import com.geomine3d.controller.bookmark.dto.BookmarkView;
import com.geomine3d.controller.bookmark.dto.BookmarkWriteRequest;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.PageMeta;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.service.bookmark.BookmarkService;
import com.geomine3d.service.bookmark.SectionBookmark;
import com.geomine3d.common.domain.PageResult;
import com.geomine3d.service.identity.AuthenticatedUser;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

import java.net.URI;
import java.util.List;

/**
 * 剖面书签 CRUD（W6-01，BREAKDOWN §2.2 P0-6）。
 *
 * <p>路径固定为项目下的 {@code /section-bookmarks}；书签保存真实工程坐标与相机位姿，
 * 并固定 {@code modelVersionId}。权限按 Q08：ADMIN/EDITOR 可保存并管理自己的书签，
 * VIEWER 只读自己的书签；ADMIN 可读全部以便审计。写入接口需要 {@code BOOKMARK_WRITE}
 * （VIEWER 返回 403），读取需要 {@code PROJECT_READ}。</p>
 */
@RestController
@RequestMapping("/api/v1/projects/{projectId}/section-bookmarks")
@Tag(name = "剖面书签", description = "W6-01：书签 CRUD 与历史版本引用")
public class BookmarkController {

    private static final int DEFAULT_PAGE_SIZE = 50;

    private final BookmarkService bookmarkService;

    public BookmarkController(BookmarkService bookmarkService) {
        this.bookmarkService = bookmarkService;
    }

    /**
     * 列出书签。普通账户只返回自己的书签；ADMIN 返回项目内全部账户的书签以便审计。
     * 每条记录都会复核 {@code modelVersionId} 引用，失效引用返回可定位 404。
     */
    @GetMapping
    @PreAuthorize("@authz.has('PROJECT_READ')")
    @Operation(summary = "列出剖面书签",
            description = "权限：登录用户可读。非 ADMIN 仅返回自己的书签；ADMIN 返回项目内全部书签（审计）。"
                    + "列表中每条书签都会复核 modelVersionId 引用。")
    public ApiResponse<List<BookmarkView>> list(
            @PathVariable long projectId,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "" + DEFAULT_PAGE_SIZE) int pageSize) {
        AuthenticatedUser actor = SecurityContextUsers.current();
        PageResult<SectionBookmark> result = bookmarkService.list(projectId, page, pageSize, actor);
        return ApiResponse.ofPage(
                result.items().stream().map(BookmarkView::from).toList(),
                new PageMeta(result.page(), result.pageSize(), result.total()));
    }

    /** 读取单个书签；他人书签按 404 处理，ADMIN 可读任意账户的书签。 */
    @GetMapping("/{bookmarkId}")
    @PreAuthorize("@authz.has('PROJECT_READ')")
    @Operation(summary = "读取剖面书签",
            description = "权限：所有者或 ADMIN 可读；他人书签返回 404。"
                    + "返回保存时固定的 modelVersionId，因此旧书签始终读原版本。")
    public ApiResponse<BookmarkView> get(@PathVariable long projectId,
                                         @PathVariable long bookmarkId) {
        AuthenticatedUser actor = SecurityContextUsers.current();
        return ApiResponse.of(BookmarkView.from(
                bookmarkService.get(projectId, bookmarkId, actor)));
    }

    /** 新建书签：所有者固定为当前账户；modelVersionId 必须是该项目的 READY 版本。 */
    @PostMapping
    @PreAuthorize("@authz.has('BOOKMARK_WRITE')")
    @Operation(summary = "新建剖面书签",
            description = "权限：ADMIN/EDITOR 可保存自己的书签；VIEWER 只读（Q08），返回 403。"
                    + "modelVersionId 必填且必须是该项目的 READY 版本；"
                    + "corridorHalfWidthM 缺省 300 m，displayZScale 缺省取版本显示倍率。"
                    + "归档项目返回 409 PROJECT_ARCHIVED。")
    public ResponseEntity<ApiResponse<BookmarkView>> create(
            @PathVariable long projectId,
            @Valid @RequestBody BookmarkWriteRequest request) {
        AuthenticatedUser actor = SecurityContextUsers.current();
        SectionBookmark bookmark = bookmarkService.create(projectId, actor, request.toDraft());
        URI location = ServletUriComponentsBuilder.fromCurrentRequest()
                .path("/{id}").buildAndExpand(bookmark.id()).toUri();
        return ResponseEntity.created(location)
                .body(ApiResponse.of(BookmarkView.from(bookmark)));
    }

    /**
     * 全量替换自己的书签。可更换目标版本，但同样只接受该项目的 READY 版本；
     * 所有者为原所有者，createdAt 不变。
     */
    @PutMapping("/{bookmarkId}")
    @PreAuthorize("@authz.has('BOOKMARK_WRITE')")
    @Operation(summary = "更新剖面书签",
            description = "权限：仅所有者可更新，需要 BOOKMARK_WRITE；VIEWER 返回 403，"
                    + "ADMIN 也不能修改他人书签（他人书签返回 404）。"
                    + "PUT 为全量替换，modelVersionId 仍必须是该项目的 READY 版本。")
    public ApiResponse<BookmarkView> update(@PathVariable long projectId,
                                            @PathVariable long bookmarkId,
                                            @Valid @RequestBody BookmarkWriteRequest request) {
        AuthenticatedUser actor = SecurityContextUsers.current();
        SectionBookmark bookmark = bookmarkService.update(projectId, bookmarkId, actor,
                request.toDraft());
        return ApiResponse.of(BookmarkView.from(bookmark));
    }

    /** 删除自己的书签；归档项目仍允许删除（清理个人视图状态）。 */
    @DeleteMapping("/{bookmarkId}")
    @PreAuthorize("@authz.has('BOOKMARK_WRITE')")
    @Operation(summary = "删除剖面书签",
            description = "权限：仅所有者可删除，需要 BOOKMARK_WRITE；VIEWER 返回 403，"
                    + "ADMIN 也不能删除他人书签（他人书签返回 404）。"
                    + "成功返回 204，归档项目仍可删除。")
    public ResponseEntity<Void> delete(@PathVariable long projectId,
                                       @PathVariable long bookmarkId) {
        AuthenticatedUser actor = SecurityContextUsers.current();
        bookmarkService.delete(projectId, bookmarkId, actor);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }
}
