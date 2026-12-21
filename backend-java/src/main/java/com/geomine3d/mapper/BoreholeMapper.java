package com.geomine3d.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.entity.BoreholeDO;
import java.util.List;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** boreholes 基础 CRUD。 */
public interface BoreholeMapper extends BaseMapper<BoreholeDO> {

    record LogRow(long id, long boreholeId, int sequenceNo, String name, String asset, double top,
                  double bottom, String color, String source, double surface, Double collarOverride) {}

    @Select("""
            SELECT l.id, l.borehole_id, l.sequence_no, l.layer_name, l.asset_code, l.top_depth_m,
                   l.bottom_depth_m, a.color_hex, l.source_ref, l.surface_z_m, l.collar_override_z_m
              FROM borehole_log_segments l LEFT JOIN model_assets a
                ON a.model_version_id = l.model_version_id AND a.code = l.asset_code
             WHERE l.model_version_id = #{versionId}
             ORDER BY l.borehole_id, l.sequence_no
            """)
    List<LogRow> logs(@Param("versionId") long versionId);

    @Select("SELECT MAX(id) FROM borehole_log_segments WHERE model_version_id = #{versionId}")
    Long logRevision(@Param("versionId") long versionId);

    // 两个复合外键保证同项目。只接受坐标基准一致的封存版本，不递归查找。
    @Select("""
            SELECT r.source_version_id FROM borehole_resource_sources r
              JOIN model_versions t ON t.id = r.model_version_id
              JOIN model_versions s ON s.id = r.source_version_id
             WHERE r.model_version_id = #{versionId} AND t.state = 'READY' AND s.state = 'READY'
               AND t.coord_x_origin_m = s.coord_x_origin_m AND t.coord_y_origin_m = s.coord_y_origin_m
               AND t.coord_z_origin_m = s.coord_z_origin_m AND t.display_z_scale = s.display_z_scale
            """)
    Long resourceSource(@Param("versionId") long versionId);
}
