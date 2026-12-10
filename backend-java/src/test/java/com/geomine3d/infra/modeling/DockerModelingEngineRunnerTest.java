package com.geomine3d.infra.modeling;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.domain.modeling.engine.EngineProgressListener;
import com.geomine3d.domain.modeling.engine.EngineRunRequest;
import com.geomine3d.domain.modeling.engine.EngineRunResult;
import com.geomine3d.domain.modeling.engine.ImageIdentity;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 进程级执行器单测：用假进程覆盖成功、非零退出、超时与启动失败。
 * 不依赖本机 Docker，也不真正启动容器。
 */
class DockerModelingEngineRunnerTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @TempDir
    Path temp;

    @Test
    void streamsProgressAndReadsResultFiles() throws Exception {
        Path out = temp.resolve("out");
        writeResult(out, true, null);
        String stdout = "论文普通日志\n"
                + "[progress] {\"stage\": \"PREPARING_INPUT\", \"percent\": 5, \"message\": \"准备\"}\n"
                + "[progress] {\"stage\": \"MODELING\", \"percent\": 50.0, \"message\": \"建模\"}\n";
        List<String> progress = new ArrayList<>();
        DockerModelingEngineRunner runner = runner(
                command -> new FakeProcess(stdout, "pipeline stderr", 0, false),
                name -> {
                });

        EngineRunResult result = runner.run(request(Duration.ofSeconds(5)),
                (stage, percent, message) -> progress.add(stage + ":" + percent));

        assertThat(result.ok()).isTrue();
        assertThat(result.exitCode()).isZero();
        assertThat(result.image().imageId()).isEqualTo("sha256:fake");
        assertThat(result.image().repoDigests()).containsExactly("repo@sha256:fake");
        assertThat(progress).containsExactly("PREPARING_INPUT:5.0", "MODELING:50.0");
        assertThat(result.stdoutTail()).contains("论文普通日志");
        assertThat(result.stderrTail()).contains("pipeline stderr");
        assertThat(Files.isRegularFile(temp.resolve("logs/engine-stdout.log"))).isTrue();
        assertThat(Files.isRegularFile(temp.resolve("logs/engine-stderr.log"))).isTrue();
    }

    @Test
    void returnsNonZeroExitAndFailurePayload() throws Exception {
        Path out = temp.resolve("out");
        writeResult(out, false, "PIPELINE_FAILED");
        DockerModelingEngineRunner runner = runner(
                command -> new FakeProcess("", "traceback", 4, false), name -> {
                });

        EngineRunResult result = runner.run(request(Duration.ofSeconds(5)),
                EngineProgressListener.NOOP);

        assertThat(result.ok()).isFalse();
        assertThat(result.exitCode()).isEqualTo(4);
        assertThat(result.result().get("code")).isEqualTo("PIPELINE_FAILED");
        assertThat(result.stderrTail()).contains("traceback");
    }

    @Test
    void killsContainerWhenTimeout() {
        AtomicReference<String> killed = new AtomicReference<>();
        DockerModelingEngineRunner runner = runner(
                command -> new FakeProcess("", "", 0, true), killed::set);

        EngineRunResult result = runner.run(request(Duration.ofMillis(80)),
                EngineProgressListener.NOOP);

        assertThat(result.timedOut()).isTrue();
        assertThat(result.exitCode()).isEqualTo(-1);
        assertThat(killed.get()).isEqualTo("geomine3d-modeling-42");
    }

    @Test
    void reportsStartFailureWithoutThrowing() {
        DockerModelingEngineRunner runner = runner(command -> {
            throw new IOException("docker not found");
        }, name -> {
        });

        EngineRunResult result = runner.run(request(Duration.ofSeconds(1)),
                EngineProgressListener.NOOP);

        assertThat(result.ok()).isFalse();
        assertThat(result.exitCode()).isEqualTo(-2);
        assertThat(result.stderrTail()).contains("无法启动 docker");
    }

    // ------------------------------------------------------------------

    private DockerModelingEngineRunner runner(ProcessStarter starter, ContainerKiller killer) {
        return new DockerModelingEngineRunner("docker", objectMapper, starter,
                image -> new ImageIdentity(image, "sha256:fake", List.of("repo@sha256:fake")),
                killer, new EngineProgressParser(objectMapper));
    }

    private EngineRunRequest request(Duration timeout) {
        return new EngineRunRequest(42, "测试", "geomine3d/modeling-engine:0.1.0",
                temp.resolve("task"), temp.resolve("out"), timeout, "2", "4g", 256, "none");
    }

    private void writeResult(Path out, boolean ok, String code) throws IOException {
        Path engine = out.resolve("engine");
        Files.createDirectories(engine);
        ObjectNode result = objectMapper.createObjectNode();
        result.put("ok", ok);
        if (code != null) {
            result.put("code", code);
            result.put("message", "模拟失败");
        }
        result.put("durationSeconds", 1.5d);
        Files.write(engine.resolve("result.json"), objectMapper.writeValueAsBytes(result));
        ObjectNode manifest = objectMapper.createObjectNode();
        manifest.put("engineVersion", "0.1.0");
        Files.write(engine.resolve("manifest.json"), objectMapper.writeValueAsBytes(manifest));
    }

    /** 最小假进程：可控 stdout/stderr、退出码与“永不退出”分支。 */
    private static final class FakeProcess extends Process {
        private final ByteArrayInputStream stdout;
        private final ByteArrayInputStream stderr;
        private final int exitCode;
        private final boolean hang;
        private volatile boolean destroyed;
        private volatile boolean finished;

        private FakeProcess(String stdout, String stderr, int exitCode, boolean hang) {
            this.stdout = new ByteArrayInputStream(stdout.getBytes(StandardCharsets.UTF_8));
            this.stderr = new ByteArrayInputStream(stderr.getBytes(StandardCharsets.UTF_8));
            this.exitCode = exitCode;
            this.hang = hang;
        }

        @Override
        public OutputStream getOutputStream() {
            return OutputStream.nullOutputStream();
        }

        @Override
        public InputStream getInputStream() {
            return stdout;
        }

        @Override
        public InputStream getErrorStream() {
            return stderr;
        }

        @Override
        public int waitFor() {
            finished = true;
            return exitCode;
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            if (!hang) {
                Thread.sleep(10L);
                finished = true;
                return true;
            }
            long deadline = System.nanoTime() + unit.toNanos(timeout);
            while (!destroyed && System.nanoTime() < deadline) {
                Thread.sleep(5L);
            }
            if (destroyed) {
                finished = true;
                return true;
            }
            finished = true;
            return false;
        }

        @Override
        public int exitValue() {
            if (!finished) {
                throw new IllegalThreadStateException("still running");
            }
            return exitCode;
        }

        @Override
        public void destroy() {
            destroyed = true;
            finished = true;
        }

        @Override
        public Process destroyForcibly() {
            destroy();
            return this;
        }

        @Override
        public boolean isAlive() {
            return !finished;
        }
    }
}
