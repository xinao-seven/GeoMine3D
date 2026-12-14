-- 独立于封存地层的版本附属资产。原始 GLB 和配准依据都参与 blob 引用计数。
CREATE TABLE auxiliary_models (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    kind ENUM('roadway','workingFace') NOT NULL,
    source VARCHAR(100) NOT NULL,
    crs_key VARCHAR(100) NOT NULL,
    origin_x_m DOUBLE NOT NULL,
    origin_y_m DOUBLE NOT NULL,
    origin_z_m DOUBLE NOT NULL,
    up_axis ENUM('Z') NOT NULL,
    meters_per_unit DOUBLE NOT NULL,
    shift_z_m DECIMAL(12,6) NOT NULL,
    -- QA 原件的 mesh 节点矩阵已经含此平移，消费方不得在节点外再加一次。
    shift_applied BOOLEAN NOT NULL,
    file_sha256 BINARY(32) NOT NULL,
    alignment_sha256 BINARY(32) NOT NULL,
    created_by BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    UNIQUE (model_version_id, kind),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (file_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (alignment_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (created_by) REFERENCES app_users(id),
    CHECK (meters_per_unit = 1),
    CHECK (shift_applied = TRUE AND shift_z_m = 0.321506)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
