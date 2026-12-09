package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

/** model_assets 持久化对象。 */
@Data
@TableName("model_assets")
public class ModelAssetDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long modelVersionId;
    private String code;
    private Integer layerIndex;
    private String name;
    private String kind;
    private String colorHex;
    private byte[] renderSha256;
    private byte[] shellSha256;
    private byte[] vtuSha256;
}
