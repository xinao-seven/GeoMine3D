package com.geomine3d.port;

import java.time.LocalDateTime;

/**
 * 删除历史版本所需的持久化操作端口。
 *
 * <p>版本删除会触及多张版本级依赖表，且顺序必须满足外键约束：
 * 子表先删、父表后删；审计记录保留但把 {@code model_version_id} 置空。
 * 该端口只提供最小必要的计数/清理语句，避免把删除 SQL 散落到用例层。</p>
 */
public interface VersionDeletionRepository {

    /** 项目行锁读取结果；用于在事务内串行化同一项目的发布/删除。 */
    record LockedProject(long id, Long activeVersionId, long revision, LocalDateTime archivedAt) {
        public boolean archived() {
            return archivedAt != null;
        }
    }

    /** 事务首条语句：锁定项目行并读取最新提交状态；项目不存在返回 null。 */
    LockedProject lockProject(long projectId);

    long countVersions(long projectId);

    /** 是否有其他版本的 borehole_resource_sources 把该版本当作资源源版本。 */
    long countResourceSourceReferences(long projectId, long versionId);

    /** 是否有其他版本的 borehole_log_segments 引用了该版本的钻孔（异常数据保护）。 */
    long countExternalBoreholeLogReferences(long versionId);

    /** 引用该版本或其导入记录且仍在 PENDING/RUNNING 的建模任务数量。 */
    long countActiveModelingTasks(long projectId, long versionId);

    /** 删除范围之外、但通过 retry_of/input_ref_task_id 引用删除范围内任务的建模任务数量。 */
    long countExternalModelingTaskReferences(long projectId, long versionId);

    int deleteSectionJobs(long versionId);

    int deleteSectionResults(long versionId);

    /** 清除待删建模任务之间的自引用，使批量删除满足外键顺序。 */
    int clearModelingTaskSelfReferences(long projectId, long versionId);

    int deleteModelingTasks(long projectId, long versionId);

    int deleteImportRuns(long projectId, long versionId);

    /** 删除 to_version_id 指向该版本的发布履历行（不可置空）。 */
    int deletePublicationsToVersion(long projectId, long versionId);

    /** 保留指向其他版本的发布履历，仅把已删版本的 from_version_id 置空。 */
    int detachPublicationsFromVersion(long projectId, long versionId);

    int deleteSectionBookmarks(long projectId, long versionId);

    int deleteVisualPreferences(long projectId, long versionId);

    int deleteAuxiliaryModels(long projectId, long versionId);

    int deleteSettlementFields(long projectId, long versionId);

    int deleteBoreholeLogSegments(long versionId);

    int deleteBoreholeResourceSources(long projectId, long versionId);

    int deleteBoreholeSegments(long versionId);

    int deleteBoreholes(long versionId);

    /** 保留历史审计记录，把指向被删版本的外键列置空。 */
    int detachAuditEvents(long projectId, long versionId);

    int deleteModelAssets(long versionId);

    int deleteVersion(long projectId, long versionId);
}
