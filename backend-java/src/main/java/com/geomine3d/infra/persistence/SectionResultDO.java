package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * section_results 持久化对象（W4-04 冷层）。
 *
 * <p>fingerprint 是分析缓存指纹的原始 32 字节 SHA-256；result_payload 是
 * 与分析接口同构的结果 JSON。表在 V2 迁移中已按 BREAKDOWN §1.2 建立，
 * 本层只做读写，不改变既有 DDL。</p>
 */
@Data
@TableName("section_results")
public class SectionResultDO {
    @TableId(type = IdType.INPUT)
    private byte[] fingerprint;
    private Long modelVersionId;
    private Double axM;
    private Double ayM;
    private Double bxM;
    private Double byM;
    private Double corridorHalfWidthM;
    private String algorithmVersion;
    private String resultPayload;
    private LocalDateTime createdAt;
}
