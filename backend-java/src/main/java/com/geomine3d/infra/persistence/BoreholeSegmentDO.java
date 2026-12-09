package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

/** borehole_segments 持久化对象；深度为自孔口向下的正米。 */
@Data
@TableName("borehole_segments")
public class BoreholeSegmentDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long boreholeId;
    private Integer sequenceNo;
    private String layerName;
    private Double topDepthM;
    private Double bottomDepthM;
    private String colorHex;
    private String sourceRef;
}
