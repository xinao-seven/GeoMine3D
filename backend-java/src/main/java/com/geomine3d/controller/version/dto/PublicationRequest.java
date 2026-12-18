package com.geomine3d.controller.version.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 发布/回滚请求：必须携带项目当前修订号，作为乐观并发闸门。
 */
public record PublicationRequest(@NotNull Long expectedRevision) {
}
