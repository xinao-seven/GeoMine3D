package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.BoreholeDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** boreholes 基础 CRUD。 */
public interface BoreholeMapper extends BaseMapper<BoreholeDO> {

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
