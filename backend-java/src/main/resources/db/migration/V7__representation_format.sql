-- V6 的记录保持原 JSON 和 revision，首次重新保存才升级格式。
ALTER TABLE visual_preferences ADD COLUMN format_version SMALLINT NOT NULL DEFAULT 1;
