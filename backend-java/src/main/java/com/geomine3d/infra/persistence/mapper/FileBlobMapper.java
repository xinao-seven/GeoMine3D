package com.geomine3d.infra.persistence.mapper;

import com.geomine3d.infra.persistence.FileBlobDO;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDateTime;

/** file_blobs 自定义 SQL（主键为 BINARY(32)，不使用 MyBatis-Plus 的自动主键策略）。 */
public interface FileBlobMapper {

    @Insert("""
            INSERT IGNORE INTO file_blobs (sha256, size_bytes, created_at)
            VALUES (#{sha256}, #{sizeBytes}, #{createdAt})
            """)
    int insertIgnore(@Param("sha256") byte[] sha256,
                     @Param("sizeBytes") long sizeBytes,
                     @Param("createdAt") LocalDateTime createdAt);

    @Select("SELECT sha256, size_bytes, created_at FROM file_blobs WHERE sha256 = #{sha256}")
    FileBlobDO find(@Param("sha256") byte[] sha256);

    /**
     * 引用计数：资产三轨 + 版本三个快照哈希 + 附属 GLB 及其配准依据 + 沉陷场三份文件。
     * 只要任一引用存在，就不删除 file_blobs 与 MinIO 对象。
     */
    @Select("""
            SELECT
              (SELECT COUNT(*) FROM model_assets
                WHERE render_sha256 = #{sha256}
                   OR shell_sha256 = #{sha256}
                   OR vtu_sha256 = #{sha256})
            + (SELECT COUNT(*) FROM auxiliary_models
                WHERE file_sha256 = #{sha256} OR alignment_sha256 = #{sha256})
            + (SELECT COUNT(*) FROM settlement_fields
                WHERE data_sha256 = #{sha256}
                   OR manifest_sha256 = #{sha256}
                   OR npz_sha256 = #{sha256})
            + (SELECT COUNT(*) FROM model_versions
                WHERE catalog_sha256 = #{sha256}
                   OR package_manifest_sha256 = #{sha256}
                   OR borehole_snapshot_sha256 = #{sha256})
            """)
    long countReferences(@Param("sha256") byte[] sha256);

    @Delete("DELETE FROM file_blobs WHERE sha256 = #{sha256}")
    int delete(@Param("sha256") byte[] sha256);
}
