-- =============================================================================
-- V2: 后续里程碑预留表（BREAKDOWN §1.2、§5）
--   W2-01 导入运行记录（P0）、W7-02 剖面任务/缓存结果（P1）、W2-04 审计（P1）。
--
-- 迁移顺序说明：这些表依赖 V1 的 projects / model_versions / app_users，
-- 因此在核心表之后单独迁移；具体字段在对应工作项启动时允许追加新迁移，
-- 已提交的迁移文件不可修改（Flyway checksum 会校验）。
-- =============================================================================

CREATE TABLE import_runs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT,
    actor_id BIGINT NOT NULL,
    `status` ENUM('PENDING','RUNNING','SUCCESS','FAILED','CANCELED') NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    diagnostics JSON,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (`status`, updated_at, id),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id),
    CHECK (`status` <> 'SUCCESS' OR model_version_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE section_results (
    fingerprint BINARY(32) PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    ax_m DOUBLE NOT NULL, ay_m DOUBLE NOT NULL,
    bx_m DOUBLE NOT NULL, by_m DOUBLE NOT NULL,
    corridor_half_width_m DOUBLE NOT NULL,
    algorithm_version VARCHAR(64) NOT NULL,
    result_payload JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    UNIQUE (model_version_id, fingerprint),
    INDEX (model_version_id, created_at),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    CHECK (corridor_half_width_m > 0),
    CHECK (ax_m <> bx_m OR ay_m <> by_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE section_jobs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    input_fingerprint BINARY(32) NOT NULL,
    request_payload JSON NOT NULL,
    result_fingerprint BINARY(32),
    actor_id BIGINT NOT NULL,
    `status` ENUM('PENDING','RUNNING','SUCCESS','FAILED','CANCELED') NOT NULL,
    attempt_no INT UNSIGNED NOT NULL DEFAULT 0,
    claim_token VARCHAR(64),
    heartbeat_at DATETIME(6),
    error_detail JSON,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (`status`, heartbeat_at, id),
    INDEX (input_fingerprint, `status`),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    FOREIGN KEY (model_version_id, result_fingerprint)
        REFERENCES section_results(model_version_id, fingerprint),
    FOREIGN KEY (actor_id) REFERENCES app_users(id),
    CHECK (`status` <> 'SUCCESS' OR
        (result_fingerprint IS NOT NULL AND result_fingerprint = input_fingerprint))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE audit_events (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT,
    actor_id BIGINT NOT NULL,
    action VARCHAR(48) NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    result VARCHAR(32) NOT NULL,
    detail JSON,
    created_at DATETIME(6) NOT NULL,
    INDEX (project_id, created_at, id),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
