package com.geomine3d.controller.version.dto;

import com.geomine3d.service.project.VersionPublication;

import java.time.Instant;

/**
 * 发布/回滚履历视图。
 *
 * <p>{@code projectRevision} 只在发布/回滚响应中给出（操作后的项目修订号）；
 * 列表接口不保存历史修订号，因此该字段为 null。</p>
 */
public record PublicationView(
        String id,
        String projectId,
        String fromVersionId,
        String toVersionId,
        String action,
        String actorId,
        Instant publishedAt,
        Long projectRevision
) {
    public static PublicationView from(VersionPublication publication, Long projectRevision) {
        return new PublicationView(
                Long.toString(publication.id()),
                Long.toString(publication.projectId()),
                publication.fromVersionId() == null
                        ? null : Long.toString(publication.fromVersionId()),
                Long.toString(publication.toVersionId()),
                publication.action().name(),
                Long.toString(publication.actorId()),
                publication.createdAt(),
                projectRevision);
    }
}
