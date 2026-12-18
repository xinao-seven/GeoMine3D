package com.geomine3d.service.project;

import java.time.Instant;

/**
 * 发布/回滚履历。与 {@code projects.active_version_id} 的移动在同一事务提交，
 * 因此指针与履历不会出现“移动成功但没记录”或反之。
 *
 * @param fromVersionId 操作前的生效版本；首次发布为 null
 * @param toVersionId   操作后的生效版本
 */
public record VersionPublication(
        long id,
        long projectId,
        Long fromVersionId,
        long toVersionId,
        PublicationAction action,
        long actorId,
        String traceId,
        Instant createdAt
) {
}
