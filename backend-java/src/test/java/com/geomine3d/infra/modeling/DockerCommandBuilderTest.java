package com.geomine3d.infra.modeling;

import com.geomine3d.domain.modeling.engine.EngineRunRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** docker run 命令形状：参数顺序、挂载与固定入口参数。 */
class DockerCommandBuilderTest {

    @TempDir
    Path temp;

    @Test
    void buildsRunCommandWithReadOnlyTaskAndWritableOutMount() {
        EngineRunRequest request = request(temp.resolve("task"), temp.resolve("out"));
        List<String> command = DockerCommandBuilder.build("docker", request);

        assertThat(command).containsSubsequence(
                "docker", "run", "--rm", "--name", "geomine3d-modeling-42");
        assertThat(command).contains("--label", "geomine3d.task=42");
        assertThat(command).contains("--cpus", "2");
        assertThat(command).contains("--memory", "4g");
        assertThat(command).contains("--pids-limit", "256");
        assertThat(command).contains("--network", "none");
        assertThat(command).contains("-v",
                request.taskDir().toAbsolutePath().normalize() + ":/task:ro");
        assertThat(command).contains("-v",
                request.outDir().toAbsolutePath().normalize() + ":/out");
        assertThat(command).containsSubsequence(
                "geomine3d/modeling-engine:0.1.0",
                "--input", "/task",
                "--params", "/task/params.json",
                "--out", "/out",
                "--result-json", "/out/engine/result.json");
    }

    @Test
    void rejectsBlankRequiredFields() {
        EngineRunRequest request = new EngineRunRequest(42, "label", " ",
                temp.resolve("task"), temp.resolve("out"), Duration.ofMinutes(1),
                "2", "4g", 256, "none");
        assertThatThrownBy(() -> DockerCommandBuilder.build("docker", request))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("image");
    }

    private static EngineRunRequest request(Path task, Path out) {
        return new EngineRunRequest(42, "测试", "geomine3d/modeling-engine:0.1.0",
                task, out, Duration.ofMinutes(30), "2", "4g", 256, "none");
    }
}
