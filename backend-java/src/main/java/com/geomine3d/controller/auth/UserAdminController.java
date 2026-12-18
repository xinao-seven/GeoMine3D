package com.geomine3d.controller.auth;

import com.geomine3d.controller.auth.dto.UserCreateRequest;
import com.geomine3d.controller.auth.dto.UserUpdateRequest;
import com.geomine3d.controller.auth.dto.UserView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.UserService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 基础账户管理（Q08：ADMIN 初始化账号 + 基础用户管理接口）。
 * 仅 ADMIN 可访问；EDITOR/VIEWER 返回 403 FORBIDDEN。
 */
@RestController
@RequestMapping("/api/v1/users")
@PreAuthorize("@authz.has('USER_MANAGE')")
public class UserAdminController {

    private final UserService userService;

    public UserAdminController(UserService userService) {
        this.userService = userService;
    }

    @GetMapping
    public ApiResponse<List<UserView>> list() {
        return ApiResponse.of(userService.list().stream().map(UserView::from).toList());
    }

    @PostMapping
    public ResponseEntity<ApiResponse<UserView>> create(@Valid @RequestBody UserCreateRequest request) {
        AppUser user = userService.create(request.username(), request.password(), request.role());
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.of(UserView.from(user)));
    }

    @PatchMapping("/{id}")
    public ApiResponse<UserView> update(@PathVariable long id,
                                        @Valid @RequestBody UserUpdateRequest request) {
        AppUser user = userService.update(id, request.role(), request.enabled(), request.password());
        return ApiResponse.of(UserView.from(user));
    }
}
