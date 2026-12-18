package com.geomine3d.service.project;

import java.time.Instant;

/**
 * 项目。{@code revision} 是乐观并发修订号：项目元数据修改、归档、创建版本都会自增；
 * {@code activeVersionId} 只在发布/回滚时移动（W2-02）。
 */
public record Project(
        long id,
        String name,
        String description,
        String crsKey,
        Long activeVersionId,
        long revision,
        Instant archivedAt,
        Instant createdAt,
        Instant updatedAt
) {
    public boolean archived() {
        return archivedAt != null;
    }
}
