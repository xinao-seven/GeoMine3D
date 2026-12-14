package com.geomine3d.infra.persistence.mapper;

import com.geomine3d.domain.model.AuxiliaryModel;
import com.geomine3d.domain.port.AuxiliaryModelRepository;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/** 列顺序对应不可变记录的构造参数。 */
public interface AuxiliaryModelMapper extends AuxiliaryModelRepository {

    @Override
    @Select("SELECT id FROM projects WHERE id = #{projectId} FOR UPDATE")
    Long lockProject(@Param("projectId") long projectId);

    @Override
    @Select("""
            SELECT id, project_id, model_version_id, kind, source, crs_key,
                   origin_x_m, origin_y_m, origin_z_m, up_axis, meters_per_unit, shift_z_m, shift_applied,
                   file_sha256, alignment_sha256, created_by, created_at
              FROM auxiliary_models
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
             ORDER BY kind
            """)
    List<AuxiliaryModel> list(@Param("projectId") long projectId, @Param("versionId") long versionId);

    @Override
    @Insert("""
            INSERT INTO auxiliary_models
                (project_id, model_version_id, kind, source, crs_key,
                 origin_x_m, origin_y_m, origin_z_m, up_axis, meters_per_unit, shift_z_m, shift_applied,
                 file_sha256, alignment_sha256, created_by, created_at)
            VALUES (#{projectId}, #{modelVersionId}, #{kind}, #{source}, #{crsKey},
                    #{originXM}, #{originYM}, #{originZM}, #{upAxis}, #{metersPerUnit}, #{shiftZM}, #{shiftApplied},
                    #{fileSha256}, #{alignmentSha256}, #{createdBy}, #{createdAt})
            """)
    void insert(AuxiliaryModel model);
}
