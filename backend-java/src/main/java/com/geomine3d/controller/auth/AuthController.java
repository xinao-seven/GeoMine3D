package com.geomine3d.controller.auth;

import com.geomine3d.controller.auth.dto.LoginRequest;
import com.geomine3d.controller.auth.dto.LoginResponse;
import com.geomine3d.controller.auth.dto.UserView;
import com.geomine3d.common.web.ApiResponse;
import com.geomine3d.common.web.SecurityContextUsers;
import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.AuthService;
import jakarta.validation.Valid;
import com.geomine3d.service.identity.LoginThrottle;
import com.geomine3d.common.domain.DomainException;
import jakarta.servlet.http.HttpServletRequest;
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

    private final LoginThrottle throttle;

    public AuthController(AuthService authService, LoginThrottle throttle) {
        this.throttle = throttle;
        this.authService = authService;
    }

    @PostMapping("/login")
    public ApiResponse<LoginResponse> login(@Valid @RequestBody LoginRequest request, HttpServletRequest http) {
        String ip = http.getHeader("X-Real-IP");
        if (ip == null) ip = http.getRemoteAddr();
        AuthService.LoginResult result;
        try {
            throttle.check(request.username(), ip);
            result = authService.login(request.username(), request.password());
            throttle.success(request.username());
        } catch (DomainException ex) {
            throttle.failed(request.username(), ip);
            org.slf4j.LoggerFactory.getLogger(AuthController.class).warn("LOGIN_FAILED");
            throw ex;
        }
        return ApiResponse.of(new LoginResponse(
                result.accessToken(),
                result.tokenType(),
                result.expiresInSeconds(),
                UserView.from(result.user())));
    }

    @PostMapping("/logout")
    public ApiResponse<Boolean> logout() {
        authService.logout(SecurityContextUsers.currentUserId());
        return ApiResponse.of(true);
    }

    public record PasswordChange(String currentPassword, String newPassword) {}

    @PostMapping("/password")
    public ApiResponse<Boolean> password(@RequestBody PasswordChange request) {
        authService.changePassword(SecurityContextUsers.currentUserId(), request.currentPassword(), request.newPassword());
        return ApiResponse.of(true);
    }

    @GetMapping("/me")
    public ApiResponse<UserView> me() {
        AppUser user = authService.me(SecurityContextUsers.currentUserId());
        return ApiResponse.of(UserView.from(user));
    }
}
