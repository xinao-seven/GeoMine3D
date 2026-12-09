package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

/** boreholes 持久化对象；坐标均为真实工程坐标（米），不是 Three.js 局部坐标。 */
@Data
@TableName("boreholes")
public class BoreholeDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long modelVersionId;
    private String code;
    private String name;
    private Double xM;
    private Double yM;
    private Double collarZM;
    private Double totalDepthM;
    private String sourceRef;
}
