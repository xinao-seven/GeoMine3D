package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** import_runs 持久化对象；diagnostics 为 JSON 文本。 */
@Data
@TableName("import_runs")
public class ImportRunDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long projectId;
    private Long modelVersionId;
    private Long actorId;
    /** status 是 MySQL 关键字边缘词，显式加反引号避免方言差异。 */
    @TableField("`status`")
    private String status;
    private String traceId;
    /** JSON 列：{@code {"warnings":[...],"errors":[...]}}。 */
    private String diagnostics;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
