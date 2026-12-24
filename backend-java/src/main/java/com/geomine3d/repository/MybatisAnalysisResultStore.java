package com.geomine3d.repository;


import com.geomine3d.entity.SectionResultDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.port.AnalysisResultStore;
import com.geomine3d.mapper.SectionResultMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Repository;

import java.util.Optional;

/**
 * section_results 冷层实现（W4-04）。
 *
 * <p>读写都按“缓存”语义处理：数据库异常只降级为未命中/跳过写入，
 * 不向上抛出，避免缓存问题放大成分析接口故障。同指纹并发写由主键
 * 与唯一约束收敛，后到者忽略重复键即可。</p>
 */
@Repository
public class MybatisAnalysisResultStore implements AnalysisResultStore {

    private static final Logger log = LoggerFactory.getLogger(MybatisAnalysisResultStore.class);

    private final SectionResultMapper mapper;

    public MybatisAnalysisResultStore(SectionResultMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<String> find(String fingerprint) {
        try {
            SectionResultDO row = mapper.selectOne(Wrappers.<SectionResultDO>lambdaQuery()
                    .eq(SectionResultDO::getFingerprint, BlobKeys.fromHex(fingerprint)));
            return Optional.ofNullable(row).map(SectionResultDO::getResultPayload);
        } catch (DataAccessException e) {
            log.warn("读取 section_results 冷层失败，按未命中处理：{}", e.getClass().getSimpleName());
            return Optional.empty();
        }
    }

    @Override
    public void save(Entry entry) {
        SectionResultDO row = new SectionResultDO();
        row.setFingerprint(BlobKeys.fromHex(entry.fingerprint()));
        row.setModelVersionId(entry.modelVersionId());
        row.setAxM(entry.axM());
        row.setAyM(entry.ayM());
        row.setBxM(entry.bxM());
        row.setByM(entry.byM());
        row.setCorridorHalfWidthM(entry.corridorHalfWidthM());
        row.setAlgorithmVersion(entry.algorithmVersion());
        row.setResultPayload(entry.payload());
        row.setCreatedAt(UtcTime.toDb(entry.createdAt()));
        try {
            mapper.insert(row);
        } catch (DataAccessException e) {
            // 并发同键：另一方已写入，主键冲突属于预期；其它写入失败也不影响本次响应。
            log.debug("写入 section_results 冷层被忽略（可能已存在）：{}", e.getMessage());
        }
    }
}
