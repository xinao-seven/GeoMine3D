package com.geomine3d.infra.modeling;

import java.io.IOException;

/**
 * 进程启动抽象：生产实现是 {@code new ProcessBuilder(command).start()}；
 * 单元测试注入假进程即可覆盖超时、非零退出与进度解析，无需本机 Docker。
 */
@FunctionalInterface
public interface ProcessStarter {

    Process start(java.util.List<String> command) throws IOException;
}
