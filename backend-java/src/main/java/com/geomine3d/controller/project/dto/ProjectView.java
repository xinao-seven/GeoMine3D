package com.geomine3d.controller.project.dto;

import com.geomine3d.service.project.Project;

import java.time.Instant;

/** 项目视图。ID 用十进制字符串，时间用 UTC ISO-8601。 */
public record ProjectView(
        String id,
        String name,
        String description,
        String crsKey,
        String activeVersionId,
        long revision,
        Instant updatedAt,
        Instant archivedAt
) {
    public static ProjectView from(Project project) {
        return new ProjectView(
                Long.toString(project.id()),
                project.name(),
                project.description(),
                project.crsKey(),
                project.activeVersionId() == null ? null : Long.toString(project.activeVersionId()),
                project.revision(),
                project.updatedAt(),
                project.archivedAt());
    }
}
