package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** audit_events 持久化对象；detail 为 JSON 文本。 */
@Data
@TableName("audit_events")
public class AuditEventDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long modelVersionId;
    private Long actorId;
    private String action;
    private String traceId;
    private String result;
    private String detail;
    private LocalDateTime createdAt;
}
