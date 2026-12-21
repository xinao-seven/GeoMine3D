package com.geomine3d.service.audit;

import java.util.List;

/** 需要审计的动作名（{@code audit_events.action}，长度 ≤48）。 */
public final class AuditAction {

    public static final String PACKAGE_IMPORT = "PACKAGE_IMPORT";
    public static final String AUXILIARY_REGISTER = "AUXILIARY_REGISTER";
    /** P4：模拟沉陷场登记（含重放与失败）；detail 带场名、版本、哈希和阶段数。 */
    public static final String SETTLEMENT_FIELD_REGISTER = "SETTLEMENT_FIELD_REGISTER";
    public static final String VERSION_PUBLISH = "VERSION_PUBLISH";
    public static final String VERSION_ROLLBACK = "VERSION_ROLLBACK";
    /** 删除非活动历史版本；detail 记录被删版本 id/label/versionNo 与各依赖清理计数。 */
    public static final String VERSION_DELETE = "VERSION_DELETE";
    /** M03：建模任务提交（双表已校验并登记 PENDING）。 */
    public static final String MODELING_TASK_SUBMIT = "MODELING_TASK_SUBMIT";
    /** M03：建模任务终态（成功/失败）；detail 中带 versionId/importRunId 或 errorCode。 */
    public static final String MODELING_TASK_FINISHED = "MODELING_TASK_FINISHED";
    /** M03：基于失败任务开启新尝试。 */
    public static final String MODELING_TASK_RETRY = "MODELING_TASK_RETRY";

    /**
     * M05：建模任务完整审计链涉及的动作。
     *
     * <p>提交/重试/终态靠 {@code trace_id} 关联；导入同样沿用任务 traceId；
     * 发布/回滚通过 {@code model_version_id} 关联到任务产出的版本。</p>
     */
    public static final List<String> MODELING_TASK_CHAIN = List.of(
            MODELING_TASK_SUBMIT, MODELING_TASK_RETRY, MODELING_TASK_FINISHED,
            PACKAGE_IMPORT, VERSION_PUBLISH, VERSION_ROLLBACK);

    private AuditAction() {
    }
}
