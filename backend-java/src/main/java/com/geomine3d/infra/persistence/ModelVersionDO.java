package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** model_versions 持久化对象。 */
@Data
@TableName("model_versions")
public class ModelVersionDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long versionNo;
    private String label;
    /** 列名 state 用反引号显式标注，避免与 SQL 关键字歧义。 */
    @TableField("`state`")
    private String state;
    private Double coordXOriginM;
    private Double coordYOriginM;
    private Double coordZOriginM;
    private Double displayZScale;
    private byte[] catalogSha256;
    private byte[] packageManifestSha256;
    private byte[] boreholeSnapshotSha256;
    /** M03 建模引擎追溯信息；普通导入版本为 NULL。 */
    private String engineProfile;
    private Long createdBy;
    private LocalDateTime createdAt;
    private LocalDateTime sealedAt;
}
