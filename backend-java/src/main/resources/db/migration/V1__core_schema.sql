-- =============================================================================
-- V1: W1 核心表结构（BREAKDOWN §1.2）
--   app_users / file_blobs / projects / model_versions / model_assets /
--   boreholes / borehole_segments / version_publications / section_bookmarks
--
-- 约定：
--   * 所有时间以 UTC 写入 DATETIME(6)。
--   * sha256 以 BINARY(32) 存储，REST 层用小写十六进制。
--   * 主键 BIGINT，REST 层用十进制字符串。
--   * 数据库只保存真实工程坐标；display_z_scale 仅是显示属性，禁止参与几何计算。
-- =============================================================================

CREATE TABLE app_users (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(100) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('ADMIN','EDITOR','VIEWER') NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 文件按原始字节 SHA-256 内容寻址；MinIO 对象键为 sha256/<前两位十六进制>/<64位十六进制>
CREATE TABLE file_blobs (
    sha256 BINARY(32) PRIMARY KEY,
    size_bytes BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(6) NOT NULL,
    CHECK (size_bytes > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE projects (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(160) NOT NULL,
    description TEXT,
    crs_key VARCHAR(100) NOT NULL,
    active_version_id BIGINT,
    revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    archived_at DATETIME(6),
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE model_versions (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    label VARCHAR(120) NOT NULL,
    `state` ENUM('DRAFT','READY') NOT NULL,
    coord_x_origin_m DOUBLE,
    coord_y_origin_m DOUBLE,
    coord_z_origin_m DOUBLE,
    display_z_scale DOUBLE NOT NULL DEFAULT 1,
    catalog_sha256 BINARY(32),
    package_manifest_sha256 BINARY(32),
    borehole_snapshot_sha256 BINARY(32),
    created_by BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    sealed_at DATETIME(6),
    UNIQUE (project_id, version_no),
    -- 供 projects.active_version_id 与子表 (project_id, id) 复合外键引用
    UNIQUE (project_id, id),
    UNIQUE (project_id, package_manifest_sha256, borehole_snapshot_sha256),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (catalog_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (package_manifest_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (borehole_snapshot_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (created_by) REFERENCES app_users(id),
    CHECK (display_z_scale > 0),
    CHECK (`state` <> 'READY' OR
        (sealed_at IS NOT NULL AND catalog_sha256 IS NOT NULL
         AND package_manifest_sha256 IS NOT NULL AND borehole_snapshot_sha256 IS NOT NULL
         AND coord_x_origin_m IS NOT NULL AND coord_y_origin_m IS NOT NULL
         AND coord_z_origin_m IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 项目当前生效版本指针；与发布记录同事务更新（W2-02 实现业务逻辑）
ALTER TABLE projects ADD CONSTRAINT fk_project_active_version
    FOREIGN KEY (id, active_version_id) REFERENCES model_versions(project_id, id);

CREATE TABLE model_assets (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    layer_index INT UNSIGNED NOT NULL,
    name VARCHAR(160) NOT NULL,
    kind VARCHAR(40),
    color_hex CHAR(7) NOT NULL,
    render_sha256 BINARY(32) NOT NULL,
    shell_sha256 BINARY(32) NOT NULL,
    vtu_sha256 BINARY(32),
    UNIQUE (model_version_id, code),
    UNIQUE (model_version_id, layer_index),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    FOREIGN KEY (render_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (shell_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (vtu_sha256) REFERENCES file_blobs(sha256),
    CHECK (layer_index > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE boreholes (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    name VARCHAR(160),
    x_m DOUBLE NOT NULL,
    y_m DOUBLE NOT NULL,
    collar_z_m DOUBLE NOT NULL,
    total_depth_m DOUBLE NOT NULL,
    source_ref VARCHAR(255) NOT NULL,
    UNIQUE (model_version_id, code),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    CHECK (total_depth_m >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE borehole_segments (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    borehole_id BIGINT NOT NULL,
    sequence_no INT UNSIGNED NOT NULL,
    layer_name VARCHAR(160) NOT NULL,
    top_depth_m DOUBLE NOT NULL,
    bottom_depth_m DOUBLE NOT NULL,
    color_hex CHAR(7),
    source_ref VARCHAR(255) NOT NULL,
    UNIQUE (borehole_id, sequence_no),
    FOREIGN KEY (borehole_id) REFERENCES boreholes(id),
    CHECK (top_depth_m >= 0 AND bottom_depth_m >= top_depth_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 发布/回滚履历；W2-02 使用，W1 仅建表
CREATE TABLE version_publications (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    from_version_id BIGINT,
    to_version_id BIGINT NOT NULL,
    action ENUM('PUBLISH','ROLLBACK') NOT NULL,
    actor_id BIGINT NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    INDEX (project_id, created_at, id),
    FOREIGN KEY (project_id, from_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (project_id, to_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 剖面书签；W6-01 使用，W1 仅建表
CREATE TABLE section_bookmarks (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    owner_id BIGINT NOT NULL,
    name VARCHAR(160) NOT NULL,
    ax_m DOUBLE NOT NULL, ay_m DOUBLE NOT NULL,
    bx_m DOUBLE NOT NULL, by_m DOUBLE NOT NULL,
    corridor_half_width_m DOUBLE NOT NULL,
    retained_side ENUM('LEFT','RIGHT') NOT NULL,
    display_z_scale DOUBLE NOT NULL,
    camera_state JSON NOT NULL,
    layer_state JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (project_id, owner_id, updated_at, id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (owner_id) REFERENCES app_users(id),
    CHECK (corridor_half_width_m > 0 AND display_z_scale > 0),
    CHECK (ax_m <> bx_m OR ay_m <> by_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
