package com.geomine3d.task;

import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.modeling.ModelingParameters;
import com.geomine3d.domain.modeling.ModelingTask;
import com.geomine3d.domain.modeling.ModelingTaskCreate;
import com.geomine3d.domain.modeling.ModelingTaskDiagnostics;
import com.geomine3d.domain.modeling.ModelingTaskStatus;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.domain.port.ModelingTaskRepository;
import com.geomine3d.domain.port.UserRepository;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import com.geomine3d.support.MySqlTestContainer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * M03 任务状态机与 CAS 认领（真实 MySQL，无测试事务）。
 *
 * <p>验证：并发认领只有一个赢家、进度单调不回退、终态不可覆盖、进行中
 * 去重键唯一且终态清空、启动补偿只处理超时任务。</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class ModelingTaskStateTest {

    @Autowired
    private ModelingTaskRepository tasks;

    @Autowired
    private ImportRunRepository importRuns;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private VersionService versionService;

    @Autowired
    private UserRepository userRepository;

    @DynamicPropertySource
    static void mysqlProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MySqlTestContainer.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", MySqlTestContainer.INSTANCE::getUsername);
        registry.add("spring.datasource.password", MySqlTestContainer.INSTANCE::getPassword);
    }

    @Test
    void concurrentClaimHasExactlyOneWinner() throws Exception {
        ModelingTask task = newTask("cas");
        int contenders = 8;
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(contenders);
        try {
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < contenders; i++) {
                futures.add(pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return tasks.claimPending(task.id(), Instant.now());
                }));
            }
            start.countDown();
            int wins = 0;
            for (Future<Boolean> future : futures) {
                if (future.get(20, TimeUnit.SECONDS)) {
                    wins++;
                }
            }
            assertThat(wins).as("CAS 认领成功者数量").isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
        assertThat(tasks.findById(task.id()).orElseThrow().status())
                .isEqualTo(ModelingTaskStatus.RUNNING);
        assertThat(tasks.claimPending(task.id(), Instant.now())).isFalse();
    }

    @Test
    void progressIsMonotonicAndTerminalStateCannotBeOverwritten() {
        ModelingTask task = newTask("progress");
        assertThat(tasks.claimPending(task.id(), Instant.now())).isTrue();
        tasks.updateProgress(task.id(), 5, "PREPARING_INPUT", "准备", Instant.now());
        tasks.updateProgress(task.id(), 50, "MODELING", "建模", Instant.now());
        tasks.updateProgress(task.id(), 20, "PREPARING_INPUT", "迟到进度", Instant.now());

        ModelingTask running = tasks.findById(task.id()).orElseThrow();
        assertThat(running.status()).isEqualTo(ModelingTaskStatus.RUNNING);
        assertThat(running.progress()).isEqualTo(50);
        assertThat(running.stage()).isEqualTo("MODELING");

        AppUser admin = admin();
        ModelVersion version = versionService.createDraft(task.projectId(), "v1", admin.id());
        var importRun = importRuns.insertSuccess(task.projectId(), version.id(), admin.id(),
                "trace-import", List.of(), Instant.now());

        ModelingTask succeeded = tasks.completeSuccess(task.id(), version.id(), importRun.id(),
                java.util.Map.of("imageId", "sha256:fake"), "log", Instant.now());
        assertThat(succeeded.status()).isEqualTo(ModelingTaskStatus.SUCCEEDED);
        assertThat(succeeded.progress()).isEqualTo(100);
        assertThat(succeeded.dedupeKey()).isNull();
        assertThat(succeeded.engineProfile()).containsEntry("imageId", "sha256:fake");

        // 终态之后进度/失败写入都不能生效
        tasks.updateProgress(task.id(), 10, "MODELING", "迟到", Instant.now());
        tasks.completeFailure(task.id(), "MODELING_ENGINE_FAILED", "late", null, null,
                Instant.now());
        ModelingTask after = tasks.findById(task.id()).orElseThrow();
        assertThat(after.status()).isEqualTo(ModelingTaskStatus.SUCCEEDED);
        assertThat(after.progress()).isEqualTo(100);
    }

    @Test
    void dedupeKeyUniqueOnlyWhileActiveAndClearedOnFailure() {
        String dedupe = "dedupe-" + UUID.randomUUID();
        ModelingTask first = newTask("dedupe", dedupe);
        // 同一个 dedupe_key 在 PENDING 时不能重复插入（数据库唯一索引兜底并发提交）
        assertThatThrownBy(() -> newTask("dedupe", dedupe))
                .isInstanceOf(DuplicateKeyException.class);

        ModelingTask failed = tasks.completeFailure(first.id(), "MODELING_ENGINE_FAILED",
                "引擎失败", ModelingTaskDiagnostics.empty(), "log", Instant.now());
        assertThat(failed.status()).isEqualTo(ModelingTaskStatus.FAILED);
        assertThat(failed.retryable()).isTrue();
        assertThat(failed.dedupeKey()).isNull();

        // 终态清空去重键后，同输入可以重新提交
        ModelingTask again = newTask("dedupe", dedupe);
        assertThat(again.id()).isNotEqualTo(first.id());
    }

    @Test
    void staleRecoveryFailsOldTasksButLeavesFreshOnes() {
        Instant now = Instant.now();
        ModelingTask stale = newTaskAt("stale", now.minus(Duration.ofHours(2)), null);
        ModelingTask fresh = newTaskAt("fresh", now, null);

        int recovered = tasks.failStale(now.minus(Duration.ofMinutes(10)), now,
                "MODELING_TASK_INTERRUPTED", "启动补偿");

        assertThat(recovered).isGreaterThanOrEqualTo(1);
        ModelingTask staleAfter = tasks.findById(stale.id()).orElseThrow();
        assertThat(staleAfter.status()).isEqualTo(ModelingTaskStatus.FAILED);
        assertThat(staleAfter.errorCode()).isEqualTo("MODELING_TASK_INTERRUPTED");
        assertThat(tasks.findById(fresh.id()).orElseThrow().status())
                .isEqualTo(ModelingTaskStatus.PENDING);
    }

    @Test
    void latestSucceededByInputIgnoresFailedTasksAndSelf() {
        AppUser admin = admin();
        Project project = project("recover");
        String inputSha = "sha-" + UUID.randomUUID();
        Instant now = Instant.now();

        ModelingTask failed = tasks.insertPending(create(project, admin, "failed", inputSha,
                "dedupe-" + UUID.randomUUID(), now));
        tasks.completeFailure(failed.id(), "MODELING_ENGINE_FAILED", "引擎失败",
                ModelingTaskDiagnostics.empty(), "log", Instant.now());

        ModelingTask succeeded = tasks.insertPending(create(project, admin, "ok", inputSha,
                "dedupe-" + UUID.randomUUID(), now));
        assertThat(tasks.claimPending(succeeded.id(), Instant.now())).isTrue();
        ModelVersion version = versionService.createDraft(project.id(), "v1", admin.id());
        var importRun = importRuns.insertSuccess(project.id(), version.id(), admin.id(),
                "trace-recover", List.of(), Instant.now());
        tasks.completeSuccess(succeeded.id(), version.id(), importRun.id(),
                java.util.Map.of("packageReused", false), "log", Instant.now());

        // 同输入只认成功任务；排除自身后为空；不同输入不匹配
        assertThat(tasks.findLatestSucceededByInputSha(project.id(), inputSha, failed.id()))
                .map(ModelingTask::id).contains(succeeded.id());
        assertThat(tasks.findLatestSucceededByInputSha(project.id(), inputSha, succeeded.id()))
                .isEmpty();
        assertThat(tasks.findLatestSucceededByInputSha(project.id(), "sha-other", failed.id()))
                .isEmpty();
    }

    // ------------------------------------------------------------------

    private ModelingTaskCreate create(Project project, AppUser actor, String label,
                                      String inputSha, String dedupeKey, Instant now) {
        return new ModelingTaskCreate(project.id(), actor.id(), label,
                1, null, null, inputSha, dedupeKey,
                "borehole-csv/v1", "CGCS2000_GK_37", "top_bottom",
                ModelingParameters.defaults(), ModelingTaskDiagnostics.empty(),
                "trace-" + UUID.randomUUID(), now);
    }

    private ModelingTask newTask(String prefix) {
        return newTask(prefix, "dedupe-" + UUID.randomUUID());
    }

    private ModelingTask newTask(String prefix, String dedupeKey) {
        return newTaskAt(prefix, Instant.now(), dedupeKey);
    }

    private ModelingTask newTaskAt(String prefix, Instant now, String dedupeKey) {
        AppUser admin = admin();
        Project project = project(prefix);
        return tasks.insertPending(new ModelingTaskCreate(project.id(), admin.id(), prefix,
                1, null, null, "sha-" + UUID.randomUUID(), dedupeKey,
                "borehole-csv/v1", "CGCS2000_GK_37", "top_bottom",
                ModelingParameters.defaults(), ModelingTaskDiagnostics.empty(),
                "trace-" + UUID.randomUUID(), now));
    }

    private Project project(String prefix) {
        return projectService.create(prefix + "-" + UUID.randomUUID(), "建模", "Gauss-Kruger");
    }

    private AppUser admin() {
        return userRepository.findByUsername("admin").orElseThrow();
    }
}
