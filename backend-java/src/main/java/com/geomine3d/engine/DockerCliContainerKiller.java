package com.geomine3d.engine;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * 超时清理：{@code docker rm -f <name>}。
 *
 * <p>只 destroy ProcessBuilder 启动的 docker CLI 进程不会结束容器；必须显式
 * 删除命名容器，否则 30 分钟级任务超时后会留下继续占用 CPU/内存的孤儿容器。</p>
 */
public class DockerCliContainerKiller implements ContainerKiller {

    private static final Logger log = LoggerFactory.getLogger(DockerCliContainerKiller.class);
    private static final long TIMEOUT_SECONDS = 30L;

    private final String dockerExecutable;
    private final ProcessStarter processStarter;

    public DockerCliContainerKiller(String dockerExecutable, ProcessStarter processStarter) {
        this.dockerExecutable = dockerExecutable;
        this.processStarter = processStarter;
    }

    @Override
    public void kill(String containerName) {
        try {
            Process process = processStarter.start(List.of(
                    dockerExecutable, "rm", "-f", containerName));
            if (!process.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                process.destroyForcibly();
            }
        } catch (IOException e) {
            log.warn("超时清理容器 {} 失败：{}", containerName, e.getClass().getSimpleName());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
