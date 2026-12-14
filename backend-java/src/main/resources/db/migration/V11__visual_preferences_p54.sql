-- P5-3b：个人显示配置扩展到视图/投影/叠加开关与动画速度。
--
-- 与 V10 相同，新分组仍写入既有 preferences_json（JSON 可扩展），不新增业务列；
-- 本迁移只把新记录格式版本默认值推进到 4，旧行（1/2/3）保持可读，首次重新保存时升级。
-- revision / ETag 语义不变：仍是“用户 + 版本”一条记录上的乐观并发令牌。
ALTER TABLE visual_preferences ALTER COLUMN format_version SET DEFAULT 4;
