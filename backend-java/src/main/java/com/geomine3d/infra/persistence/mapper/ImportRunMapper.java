package com.geomine3d.infra.persistence.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.geomine3d.infra.persistence.ImportRunDO;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/** import_runs 基础 CRUD + W7-02 任务状态机 CAS 语句。 */
public interface ImportRunMapper extends BaseMapper<ImportRunDO> {

    /**
     * CAS 认领：只有把 PENDING 改成 RUNNING 的那一个调用者返回 1。
     * 条件更新由 InnoDB 行锁保证原子性，多实例/多线程不会重复执行。
     */
    @Update("UPDATE import_runs SET `status` = 'RUNNING', updated_at = #{now} "
            + "WHERE id = #{id} AND `status` = 'PENDING'")
    int claimPending(@Param("id") long id, @Param("now") LocalDateTime now);

    /** 进度只允许写 RUNNING 行，终态不可被进度覆盖。 */
    @Update("UPDATE import_runs SET diagnostics = #{diagnostics}, updated_at = #{now} "
            + "WHERE id = #{id} AND `status` = 'RUNNING'")
    int updateProgress(@Param("id") long id, @Param("diagnostics") String diagnostics,
                       @Param("now") LocalDateTime now);

    /** RUNNING → SUCCESS；必须绑定版本以满足表级 CHECK。 */
    @Update("UPDATE import_runs SET `status` = 'SUCCESS', model_version_id = #{modelVersionId}, "
            + "diagnostics = #{diagnostics}, updated_at = #{now} "
            + "WHERE id = #{id} AND `status` = 'RUNNING'")
    int completeSuccess(@Param("id") long id, @Param("modelVersionId") long modelVersionId,
                        @Param("diagnostics") String diagnostics, @Param("now") LocalDateTime now);

    /** PENDING/RUNNING → FAILED（队列满等“尚未开始就失败”的场景也覆盖）。 */
    @Update("UPDATE import_runs SET `status` = 'FAILED', diagnostics = #{diagnostics}, "
            + "updated_at = #{now} WHERE id = #{id} AND `status` IN ('PENDING','RUNNING')")
    int completeFailure(@Param("id") long id, @Param("diagnostics") String diagnostics,
                        @Param("now") LocalDateTime now);

    /** 启动补偿：只处理超过阈值未更新的任务，不会误杀其它实例正在执行的长任务。 */
    @Update("UPDATE import_runs SET `status` = 'FAILED', diagnostics = #{diagnostics}, "
            + "updated_at = #{now} WHERE `status` IN ('PENDING','RUNNING') "
            + "AND updated_at < #{staleBefore}")
    int failStale(@Param("staleBefore") LocalDateTime staleBefore,
                  @Param("now") LocalDateTime now,
                  @Param("diagnostics") String diagnostics);
}
