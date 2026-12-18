package com.geomine3d.service.identity;

import java.util.Collections;
import java.util.EnumSet;
import java.util.Set;

/**
 * 账户角色（BREAKDOWN §2.1 与 Q08 决策）。
 *
 * <ul>
 *   <li>ADMIN：全部动作，含账户管理。</li>
 *   <li>EDITOR：可编辑项目/草稿、导入、发布、回滚、保存自己的书签；不可管理账户。</li>
 *   <li>VIEWER：只读项目、资产、分析与书签结果（Q08 业主裁决，W6-01 复核确认）；
 *       书签只读自己的记录，不能新增、修改或删除。</li>
 * </ul>
 */
public enum Role {

    ADMIN(EnumSet.allOf(Permission.class)),

    EDITOR(EnumSet.of(
            Permission.PROJECT_READ,
            Permission.PROJECT_WRITE,
            Permission.VERSION_WRITE,
            Permission.ASSET_READ,
            Permission.ASSET_WRITE,
            Permission.PUBLISH,
            Permission.ROLLBACK,
            Permission.BOOKMARK_WRITE)),

    VIEWER(EnumSet.of(
            Permission.PROJECT_READ,
            Permission.ASSET_READ));

    private final Set<Permission> permissions;

    Role(Set<Permission> permissions) {
        this.permissions = Collections.unmodifiableSet(permissions);
    }

    public boolean allows(Permission permission) {
        return permissions.contains(permission);
    }

    public Set<Permission> permissions() {
        return permissions;
    }
}
