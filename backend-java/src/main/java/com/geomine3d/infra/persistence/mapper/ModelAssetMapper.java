package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.ModelAssetDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** model_assets 基础 CRUD + 唯一性预检查/可空列更新。 */
public interface ModelAssetMapper extends BaseMapper<ModelAssetDO> {

    @Select("SELECT COUNT(*) FROM model_assets WHERE model_version_id = #{versionId} AND code = #{code}")
    long countByVersionAndCode(@Param("versionId") long versionId, @Param("code") String code);

    @Select("SELECT COUNT(*) FROM model_assets WHERE model_version_id = #{versionId} AND layer_index = #{layerIndex}")
    long countByVersionAndLayer(@Param("versionId") long versionId, @Param("layerIndex") int layerIndex);

    /**
     * 显式更新所有列（包含置空的 vtu_sha256），不能依赖 MyBatis-Plus 默认的
     * “忽略 null 字段”策略。
     */
    @Update("""
            UPDATE model_assets
               SET code = #{a.code,jdbcType=VARCHAR},
                   layer_index = #{a.layerIndex,jdbcType=INTEGER},
                   name = #{a.name,jdbcType=VARCHAR},
                   kind = #{a.kind,jdbcType=VARCHAR},
                   color_hex = #{a.colorHex,jdbcType=CHAR},
                   render_sha256 = #{a.renderSha256,jdbcType=BINARY},
                   shell_sha256 = #{a.shellSha256,jdbcType=BINARY},
                   vtu_sha256 = #{a.vtuSha256,jdbcType=BINARY}
             WHERE id = #{a.id}
               AND model_version_id = #{a.modelVersionId}
            """)
    int updateAsset(@Param("a") ModelAssetDO asset);
}
