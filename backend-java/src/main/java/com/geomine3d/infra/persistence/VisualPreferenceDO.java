package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** visual_preferences 持久化对象；preferences_json 为规范化 JSON 文本。 */
@Data
@TableName("visual_preferences")
public class VisualPreferenceDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long modelVersionId;
    private Long userId;
    private Long revision;
    private Integer formatVersion;
    private String preferencesJson;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
