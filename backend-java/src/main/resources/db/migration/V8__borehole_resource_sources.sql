-- 仅给三维资源树显式挂接同项目的全量建模孔。分析、书签与导入快照保持原版本。
CREATE TABLE borehole_resource_sources (
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL PRIMARY KEY,
    source_version_id BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    CHECK (source_version_id <> model_version_id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (project_id, source_version_id) REFERENCES model_versions(project_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
