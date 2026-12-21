package com.geomine3d.mapper;

import com.geomine3d.port.VersionDeletionRepository;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/**
 * 版本删除专用 SQL。
 *
 * <p>所有 DELETE/UPDATE 都以 {@code project_id} + {@code version_id} 限定，
 * 不触碰其他版本的数据；顺序由 {@code VersionDeletionService} 在单个事务内编排。</p>
 */
public interface VersionDeletionMapper extends VersionDeletionRepository {

    @Override
    @Select("""
            SELECT id,
                   active_version_id AS activeVersionId,
                   revision,
                   archived_at AS archivedAt
              FROM projects
             WHERE id = #{projectId}
             FOR UPDATE
            """)
    LockedProject lockProject(@Param("projectId") long projectId);

    @Override
    @Select("SELECT COUNT(*) FROM model_versions WHERE project_id = #{projectId}")
    long countVersions(@Param("projectId") long projectId);

    @Override
    @Select("""
            SELECT COUNT(*) FROM borehole_resource_sources
             WHERE project_id = #{projectId} AND source_version_id = #{versionId}
            """)
    long countResourceSourceReferences(@Param("projectId") long projectId,
                                       @Param("versionId") long versionId);

    @Override
    @Select("""
            SELECT COUNT(*) FROM borehole_log_segments l
              JOIN boreholes b ON b.id = l.borehole_id
             WHERE b.model_version_id = #{versionId}
               AND l.model_version_id <> #{versionId}
            """)
    long countExternalBoreholeLogReferences(@Param("versionId") long versionId);

    @Override
    @Select("""
            SELECT COUNT(*) FROM modeling_tasks t
             WHERE t.project_id = #{projectId}
               AND t.`status` IN ('PENDING','RUNNING')
               AND (t.model_version_id = #{versionId}
                    OR t.import_run_id IN (
                        SELECT r.id FROM import_runs r
                         WHERE r.project_id = #{projectId}
                           AND r.model_version_id = #{versionId}))
            """)
    long countActiveModelingTasks(@Param("projectId") long projectId,
                                  @Param("versionId") long versionId);

    @Override
    @Select("""
            SELECT COUNT(*) FROM modeling_tasks t
             WHERE t.project_id = #{projectId}
               AND NOT (t.model_version_id = #{versionId}
                        OR t.import_run_id IN (
                            SELECT r.id FROM import_runs r
                             WHERE r.project_id = #{projectId}
                               AND r.model_version_id = #{versionId}))
               AND (t.retry_of IN (
                        SELECT d.id FROM modeling_tasks d
                         WHERE d.project_id = #{projectId}
                           AND (d.model_version_id = #{versionId}
                                OR d.import_run_id IN (
                                    SELECT r.id FROM import_runs r
                                     WHERE r.project_id = #{projectId}
                                       AND r.model_version_id = #{versionId})))
                    OR t.input_ref_task_id IN (
                        SELECT d.id FROM modeling_tasks d
                         WHERE d.project_id = #{projectId}
                           AND (d.model_version_id = #{versionId}
                                OR d.import_run_id IN (
                                    SELECT r.id FROM import_runs r
                                     WHERE r.project_id = #{projectId}
                                       AND r.model_version_id = #{versionId}))))
            """)
    long countExternalModelingTaskReferences(@Param("projectId") long projectId,
                                             @Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM section_jobs WHERE model_version_id = #{versionId}")
    int deleteSectionJobs(@Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM section_results WHERE model_version_id = #{versionId}")
    int deleteSectionResults(@Param("versionId") long versionId);

    @Override
    @Update("""
            UPDATE modeling_tasks
               SET retry_of = NULL,
                   input_ref_task_id = NULL
             WHERE project_id = #{projectId}
               AND (model_version_id = #{versionId}
                    OR import_run_id IN (
                        SELECT r.id FROM import_runs r
                         WHERE r.project_id = #{projectId}
                           AND r.model_version_id = #{versionId}))
            """)
    int clearModelingTaskSelfReferences(@Param("projectId") long projectId,
                                        @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM modeling_tasks
             WHERE project_id = #{projectId}
               AND (model_version_id = #{versionId}
                    OR import_run_id IN (
                        SELECT r.id FROM import_runs r
                         WHERE r.project_id = #{projectId}
                           AND r.model_version_id = #{versionId}))
            """)
    int deleteModelingTasks(@Param("projectId") long projectId,
                            @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM import_runs
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteImportRuns(@Param("projectId") long projectId,
                         @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM version_publications
             WHERE project_id = #{projectId} AND to_version_id = #{versionId}
            """)
    int deletePublicationsToVersion(@Param("projectId") long projectId,
                                    @Param("versionId") long versionId);

    @Override
    @Update("""
            UPDATE version_publications
               SET from_version_id = NULL
             WHERE project_id = #{projectId} AND from_version_id = #{versionId}
            """)
    int detachPublicationsFromVersion(@Param("projectId") long projectId,
                                      @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM section_bookmarks
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteSectionBookmarks(@Param("projectId") long projectId,
                               @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM visual_preferences
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteVisualPreferences(@Param("projectId") long projectId,
                                @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM auxiliary_models
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteAuxiliaryModels(@Param("projectId") long projectId,
                              @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM settlement_fields
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteSettlementFields(@Param("projectId") long projectId,
                               @Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM borehole_log_segments WHERE model_version_id = #{versionId}")
    int deleteBoreholeLogSegments(@Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM borehole_resource_sources
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int deleteBoreholeResourceSources(@Param("projectId") long projectId,
                                      @Param("versionId") long versionId);

    @Override
    @Delete("""
            DELETE FROM borehole_segments
             WHERE borehole_id IN (SELECT id FROM boreholes WHERE model_version_id = #{versionId})
            """)
    int deleteBoreholeSegments(@Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM boreholes WHERE model_version_id = #{versionId}")
    int deleteBoreholes(@Param("versionId") long versionId);

    @Override
    @Update("""
            UPDATE audit_events
               SET model_version_id = NULL
             WHERE project_id = #{projectId} AND model_version_id = #{versionId}
            """)
    int detachAuditEvents(@Param("projectId") long projectId,
                          @Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM model_assets WHERE model_version_id = #{versionId}")
    int deleteModelAssets(@Param("versionId") long versionId);

    @Override
    @Delete("DELETE FROM model_versions WHERE project_id = #{projectId} AND id = #{versionId}")
    int deleteVersion(@Param("projectId") long projectId,
                      @Param("versionId") long versionId);
}
