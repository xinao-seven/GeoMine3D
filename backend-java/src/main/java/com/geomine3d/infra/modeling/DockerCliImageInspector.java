package com.geomine3d.infra.modeling;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.domain.modeling.engine.ImageIdentity;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * 通过 {@code docker image inspect} 读取镜像 ID 与 repo digest。
 *
 * <p>inspect 失败（镜像不存在、Docker 未启动）不阻断任务：执行阶段会给出更
 * 直接的错误；engineProfile 中 imageId 允许为空。</p>
 */
public class DockerCliImageInspector implements DockerImageInspector {

    private static final long TIMEOUT_SECONDS = 15L;

    private final String dockerExecutable;
    private final ProcessStarter processStarter;
    private final ObjectMapper objectMapper;

    public DockerCliImageInspector(String dockerExecutable, ProcessStarter processStarter,
                                   ObjectMapper objectMapper) {
        this.dockerExecutable = dockerExecutable;
        this.processStarter = processStarter;
        this.objectMapper = objectMapper;
    }

    @Override
    public ImageIdentity inspect(String image) {
        List<String> command = List.of(dockerExecutable, "image", "inspect",
                "--format", "{{.Id}}|{{json .RepoDigests}}", image);
        try {
            Process process = processStarter.start(command);
            byte[] output;
            try (InputStream in = process.getInputStream()) {
                output = in.readAllBytes();
            }
            if (!process.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return ImageIdentity.unavailable(image);
            }
            if (process.exitValue() != 0) {
                return ImageIdentity.unavailable(image);
            }
            String text = new String(output, StandardCharsets.UTF_8).trim();
            int separator = text.indexOf('|');
            String imageId = separator < 0 ? text : text.substring(0, separator).trim();
            List<String> digests = parseDigests(separator < 0 ? "" : text.substring(separator + 1));
            return new ImageIdentity(image,
                    imageId.isBlank() ? null : imageId, digests);
        } catch (IOException e) {
            return ImageIdentity.unavailable(image);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return ImageIdentity.unavailable(image);
        }
    }

    private List<String> parseDigests(String json) {
        if (json == null || json.isBlank()) {
            return List.of();
        }
        try {
            JsonNode node = objectMapper.readTree(json);
            if (node == null || !node.isArray()) {
                return List.of();
            }
            List<String> digests = new ArrayList<>();
            node.forEach(item -> {
                if (item.isTextual() && !item.asText().isBlank()) {
                    digests.add(item.asText());
                }
            });
            return digests;
        } catch (Exception e) {
            return List.of();
        }
    }
}
