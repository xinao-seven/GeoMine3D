package com.geomine3d.infra.modeling;

import com.geomine3d.domain.modeling.engine.ImageIdentity;

/** 镜像身份查询端口：优先返回 repo digest，本地构建镜像则退回镜像 ID。 */
@FunctionalInterface
public interface DockerImageInspector {

    ImageIdentity inspect(String image);
}
