package com.geomine3d.domain.port;

import java.time.Instant;
import java.util.Optional;

/**
 * 分析结果冷层（DB）端口（W4-04，可选层）。
 *
 * <p>只承载剖面与走廊：二者的输入都是 {@code (modelVersionId, A, B, halfWidth)}，
 * 与 {@code section_results} 表结构一致；虚拟孔输入是单点，没有对应列，
 * 因此只走 Redis。DB 冷层的作用是 Redis 短暂不可用时仍能复用已经算过的结果，
 * 同时给缓存命中提供可审计的持久记录。写失败与读失败都必须静默降级
 * （MySQL 本身是业务主库，读不到缓存不能反过来阻断分析）。</p>
 */
public interface AnalysisResultStore {

    /** 一行缓存的完整输入元数据；payload 为分析结果 JSON。 */
    record Entry(String fingerprint, long modelVersionId, String algorithmVersion,
                 double axM, double ayM, double bxM, double byM, double corridorHalfWidthM,
                 String payload, Instant createdAt) {
    }

    /** 按指纹读取结果 JSON；不存在或不可用时返回空。 */
    Optional<String> find(String fingerprint);

    /** 写入一行结果；同指纹并发写由主键收敛，失败静默。 */
    void save(Entry entry);
}
