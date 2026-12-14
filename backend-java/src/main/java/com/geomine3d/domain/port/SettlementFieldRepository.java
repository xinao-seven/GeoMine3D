package com.geomine3d.domain.port;

import com.geomine3d.domain.model.SettlementField;

import java.util.List;
import java.util.Optional;

/** 沉陷场仓储端口。所有查询都按 project_id + model_version_id 限定。 */
public interface SettlementFieldRepository {

    /** 事务首条语句：串行化同一项目的登记与归档，随后重新核对可写状态。 */
    Long lockProject(long projectId);

    List<SettlementField> list(long projectId, long versionId);

    Optional<SettlementField> find(long projectId, long versionId, long fieldId);

    Optional<SettlementField> findByName(long projectId, long versionId, String fieldName);

    void insert(SettlementField field);
}
