package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** projects 持久化对象。 */
@Data
@TableName("projects")
public class ProjectDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private String name;
    private String description;
    private String crsKey;
    private Long activeVersionId;
    private Long revision;
    private LocalDateTime archivedAt;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
