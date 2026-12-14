package com.geomine3d.infra.persistence;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.domain.borehole.Borehole;
import com.geomine3d.domain.borehole.BoreholeSegment;
import com.geomine3d.domain.packageimport.BoreholeSnapshotHole;
import com.geomine3d.domain.packageimport.BoreholeSnapshotSegment;
import com.geomine3d.domain.port.BoreholeRepository;
import com.geomine3d.infra.persistence.mapper.BoreholeMapper;
import com.geomine3d.infra.persistence.mapper.BoreholeSegmentMapper;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 钻孔与层段仓储实现。
 *
 * <p>写入在导入事务内完成：先插钻孔拿到自增 ID，再按 {@code sequenceNo} 插层段。
 * 一条层段一行，保留同名层与零厚层段；来源标识原样保存，供 W4 追溯。</p>
 */
@Repository
public class MybatisBoreholeRepository implements BoreholeRepository {

    private final BoreholeMapper boreholeMapper;
    private final BoreholeSegmentMapper segmentMapper;

    public MybatisBoreholeRepository(BoreholeMapper boreholeMapper,
                                     BoreholeSegmentMapper segmentMapper) {
        this.boreholeMapper = boreholeMapper;
        this.segmentMapper = segmentMapper;
    }

    @Override
    public void insertAll(long modelVersionId, List<BoreholeSnapshotHole> holes) {
        for (BoreholeSnapshotHole hole : holes) {
            BoreholeDO row = new BoreholeDO();
            row.setModelVersionId(modelVersionId);
            row.setCode(hole.code());
            row.setName(hole.name());
            row.setXM(hole.collarXm());
            row.setYM(hole.collarYm());
            row.setCollarZM(hole.collarZm());
            row.setTotalDepthM(hole.totalDepthM());
            row.setSourceRef(hole.sourceRef());
            boreholeMapper.insert(row);

            for (BoreholeSnapshotSegment segment : hole.segments()) {
                BoreholeSegmentDO segmentRow = new BoreholeSegmentDO();
                segmentRow.setBoreholeId(row.getId());
                segmentRow.setSequenceNo(segment.sequenceNo());
                segmentRow.setLayerName(segment.layerName());
                segmentRow.setTopDepthM(segment.topDepthM());
                segmentRow.setBottomDepthM(segment.bottomDepthM());
                segmentRow.setColorHex(segment.colorHex());
                segmentRow.setSourceRef(segment.sourceRef());
                segmentMapper.insert(segmentRow);
            }
        }
    }

    @Override
    public List<Borehole> findResources(long versionId) {
        Long source = boreholeMapper.resourceSource(versionId);
        return findByVersionId(source == null ? versionId : source);
    }

    @Override
    public List<Borehole> findByVersionId(long versionId) {
        List<BoreholeDO> rows = boreholeMapper.selectList(Wrappers.<BoreholeDO>lambdaQuery()
                .eq(BoreholeDO::getModelVersionId, versionId)
                .orderByAsc(BoreholeDO::getCode));
        if (rows.isEmpty()) {
            return List.of();
        }
        List<Long> ids = rows.stream().map(BoreholeDO::getId).toList();
        List<BoreholeSegmentDO> segments = segmentMapper.selectList(
                Wrappers.<BoreholeSegmentDO>lambdaQuery()
                        .in(BoreholeSegmentDO::getBoreholeId, ids)
                        .orderByAsc(BoreholeSegmentDO::getBoreholeId)
                        .orderByAsc(BoreholeSegmentDO::getSequenceNo));
        Map<Long, List<BoreholeSegment>> grouped = new HashMap<>();
        for (BoreholeSegmentDO segment : segments) {
            grouped.computeIfAbsent(segment.getBoreholeId(), ignored -> new ArrayList<>())
                    .add(new BoreholeSegment(segment.getId(), segment.getBoreholeId(),
                            segment.getSequenceNo(), segment.getLayerName(),
                            segment.getTopDepthM(), segment.getBottomDepthM(),
                            segment.getColorHex(), segment.getSourceRef()));
        }
        List<Borehole> result = new ArrayList<>(rows.size());
        for (BoreholeDO row : rows) {
            result.add(new Borehole(row.getId(), row.getModelVersionId(), row.getCode(),
                    row.getName(), row.getXM(), row.getYM(), row.getCollarZM(),
                    row.getTotalDepthM(), row.getSourceRef(),
                    grouped.getOrDefault(row.getId(), List.of())));
        }
        return result;
    }
}
