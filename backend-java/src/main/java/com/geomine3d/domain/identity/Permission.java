package com.geomine3d.domain.identity;

/**
 * 细粒度权限点。角色到权限的映射见 {@link Role}。
 *
 * <p>W1 只落地 PROJECT_*、VERSION_WRITE、ASSET_*、USER_MANAGE 对应的接口；
 * PUBLISH / ROLLBACK / BOOKMARK_WRITE 先建立权限模型，具体接口在 W2-02、W6-01 实现。</p>
 */
public enum Permission {
    PROJECT_READ,
    PROJECT_WRITE,
    /** 归档项目（软删除）：W2 业主裁决收紧为仅 ADMIN。 */
    PROJECT_ARCHIVE,
    VERSION_WRITE,
    ASSET_READ,
    ASSET_WRITE,
    PUBLISH,
    ROLLBACK,
    BOOKMARK_WRITE,
    USER_MANAGE
}
