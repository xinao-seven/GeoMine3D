package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * modeling_tasks 持久化对象。
 *
 * <p>JSON 列（parameters/input_profile/engine_profile/diagnostics）在仓储层
 * 序列化，domain 只看到类型化对象；status 是 MySQL 关键字边缘词，显式加反引号。</p>
 */
@Data
@TableName("modeling_tasks")
public class ModelingTaskDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long actorId;
    private String label;
    @TableField("`status`")
    private String status;
    private String stage;
    private Integer progress;
    private String message;
    private Integer attemptNo;
    private Long retryOf;
    private Long inputRefTaskId;
    private String inputSha256;
    private String dedupeKey;
    private String contractVersion;
    private String crsKey;
    private String depthConvention;
    private String parameters;
    private String inputProfile;
    private String engineProfile;
    private String diagnostics;
    private String logText;
    private String errorCode;
    private String errorMessage;
    private Long importRunId;
    private Long modelVersionId;
    private String traceId;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
    private LocalDateTime startedAt;
    private LocalDateTime finishedAt;
}
