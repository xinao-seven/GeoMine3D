package com.geomine3d.engine;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.service.modeling.engine.EngineProgressListener;
import com.geomine3d.service.modeling.engine.EngineRunRequest;
import com.geomine3d.service.modeling.engine.EngineRunResult;
import com.geomine3d.service.modeling.engine.ImageIdentity;
import com.geomine3d.service.modeling.engine.ModelingEngineRunner;
import com.geomine3d.config.AppProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * Docker 建模引擎执行器（M03）。
 *
 * <p>调用形状：</p>
 * <pre>
 * docker run --rm --name geomine3d-modeling-&lt;id&gt;
 *   --cpus/--memory/--pids-limit/--network none
 *   -v &lt;task&gt;:/task:ro -v &lt;out&gt;:/out
 *   geomine3d/modeling-engine:0.1.0
 *   --input /task --params /task/params.json --out /out --result-json /out/engine/result.json
 * </pre>
 *
 * <p>stdout 逐行解析 {@code [progress]} 协议；stderr 与 stdout 分别落盘并保留尾部
 * 供任务详情排错。超时后先 {@code docker rm -f} 再 destroy CLI，确保容器不会成为
 * 孤儿进程。</p>
 */
@Component
@ConditionalOnProperty(name = "app.modeling.engine.enabled", havingValue = "true",
        matchIfMissing = true)
public class DockerModelingEngineRunner implements ModelingEngineRunner {

    private static final Logger log = LoggerFactory.getLogger(DockerModelingEngineRunner.class);
    private static final int TAIL_BYTES = 64 * 1024;
    private static final long MAX_RESULT_BYTES = 8L * 1024 * 1024;
    private static final Duration DEFAULT_TIMEOUT = Duration.ofMinutes(30);

    private final String dockerExecutable;
    private final ObjectMapper objectMapper;
    private final ProcessStarter processStarter;
    private final DockerImageInspector imageInspector;
    private final ContainerKiller containerKiller;
    private final EngineProgressParser progressParser;

    @Autowired
    public DockerModelingEngineRunner(AppProperties properties, ObjectMapper objectMapper) {
        this(dockerExecutable(properties), objectMapper,
                command -> new ProcessBuilder(command).start());
    }

    DockerModelingEngineRunner(String dockerExecutable, ObjectMapper objectMapper,
                               ProcessStarter processStarter) {
        this(dockerExecutable, objectMapper, processStarter,
                new DockerCliImageInspector(dockerExecutable, processStarter, objectMapper),
                new DockerCliContainerKiller(dockerExecutable, processStarter),
                new EngineProgressParser(objectMapper));
    }

    DockerModelingEngineRunner(String dockerExecutable, ObjectMapper objectMapper,
                               ProcessStarter processStarter, DockerImageInspector imageInspector,
                               ContainerKiller containerKiller,
                               EngineProgressParser progressParser) {
        this.dockerExecutable = dockerExecutable;
        this.objectMapper = objectMapper;
        this.processStarter = processStarter;
        this.imageInspector = imageInspector;
        this.containerKiller = containerKiller;
        this.progressParser = progressParser;
    }

    @Override
    public EngineRunResult run(EngineRunRequest request, EngineProgressListener listener) {
        long started = System.nanoTime();
        EngineProgressListener sink = listener == null ? EngineProgressListener.NOOP : listener;
        ImageIdentity image = inspectSafely(request.image());
        Path outDir = request.outDir().toAbsolutePath().normalize();
        Path logsDir = outDir.getParent() == null
                ? outDir.resolveSibling("logs") : outDir.getParent().resolve("logs");
        Path stdoutFile = logsDir.resolve("engine-stdout.log");
        Path stderrFile = logsDir.resolve("engine-stderr.log");
        try {
            Files.createDirectories(outDir);
            Files.createDirectories(logsDir);
        } catch (IOException e) {
            return failure(started, -2, "无法创建引擎工作目录：" + e.getMessage(), image);
        }

        List<String> command;
        try {
            command = DockerCommandBuilder.build(dockerExecutable, request);
        } catch (RuntimeException e) {
            return failure(started, -2, "引擎命令构造失败：" + e.getMessage(), image);
        }

        Process process;
        try {
            process = processStarter.start(command);
        } catch (IOException e) {
            log.warn("建模任务 {} 无法启动 docker：{}", request.taskId(), e.getClass().getSimpleName());
            return failure(started, -2, "无法启动 docker：" + e.getMessage(), image);
        }

        TailBuffer stdoutTail = new TailBuffer(TAIL_BYTES);
        TailBuffer stderrTail = new TailBuffer(TAIL_BYTES);
        Thread outReader = pumpThread("modeling-stdout-" + request.taskId(),
                process.getInputStream(), stdoutFile, stdoutTail, true, sink);
        Thread errReader = pumpThread("modeling-stderr-" + request.taskId(),
                process.getErrorStream(), stderrFile, stderrTail, false, sink);

        boolean timedOut = false;
        boolean finished;
        Duration timeout = request.timeout() == null ? DEFAULT_TIMEOUT : request.timeout();
        try {
            finished = process.waitFor(Math.max(1L, timeout.toMillis()), TimeUnit.MILLISECONDS);
            if (!finished) {
                timedOut = true;
                log.warn("建模任务 {} 超过 {} 未完成，强制结束容器", request.taskId(), timeout);
                containerKiller.kill(DockerCommandBuilder.containerName(request.taskId()));
                process.destroyForcibly();
                process.waitFor(10, TimeUnit.SECONDS);
            }
            outReader.join(10_000L);
            errReader.join(10_000L);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            containerKiller.kill(DockerCommandBuilder.containerName(request.taskId()));
            process.destroyForcibly();
            return new EngineRunResult(-1, true, elapsedMillis(started),
                    stdoutTail.text(), stderrTail.text(), Map.of(), Map.of(), image);
        }

        int exitCode = timedOut ? -1 : exitCode(process);
        Map<String, Object> result = readJson(outDir.resolve("engine/result.json"));
        Map<String, Object> manifest = readJson(outDir.resolve("engine/manifest.json"));
        return new EngineRunResult(exitCode, timedOut, elapsedMillis(started),
                stdoutTail.text(), stderrTail.text(), result, manifest, image);
    }

