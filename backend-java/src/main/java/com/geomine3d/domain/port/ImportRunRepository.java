package com.geomine3d.domain.port;

import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.ImportRun;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/** 导入运行记录仓储端口。 */
public interface ImportRunRepository {

    ImportRun insertSuccess(long projectId, long modelVersionId, long actorId, String traceId,
                            List<String> warnings, Instant now);

    ImportRun insertFailure(long projectId, Long modelVersionId, long actorId, String traceId,
                            List<FieldIssue> errors, Instant now);

    Optional<ImportRun> findByProjectIdAndId(long projectId, long id);
}
