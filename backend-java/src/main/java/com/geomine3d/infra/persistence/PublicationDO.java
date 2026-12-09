package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** version_publications 持久化对象。 */
@Data
@TableName("version_publications")
public class PublicationDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long fromVersionId;
    private Long toVersionId;
    private String action;
    private Long actorId;
    private String traceId;
    private LocalDateTime createdAt;
}
