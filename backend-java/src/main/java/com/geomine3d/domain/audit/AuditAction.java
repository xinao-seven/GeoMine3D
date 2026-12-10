package com.geomine3d.domain.audit;

/** 需要审计的动作名（{@code audit_events.action}，长度 ≤48）。 */
public final class AuditAction {

    public static final String PACKAGE_IMPORT = "PACKAGE_IMPORT";
    public static final String VERSION_PUBLISH = "VERSION_PUBLISH";
    public static final String VERSION_ROLLBACK = "VERSION_ROLLBACK";
    /** M03：建模任务提交（双表已校验并登记 PENDING）。 */
    public static final String MODELING_TASK_SUBMIT = "MODELING_TASK_SUBMIT";
    /** M03：建模任务终态（成功/失败）；detail 中带 versionId/importRunId 或 errorCode。 */
    public static final String MODELING_TASK_FINISHED = "MODELING_TASK_FINISHED";
    /** M03：基于失败任务开启新尝试。 */
    public static final String MODELING_TASK_RETRY = "MODELING_TASK_RETRY";

    private AuditAction() {
    }
}
