-- C182 核对版：仅用于该目标版本钻孔资源覆盖孔口高程（例如 J613 图件候选高程）。
-- 可空；NULL 时走 boreholes.collar_z_m 原值。只作用于目标版本的 borehole_log_segments，
-- 不回写源版本钻孔或原始层段记录，旧版本行为保持不变。
ALTER TABLE borehole_log_segments
    ADD COLUMN collar_override_z_m DOUBLE NULL
    COMMENT '仅用于该目标版本钻孔资源覆盖孔口高程；NULL 走 boreholes.collar_z_m 原值，不回写源版本'
    AFTER surface_z_m;
