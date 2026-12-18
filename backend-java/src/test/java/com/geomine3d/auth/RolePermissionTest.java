package com.geomine3d.auth;

import com.geomine3d.service.identity.Permission;
import com.geomine3d.service.identity.Role;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** 角色 → 权限矩阵（W1 业主确认的 Q08 决策）。 */
class RolePermissionTest {

    @Test
    void adminHasEveryPermission() {
        assertThat(Role.ADMIN.permissions())
                .containsExactlyInAnyOrder(Permission.values());
    }

    @Test
    void editorCanWriteImportPublishRollbackAndBookmarkButNotManageUsers() {
        assertThat(Role.EDITOR.allows(Permission.PROJECT_WRITE)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.VERSION_WRITE)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.ASSET_WRITE)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.PUBLISH)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.ROLLBACK)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.BOOKMARK_WRITE)).isTrue();
        assertThat(Role.EDITOR.allows(Permission.USER_MANAGE)).isFalse();
        // W2 业主裁决：归档权限收紧为仅 ADMIN
        assertThat(Role.EDITOR.allows(Permission.PROJECT_ARCHIVE)).isFalse();
    }

    @Test
    void viewerIsReadOnly() {
        assertThat(Role.VIEWER.allows(Permission.PROJECT_READ)).isTrue();
        assertThat(Role.VIEWER.allows(Permission.ASSET_READ)).isTrue();
        assertThat(Role.VIEWER.allows(Permission.PROJECT_WRITE)).isFalse();
        assertThat(Role.VIEWER.allows(Permission.VERSION_WRITE)).isFalse();
        assertThat(Role.VIEWER.allows(Permission.ASSET_WRITE)).isFalse();
        assertThat(Role.VIEWER.allows(Permission.PUBLISH)).isFalse();
        assertThat(Role.VIEWER.allows(Permission.USER_MANAGE)).isFalse();
        assertThat(Role.VIEWER.allows(Permission.PROJECT_ARCHIVE)).isFalse();
        // Q08 业主裁决：VIEWER 只读。书签只允许读取自己的记录，不能新增/修改/删除。
        assertThat(Role.VIEWER.allows(Permission.BOOKMARK_WRITE)).isFalse();
    }
}
