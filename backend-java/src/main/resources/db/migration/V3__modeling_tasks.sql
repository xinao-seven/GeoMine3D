-- =============================================================================
-- V3: 二期 M03 建模任务编排
--
-- 迁移纪律：V1/V2 已应用，不得修改；本文件只做增量变更。
--
-- modeling_tasks 是建模任务的唯一权威状态（MySQL）。一次任务对应一次不可变
-- 输入集合；重试创建新行（attempt_no + 1，retry_of 指向原任务），原记录保留。
-- 输入文件本体在对象存储，本表只保存内容哈希、参数和引擎元数据，便于幂等、
-- 审计与断线重连。
--
-- 状态机：PENDING --CAS 认领--> RUNNING --> SUCCEEDED / FAILED
--   * dedupe_key 只在 PENDING/RUNNING 时非空，(project_id+输入哈希) 唯一约束
--     用于“进行中任务去重”；进入终态时清空，允许后续同输入重新提交。
--   * model_versions.engine_profile 记录本次建模的引擎身份、几何参数与支持表哈希
--     （不改动已有 V1 迁移）。
-- =============================================================================

CREATE TABLE modeling_tasks (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    actor_id BIGINT NOT NULL,
    label VARCHAR(120) NOT NULL,
    `status` ENUM('PENDING','RUNNING','SUCCEEDED','FAILED') NOT NULL,
    stage VARCHAR(40) NOT NULL,
    progress INT NOT NULL DEFAULT 0,
    message VARCHAR(500),
    attempt_no INT UNSIGNED NOT NULL DEFAULT 1,
    retry_of BIGINT,
    -- 实际提供规范化输入的任务 ID：首跑为本行 ID，重试沿用原任务的对象键
    input_ref_task_id BIGINT,
    input_sha256 CHAR(64) NOT NULL,
    -- 仅进行中任务非空；终态清空后唯一索引允许多个同输入历史记录
    dedupe_key VARCHAR(96),
    contract_version VARCHAR(40) NOT NULL,
    crs_key VARCHAR(60) NOT NULL,
    depth_convention VARCHAR(40) NOT NULL,
    parameters JSON NOT NULL,
    -- 规范化输入/支持表哈希等，执行器与引擎清单对齐时使用
    input_profile JSON,
    engine_profile JSON,
    diagnostics JSON,
    -- 引擎 stderr/stdout 的尾部摘要（最多 64 KB），供任务详情排错
    log_text MEDIUMTEXT,
    error_code VARCHAR(64),
    error_message VARCHAR(1000),
    import_run_id BIGINT,
    model_version_id BIGINT,
    trace_id VARCHAR(64) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    started_at DATETIME(6),
    finished_at DATETIME(6),
    UNIQUE KEY uk_modeling_tasks_dedupe (dedupe_key),
    INDEX idx_modeling_tasks_project (project_id, created_at, id),
    INDEX idx_modeling_tasks_status (`status`, updated_at, id),
    INDEX idx_modeling_tasks_input (project_id, input_sha256, `status`),
    CONSTRAINT fk_modeling_tasks_project FOREIGN KEY (project_id) REFERENCES projects(id),
    CONSTRAINT fk_modeling_tasks_actor FOREIGN KEY (actor_id) REFERENCES app_users(id),
    CONSTRAINT fk_modeling_tasks_retry FOREIGN KEY (retry_of) REFERENCES modeling_tasks(id),
    CONSTRAINT fk_modeling_tasks_input_ref FOREIGN KEY (input_ref_task_id) REFERENCES modeling_tasks(id),
    CONSTRAINT fk_modeling_tasks_import FOREIGN KEY (import_run_id) REFERENCES import_runs(id),
    CONSTRAINT fk_modeling_tasks_version FOREIGN KEY (project_id, model_version_id)
        REFERENCES model_versions(project_id, id),
    CHECK (progress BETWEEN 0 AND 100),
    CHECK (attempt_no >= 1),
    -- 成功任务必须绑定已导入的 READY 版本；失败任务不移动活动版本
    CHECK (`status` <> 'SUCCEEDED' OR model_version_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 版本侧引擎元数据：镜像 digest、4 个几何参数、外部修正开关、支持表哈希、
-- 论文管线 provenance 标志。只追加列，不改动 V1 已应用的版本表定义。
ALTER TABLE model_versions ADD COLUMN engine_profile JSON;
