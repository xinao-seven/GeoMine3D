package com.geomine3d.service.preference;

import java.time.Instant;

/**
 * 已持久化的个人视觉参数。
 *
 * <p>{@code revision} 是乐观并发令牌：每次 PUT 成功后自增；前端用
 * {@code If-Match: "<revision>"} 提交修改，过期则返回 409 REVISION_CONFLICT。</p>
 */
public record StoredVisualPreferences(
        long id,
        long projectId,
        long versionId,
        long userId,
        long revision,
        VisualPreferences preferences,
        Instant createdAt,
        Instant updatedAt
) {
}
