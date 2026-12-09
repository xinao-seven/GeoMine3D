package com.geomine3d.infra.security;

import com.geomine3d.domain.identity.Permission;
import com.geomine3d.domain.identity.AuthenticatedUser;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

/**
 * 权限判定入口，供 {@code @PreAuthorize("@authz.has('ASSET_WRITE')")} 使用。
 *
 * <p>角色与权限的映射集中在 {@link com.geomine3d.domain.identity.Role}，
 * 控制器只声明“需要哪个权限点”，便于后续新增 PUBLISH/ROLLBACK 接口时复用。</p>
 */
@Component("authz")
public class AuthorizationService {

    public boolean has(String permission) {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null || !authentication.isAuthenticated()) {
            return false;
        }
        if (!(authentication.getPrincipal() instanceof AuthenticatedUser user)) {
            return false;
        }
        try {
            return user.role().allows(Permission.valueOf(permission));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
