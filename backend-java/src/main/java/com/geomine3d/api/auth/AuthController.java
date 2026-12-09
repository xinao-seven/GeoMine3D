package com.geomine3d.api.auth;

import com.geomine3d.api.auth.dto.LoginRequest;
import com.geomine3d.api.auth.dto.LoginResponse;
import com.geomine3d.api.auth.dto.UserView;
import com.geomine3d.api.common.ApiResponse;
import com.geomine3d.api.common.SecurityContextUsers;
import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.identity.AuthService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 登录与当前账户。 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;

    public AuthController(AuthService authService) {
        this.authService = authService;
    }

    @PostMapping("/login")
    public ApiResponse<LoginResponse> login(@Valid @RequestBody LoginRequest request) {
        AuthService.LoginResult result = authService.login(request.username(), request.password());
        return ApiResponse.of(new LoginResponse(
                result.accessToken(),
                result.tokenType(),
                result.expiresInSeconds(),
                UserView.from(result.user())));
    }

    @GetMapping("/me")
    public ApiResponse<UserView> me() {
        AppUser user = authService.me(SecurityContextUsers.currentUserId());
        return ApiResponse.of(UserView.from(user));
    }
}
