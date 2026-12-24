package com.geomine3d.service.identity;

/**
 * 细粒度权限点。角色到权限的映射见 {@link Role}。
 *
 * <p>W1 落地 PROJECT_*、VERSION_WRITE、ASSET_*、USER_MANAGE；PUBLISH / ROLLBACK 在 W2-02、
 * BOOKMARK_WRITE 在 W6-01 落地。书签写入仅 ADMIN/EDITOR（Q08：VIEWER 只读），
 * 并在服务层按 owner_id 再做一层归属校验。</p>
 */
public enum Permission {
    PROJECT_READ,
    PROJECT_WRITE,
    /** 归档项目（软删除）：W2 业主裁决收紧为仅 ADMIN。 */
    PROJECT_ARCHIVE,
    VERSION_WRITE,
    ASSET_READ,
    ASSET_WRITE,
    /** 封存版本的附属资产补录，仅 ADMIN。 */
    AUXILIARY_REGISTER,
    /** 版本绑定的模拟沉陷场登记，仅 ADMIN；读取沿用 PROJECT_READ。 */
    SETTLEMENT_REGISTER,
    PUBLISH,
    ROLLBACK,
    BOOKMARK_WRITE,
    VERSION_DELETE,
    AUDIT_READ,
    USER_MANAGE
}
