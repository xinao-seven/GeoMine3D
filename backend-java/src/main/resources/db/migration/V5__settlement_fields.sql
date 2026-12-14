-- P4：版本绑定的模拟沉陷场（分析资产）。
-- manifest/data/npz 三份文件都按内容寻址写入 file_blobs；data 与 manifest 必有，
-- npz 仅用于任意剖面线采样（缺失时只能回退 manifest.defaultProfile 的最终阶段）。
CREATE TABLE settlement_fields (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    field_name VARCHAR(120) NOT NULL,
    -- 本系统只接受生成工具产出的模拟场；实测数据不在本期范围。
    data_kind ENUM('simulated') NOT NULL,
    declaration VARCHAR(500) NOT NULL,
    generated_utc DATETIME(6),
    max_subsidence_m DOUBLE NOT NULL,
    stage_count INT NOT NULL,
    layer_count INT NOT NULL,
    vertex_count INT NOT NULL,
    data_sha256 BINARY(32) NOT NULL,
    manifest_sha256 BINARY(32) NOT NULL,
    npz_sha256 BINARY(32),
    -- 阶段摘要（label/months/maxSubsidenceM 等）供列表直接展示，避免每次解析 manifest。
    stages_json LONGTEXT NOT NULL,
    created_by BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    UNIQUE (model_version_id, field_name),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (data_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (manifest_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (npz_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (created_by) REFERENCES app_users(id),
    CHECK (stage_count >= 2 AND layer_count > 0 AND vertex_count > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
