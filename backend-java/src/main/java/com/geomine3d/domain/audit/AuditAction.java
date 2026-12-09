package com.geomine3d.domain.audit;

/** 需要审计的动作名（{@code audit_events.action}，长度 ≤48）。 */
public final class AuditAction {

    public static final String PACKAGE_IMPORT = "PACKAGE_IMPORT";
    public static final String VERSION_PUBLISH = "VERSION_PUBLISH";
    public static final String VERSION_ROLLBACK = "VERSION_ROLLBACK";

    private AuditAction() {
    }
}
