package com.geomine3d.controller.auth.dto;

import com.geomine3d.service.identity.Role;
import jakarta.validation.constraints.Size;

/**
 * 修改账户请求（仅 ADMIN）。字段为 null 表示不变；
 * 可改角色、启停用、重置密码。
 */
public record UserUpdateRequest(
        Role role,
        Boolean enabled,
        @Size(min = 8, max = 72, message = "password 长度必须在 8..72 之间") String password
) {
}
