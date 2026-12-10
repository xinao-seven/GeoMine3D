package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.ModelingTaskDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/** modeling_tasks 基础 CRUD + M03 状态机 CAS 语句。 */
public interface ModelingTaskMapper extends BaseMapper<ModelingTaskDO> {

    /**
     * CAS 认领：只有把 PENDING 改成 RUNNING 的那一个调用者返回 1。
     * 条件更新由 InnoDB 行锁保证原子性，多实例/多线程不会重复执行同一任务。
     */
    @Update("UPDATE modeling_tasks SET `status` = 'RUNNING', stage = 'VALIDATING_INPUT', "
            + "progress = 1, message = '已认领，准备任务目录', started_at = #{now}, "
            + "updated_at = #{now} WHERE id = #{id} AND `status` = 'PENDING'")
    int claimPending(@Param("id") long id, @Param("now") LocalDateTime now);

    /**
     * 进度只允许写 RUNNING 行；GREATEST 保证迟到/乱序的进度不会回退百分比。
     * stage/message 先于 progress 赋值：只有新百分比不小于旧值时才推进阶段，
     * 避免迟到的低百分比把阶段名回退（MySQL 单表 UPDATE 按 SET 从左到右求值）。
     */
    @Update("UPDATE modeling_tasks SET "
            + "stage = CASE WHEN #{percent} >= progress THEN #{stage} ELSE stage END, "
            + "message = CASE WHEN #{percent} >= progress THEN #{message} ELSE message END, "
            + "progress = GREATEST(progress, #{percent}), updated_at = #{now} "
            + "WHERE id = #{id} AND `status` = 'RUNNING'")
    int updateProgress(@Param("id") long id, @Param("percent") int percent,
                       @Param("stage") String stage, @Param("message") String message,
                       @Param("now") LocalDateTime now);

    /** 输入画像在提交/重试后写入；允许 PENDING（执行器认领前）与 RUNNING，终态不覆盖。 */
    @Update("UPDATE modeling_tasks SET input_profile = #{inputProfile}, updated_at = #{now} "
            + "WHERE id = #{id} AND `status` IN ('PENDING','RUNNING')")
    int updateInputProfile(@Param("id") long id,
                           @Param("inputProfile") String inputProfile,
                           @Param("now") LocalDateTime now);

    /** RUNNING → SUCCEEDED；必须绑定版本与导入记录，成功后清空去重键。 */
    @Update("UPDATE modeling_tasks SET `status` = 'SUCCEEDED', stage = 'SUCCEEDED', "
            + "progress = 100, message = '建模完成，已生成 READY 版本', "
            + "model_version_id = #{modelVersionId}, import_run_id = #{importRunId}, "
            + "engine_profile = #{engineProfile}, log_text = #{logText}, "
            + "finished_at = #{now}, updated_at = #{now}, dedupe_key = NULL "
            + "WHERE id = #{id} AND `status` = 'RUNNING'")
    int completeSuccess(@Param("id") long id,
                        @Param("modelVersionId") long modelVersionId,
                        @Param("importRunId") long importRunId,
                        @Param("engineProfile") String engineProfile,
                        @Param("logText") String logText,
                        @Param("now") LocalDateTime now);

    /**
     * PENDING/RUNNING → FAILED；清空去重键，允许用户修表或直接重试。
     *
     * <p>失败归因：保留最后已知业务阶段并加 {@code _FAILED} 后缀，前端据此把
     * 引擎失败画在“引擎建模”、输入失败画在“校验输入”、导入失败画在“导入版本”，
     * 不再一律显示为引擎失败。未知/排队阶段仍落 {@code FAILED}。</p>
     */
    @Update("UPDATE modeling_tasks SET `status` = 'FAILED', "
            + "stage = CASE "
            + "  WHEN stage IN ('IMPORTING','PREPARING_PACKAGE') THEN CONCAT(stage, '_FAILED') "
            + "  WHEN stage = 'VALIDATING_INPUT' THEN 'VALIDATING_INPUT_FAILED' "
            + "  WHEN stage IN ('PREPARING_INPUT','MODELING','EXPORTING','VERIFYING',"
            + "'FINALIZING','SUCCESS') THEN 'MODELING_FAILED' "
            + "  ELSE 'FAILED' END, "
            + "error_code = #{errorCode}, error_message = #{errorMessage}, "
            + "diagnostics = #{diagnostics}, log_text = #{logText}, message = #{message}, "
            + "finished_at = #{now}, updated_at = #{now}, dedupe_key = NULL "
            + "WHERE id = #{id} AND `status` IN ('PENDING','RUNNING')")
    int completeFailure(@Param("id") long id,
                        @Param("errorCode") String errorCode,
                        @Param("errorMessage") String errorMessage,
                        @Param("diagnostics") String diagnostics,
                        @Param("logText") String logText,
                        @Param("message") String message,
                        @Param("now") LocalDateTime now);

    /** 启动补偿：只处理超过阈值未更新的任务，避免误杀其它实例正在执行的长任务。 */
    @Update("UPDATE modeling_tasks SET `status` = 'FAILED', stage = 'FAILED', "
            + "error_code = #{errorCode}, error_message = #{errorMessage}, "
            + "message = #{errorMessage}, finished_at = #{now}, updated_at = #{now}, "
            + "dedupe_key = NULL WHERE `status` IN ('PENDING','RUNNING') "
            + "AND updated_at < #{staleBefore}")
    int failStale(@Param("staleBefore") LocalDateTime staleBefore,
                  @Param("now") LocalDateTime now,
                  @Param("errorCode") String errorCode,
                  @Param("errorMessage") String errorMessage);
}
