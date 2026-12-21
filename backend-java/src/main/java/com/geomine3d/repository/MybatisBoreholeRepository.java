package com.geomine3d.repository;


import com.geomine3d.entity.BoreholeDO;
import com.geomine3d.entity.BoreholeSegmentDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.service.borehole.Borehole;
import com.geomine3d.service.borehole.BoreholeSegment;
import com.geomine3d.service.packageimport.BoreholeSnapshotHole;
import com.geomine3d.service.packageimport.BoreholeSnapshotSegment;
import com.geomine3d.port.BoreholeRepository;
import com.geomine3d.mapper.BoreholeMapper;
import com.geomine3d.mapper.BoreholeSegmentMapper;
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
    public String resourceRevision(long versionId) {
        return "logs:" + boreholeMapper.resourceSource(versionId) + ":" + boreholeMapper.logRevision(versionId);
    }

    @Override
    public List<Borehole> findResources(long versionId) {
        Long source = boreholeMapper.resourceSource(versionId);
        if (source == null) return findByVersionId(versionId);
        var logs = boreholeMapper.logs(versionId);
        if (logs.isEmpty()) return findByVersionId(source);

        // 孔口沿用经配准的全量坐标。孔深取实测终孔深度，显示贴合量不进入分析。
        // collar_override_z_m 仅覆盖目标版本资源展示的孔口高程（NULL 走源版本 collar_z_m）。
        Map<Long, List<BoreholeSegment>> segments = new HashMap<>();
        Map<Long, Double> surfaces = new HashMap<>();
        Map<Long, Double> collarOverrides = new HashMap<>();
        for (var row : logs) {
            surfaces.put(row.boreholeId(), row.surface());
            if (row.collarOverride() != null) {
                Double previous = collarOverrides.putIfAbsent(row.boreholeId(), row.collarOverride());
                if (previous != null && Double.compare(previous, row.collarOverride()) != 0) {
                    throw new IllegalStateException("同一钻孔日志的孔口高程覆盖不一致");
                }
            }
            segments.computeIfAbsent(row.boreholeId(), ignored -> new ArrayList<>()).add(
                    new BoreholeSegment(row.id(), row.boreholeId(), row.sequenceNo(), row.name(),
                            row.asset(), row.top(), row.bottom(), row.color(), row.source()));
        }
        var rows = collars(source);
        if (segments.size() != rows.size()) throw new IllegalStateException("实测钻孔注册不完整");
        return rows.stream().map(row -> {
            var layers = segments.get(row.getId());
            Double override = collarOverrides.get(row.getId());
            double collarZ = override != null ? override : row.getCollarZM();
            return new Borehole(row.getId(), source, row.getCode(), row.getName(), row.getXM(), row.getYM(),
                    collarZ, layers.getLast().bottomDepthM(), surfaces.get(row.getId()),
                    row.getSourceRef(), layers);
        }).toList();
    }

    private List<BoreholeDO> collars(long versionId) {
        return boreholeMapper.selectList(Wrappers.<BoreholeDO>lambdaQuery()
                .eq(BoreholeDO::getModelVersionId, versionId)
                .orderByAsc(BoreholeDO::getCode));
    }

    @Override
    public List<Borehole> findByVersionId(long versionId) {
        var rows = collars(versionId);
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
                            segment.getSequenceNo(), segment.getLayerName(), null,
                            segment.getTopDepthM(), segment.getBottomDepthM(),
                            segment.getColorHex(), segment.getSourceRef()));
        }
        List<Borehole> result = new ArrayList<>(rows.size());
        for (BoreholeDO row : rows) {
            result.add(new Borehole(row.getId(), row.getModelVersionId(), row.getCode(),
                    row.getName(), row.getXM(), row.getYM(), row.getCollarZM(),
                    row.getTotalDepthM(), null, row.getSourceRef(),
                    grouped.getOrDefault(row.getId(), List.of())));
        }
        return result;
    }
}
