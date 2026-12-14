-- 实测岩性与版本封存的建模控制点分存。每个关联版本只注册一批原始记录。
CREATE TABLE borehole_log_segments (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    borehole_id BIGINT NOT NULL,
    sequence_no INT NOT NULL,
    layer_name VARCHAR(160) NOT NULL,
    asset_code VARCHAR(64) NOT NULL,
    top_depth_m DOUBLE NOT NULL,
    bottom_depth_m DOUBLE NOT NULL,
    surface_z_m DOUBLE NOT NULL COMMENT '该孔 XY 的正式 GLB 顶面高程，仅用于三维显示',
    source_ref VARCHAR(255) NOT NULL,
    UNIQUE (model_version_id, borehole_id, sequence_no),
    FOREIGN KEY (model_version_id) REFERENCES borehole_resource_sources(model_version_id),
    FOREIGN KEY (borehole_id) REFERENCES boreholes(id),
    CHECK (top_depth_m >= 0 AND bottom_depth_m >= top_depth_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
