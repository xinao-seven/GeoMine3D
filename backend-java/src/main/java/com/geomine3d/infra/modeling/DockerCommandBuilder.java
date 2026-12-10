package com.geomine3d.infra.modeling;

import com.geomine3d.domain.modeling.engine.EngineRunRequest;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * 构造 {@code docker run} 命令（纯函数，便于单测命令形状与参数顺序）。
 *
 * <p>约定：任务目录只读挂载到 {@code /task}，产物目录可写挂载到 {@code /out}；
 * 镜像入口固定接收 {@code --input/--params/--out/--result-json}。
 * 所有参数以单个 argv 传递，不经过 shell，避免路径/参数注入。</p>
 */
public final class DockerCommandBuilder {

    private DockerCommandBuilder() {
    }

    public static String containerName(long taskId) {
        return "geomine3d-modeling-" + taskId;
    }

    public static List<String> build(String dockerExecutable, EngineRunRequest request) {
        String docker = requireText(dockerExecutable, "docker-executable");
        String image = requireText(request.image(), "image");
        Path taskDir = request.taskDir().toAbsolutePath().normalize();
        Path outDir = request.outDir().toAbsolutePath().normalize();

        List<String> command = new ArrayList<>();
        command.add(docker);
        command.add("run");
        command.add("--rm");
        command.add("--name");
        command.add(containerName(request.taskId()));
        command.add("--label");
        command.add("geomine3d.task=" + request.taskId());
        command.add("--cpus");
        command.add(requireText(request.cpus(), "cpus"));
        command.add("--memory");
        command.add(requireText(request.memory(), "memory"));
        command.add("--pids-limit");
        command.add(Integer.toString(Math.max(16, request.pidsLimit())));
        command.add("--network");
        command.add(requireText(request.network(), "network"));
        command.add("-v");
        command.add(taskDir + ":/task:ro");
        command.add("-v");
        command.add(outDir + ":/out");
        command.add(image);
        command.add("--input");
        command.add("/task");
        command.add("--params");
        command.add("/task/params.json");
        command.add("--out");
        command.add("/out");
        command.add("--result-json");
        command.add("/out/engine/result.json");
        return command;
    }

    private static String requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("Docker 命令字段不能为空：" + field);
        }
        return value.trim();
    }
}
