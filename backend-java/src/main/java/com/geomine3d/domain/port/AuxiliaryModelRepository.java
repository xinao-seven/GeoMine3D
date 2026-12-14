package com.geomine3d.domain.port;

import com.geomine3d.domain.model.AuxiliaryModel;

import java.util.List;

public interface AuxiliaryModelRepository {
    /** 事务首条语句。串行化同一项目的补录与归档，随后重新核对可写状态。 */
    Long lockProject(long projectId);

    List<AuxiliaryModel> list(long projectId, long versionId);

    void insert(AuxiliaryModel model);
}
