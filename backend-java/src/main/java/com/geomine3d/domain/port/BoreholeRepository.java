package com.geomine3d.domain.port;

import com.geomine3d.domain.borehole.Borehole;
import com.geomine3d.domain.packageimport.BoreholeSnapshotHole;

import java.util.List;

/** 钻孔与层段仓储端口；读取以版本为边界。 */
public interface BoreholeRepository {

    /**
     * 在调用方事务内写入一个版本的全部钻孔与层段。
     * 层段按 {@code sequenceNo} 排序写入，保留同名层与零厚层段。
     */
    void insertAll(long modelVersionId, List<BoreholeSnapshotHole> holes);

    String resourceRevision(long versionId);

    /** 工作台展示、对象键校验和显式选用全量孔的分析共用。 */
    List<Borehole> findResources(long versionId);

    List<Borehole> findByVersionId(long versionId);
}
