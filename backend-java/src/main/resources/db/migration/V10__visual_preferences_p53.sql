-- P5-3a：个人显示配置扩展到标量着色、透明度映射、三维标签与色带图例。
--
-- 这些分组仍存放在既有 preferences_json 中（JSON 文档天然可扩展），不新增业务列；
-- 本迁移只把新记录的格式版本默认值推进到 3，旧行（1/2）保持可读，首次重新保存时升级。
-- revision / ETag 语义不变：仍是“用户 + 版本”一条记录上的乐观并发令牌。
ALTER TABLE visual_preferences ALTER COLUMN format_version SET DEFAULT 3;