    // ------------------------------------------------------------------

    private Thread pumpThread(String name, InputStream stream, Path file, TailBuffer tail,
                              boolean protocol, EngineProgressListener listener) {
        Thread thread = new Thread(() -> pump(stream, file, tail, protocol, listener), name);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private void pump(InputStream stream, Path file, TailBuffer tail, boolean protocol,
                      EngineProgressListener listener) {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(stream, StandardCharsets.UTF_8));
             BufferedWriter writer = Files.newBufferedWriter(file, StandardCharsets.UTF_8)) {
            String line;
            while ((line = reader.readLine()) != null) {
                writer.write(line);
                writer.newLine();
                writer.flush();
                tail.append(line).append("\n");
                if (protocol) {
                    progressParser.parse(line).ifPresent(progress -> {
                        try {
                            listener.onProgress(progress.stage(), progress.percent(),
                                    progress.message());
                        } catch (RuntimeException e) {
                            // 进度写库失败不能中断 stdout 读取；终态仍由退出码决定
                            log.debug("建模进度回调失败：{}", e.getMessage());
                        }
                    });
                }
            }
        } catch (IOException e) {
            // 进程被强制结束时流会关闭，属于预期路径
            log.debug("读取引擎输出结束：{}", e.getMessage());
        }
    }

    private ImageIdentity inspectSafely(String image) {
        try {
            return imageInspector.inspect(image);
        } catch (RuntimeException e) {
            return ImageIdentity.unavailable(image);
        }
    }

    private Map<String, Object> readJson(Path path) {
        try {
            if (!Files.isRegularFile(path) || Files.size(path) == 0
                    || Files.size(path) > MAX_RESULT_BYTES) {
                return Map.of();
            }
            return objectMapper.readValue(Files.readAllBytes(path),
                    new TypeReference<LinkedHashMap<String, Object>>() {
                    });
        } catch (Exception e) {
            log.debug("解析引擎结果文件失败 {}：{}", path, e.getMessage());
            return Map.of();
        }
    }

    private static int exitCode(Process process) {
        try {
            return process.exitValue();
        } catch (IllegalThreadStateException e) {
            return -1;
        }
    }

    private static long elapsedMillis(long startedNanos) {
        return (System.nanoTime() - startedNanos) / 1_000_000L;
    }

    private static EngineRunResult failure(long startedNanos, int exitCode, String message,
                                           ImageIdentity image) {
        return new EngineRunResult(exitCode, false, elapsedMillis(startedNanos),
                "", message, Map.of(), Map.of(), image);
    }

    private static String dockerExecutable(AppProperties properties) {
        AppProperties.ModelingSettings modeling = properties == null ? null : properties.modeling();
        AppProperties.EngineSettings engine = modeling == null ? null : modeling.engine();
        String value = engine == null ? null : engine.dockerExecutable();
        return value == null || value.isBlank() ? "docker" : value;
    }

    /** 有界尾部缓冲：只保留最后 {@code maxChars} 个字符，避免日志占满堆内存。 */
    private static final class TailBuffer {
        private final int maxChars;
        private final StringBuilder builder = new StringBuilder();

        private TailBuffer(int maxBytes) {
            // UTF-8 中文最多 3 字节/字符；按字节上限保守换算为字符数
            this.maxChars = Math.max(1024, maxBytes / 3);
        }

        synchronized TailBuffer append(String text) {
            builder.append(text);
            if (builder.length() > maxChars) {
                builder.delete(0, builder.length() - maxChars);
            }
            return this;
        }

        synchronized String text() {
            return builder.toString();
        }
    }
}
