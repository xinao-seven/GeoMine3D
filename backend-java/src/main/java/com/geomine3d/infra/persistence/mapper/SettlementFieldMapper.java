package com.geomine3d.infra.persistence.mapper;

import com.geomine3d.domain.model.SettlementField;
import com.geomine3d.domain.port.SettlementFieldRepository;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;
import java.util.Optional;

/** settlement_fields 自定义 SQL；列顺序对应不可变记录的构造参数。 */
public interface SettlementFieldMapper extends SettlementFieldRepository {

    String COLUMNS = """
            id, project_id, model_version_id, field_name, data_kind, declaration,
            generated_utc, max_subsidence_m, stage_count, layer_count, vertex_count,
            data_sha256, manifest_sha256, npz_sha256, stages_json, created_by, created_at
            """;

    @Override
    @Select("SELECT id FROM projects WHERE id = #{projectId} FOR UPDATE")
    Long lockProject(@Param("projectId") long projectId);

    @Override
    @Select("SELECT " + COLUMNS + """
              FROM settlement_fields
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
             ORDER BY created_at DESC, id DESC
            """)
    List<SettlementField> list(@Param("projectId") long projectId, @Param("versionId") long versionId);

    @Override
    @Select("SELECT " + COLUMNS + """
              FROM settlement_fields
             WHERE project_id = #{projectId} AND model_version_id = #{versionId} AND id = #{fieldId}
            """)
    Optional<SettlementField> find(@Param("projectId") long projectId,
                                   @Param("versionId") long versionId,
                                   @Param("fieldId") long fieldId);

    @Override
    @Select("SELECT " + COLUMNS + """
              FROM settlement_fields
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
               AND field_name = #{fieldName}
            """)
    Optional<SettlementField> findByName(@Param("projectId") long projectId,
                                         @Param("versionId") long versionId,
                                         @Param("fieldName") String fieldName);

    @Override
    @Insert("""
            INSERT INTO settlement_fields
                (project_id, model_version_id, field_name, data_kind, declaration,
                 generated_utc, max_subsidence_m, stage_count, layer_count, vertex_count,
                 data_sha256, manifest_sha256, npz_sha256, stages_json, created_by, created_at)
            VALUES (#{projectId}, #{modelVersionId}, #{fieldName}, #{dataKind}, #{declaration},
                    #{generatedUtc}, #{maxSubsidenceM}, #{stageCount}, #{layerCount}, #{vertexCount},
                    #{dataSha256}, #{manifestSha256}, #{npzSha256}, #{stagesJson}, #{createdBy}, #{createdAt})
            """)
    void insert(SettlementField field);
}
