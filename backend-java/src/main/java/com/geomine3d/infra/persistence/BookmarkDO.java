package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** section_bookmarks 持久化对象；camera_state/layer_state 为 JSON 文本。 */
@Data
@TableName("section_bookmarks")
public class BookmarkDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long modelVersionId;
    private Long ownerId;
    private String name;
    /** 端点列名带下划线，显式绑定避免驼峰映射歧义。 */
    @TableField("ax_m")
    private Double axM;
    @TableField("ay_m")
    private Double ayM;
    @TableField("bx_m")
    private Double bxM;
    @TableField("by_m")
    private Double byM;
    private Double corridorHalfWidthM;
    private String retainedSide;
    private Double displayZScale;
    /** JSON：{@code {"positionM":{...},"targetM":{...},"up":{...},"zoom":...}}。 */
    private String cameraState;
    /** JSON：[{@code {"objectCode","visible","opacity"}}]。 */
    private String layerState;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
