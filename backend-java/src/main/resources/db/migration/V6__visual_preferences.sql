-- P5-1：个人视觉参数按“用户 + 版本”保存（BREAKDOWN §P5）。
--
-- 一条记录对应一个账号在一个模型版本下的整套显示偏好；数值/开关字段由服务层
-- 解析并校验，preferences_json 保留可扩展分组（representation、标量着色、
-- 透明度映射、特征角），P5-2 扩展时无需再改表结构。
-- revision 是乐观并发令牌：GET/PUT 用它生成 ETag，写入必须携带当前 revision。
CREATE TABLE visual_preferences (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    preferences_json JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    -- 个人配置以“用户 + 版本”为唯一键；项目列只用于归属校验与审计查询。
    UNIQUE (model_version_id, user_id),
    INDEX (project_id, user_id, updated_at),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (user_id) REFERENCES app_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
