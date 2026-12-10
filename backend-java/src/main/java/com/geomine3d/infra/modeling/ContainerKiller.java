package com.geomine3d.infra.modeling;

/** 超时后强制结束容器（{@code docker rm -f}），避免只杀掉 CLI 留下孤儿容器。 */
@FunctionalInterface
public interface ContainerKiller {

    void kill(String containerName);
}
