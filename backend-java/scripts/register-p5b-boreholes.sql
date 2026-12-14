-- 仅在指定版本对注册锦界 12-04 展示数据，先设置 @project_id、@target_id、@source_id。
-- 固定两份封存快照和正式地层的指纹，不跟随当前发布指针。重跑不替换已有绑定。
INSERT INTO borehole_resource_sources (project_id, model_version_id, source_version_id)
SELECT t.project_id, t.id, s.id
FROM model_versions t JOIN model_versions s ON s.project_id = t.project_id
WHERE t.project_id = @project_id AND t.id = @target_id AND s.id = @source_id
  AND t.state = 'READY' AND s.state = 'READY'
  AND t.coord_x_origin_m = s.coord_x_origin_m AND t.coord_y_origin_m = s.coord_y_origin_m
  AND t.coord_z_origin_m = s.coord_z_origin_m AND t.display_z_scale = s.display_z_scale
  AND t.catalog_sha256 = UNHEX('0F335CC82A032DEC637B78509FEE294826E237B853BAB0D2FB007A855573C7AA')
  AND t.borehole_snapshot_sha256 = UNHEX('6DBDABD62F3479176E4AADEC93FF48B476983B9A6BA82CB3CC6550F6C7854D69')
  AND s.borehole_snapshot_sha256 = UNHEX('929EEDA8DD5861B806564F408F348C316D95A06F42209CEC93E213AB0C2843D2')
  AND (SELECT COUNT(*) FROM boreholes b WHERE b.model_version_id = s.id) = 182
  AND (SELECT COUNT(*) FROM boreholes b JOIN borehole_segments g ON g.borehole_id = b.id
       WHERE b.model_version_id = s.id) = 765
  AND (SELECT COUNT(*) FROM boreholes a JOIN boreholes b ON a.code = b.code
       WHERE a.model_version_id = t.id AND b.model_version_id = s.id
         AND a.x_m = b.x_m AND a.y_m = b.y_m AND a.collar_z_m = b.collar_z_m) = 12
  AND NOT EXISTS (SELECT 1 FROM borehole_resource_sources r WHERE r.model_version_id = t.id);

SELECT ROW_COUNT() AS inserted;
SELECT * FROM borehole_resource_sources WHERE model_version_id = @target_id;
