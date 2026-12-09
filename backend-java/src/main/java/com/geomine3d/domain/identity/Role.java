package com.geomine3d.domain.identity;

import java.util.Collections;
import java.util.EnumSet;
import java.util.Set;

/**
 * 账户角色（BREAKDOWN §2.1 与 Q08 决策）。
 *
 * <ul>
 *   <li>ADMIN：全部动作，含账户管理。</li>
 *   <li>EDITOR：可编辑项目/草稿、导入、发布、回滚、保存自己的书签；不可管理账户。</li>
 *   <li>VIEWER：只读项目、资产与分析结果；W6-01 起可保存/管理自己的剖面书签
 *       （书签是个人的视图状态，不修改项目数据，故与“VIEWER 只读”不冲突）。</li>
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
            Permission.ASSET_READ,
            // W6-01 任务裁决：三种角色均可保存自己的书签；服务层仍按 owner_id 隔离，
            // VIEWER 不能因此读写项目、版本或他人数据。
            Permission.BOOKMARK_WRITE));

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
