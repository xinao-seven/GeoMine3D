package com.geomine3d.api.common;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.identity.AuthenticatedUser;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/** 从 SecurityContext 取当前用户。 */
public final class SecurityContextUsers {

    private SecurityContextUsers() {
    }

    public static AuthenticatedUser current() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication != null && authentication.getPrincipal() instanceof AuthenticatedUser user) {
            return user;
        }
        throw new DomainException(ErrorCode.AUTH_REQUIRED, "需要登录认证");
    }

    public static long currentUserId() {
        return current().id();
    }
}
