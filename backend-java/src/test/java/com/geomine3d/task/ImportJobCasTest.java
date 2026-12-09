package com.geomine3d.task;

import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.packageimport.ImportRun;
import com.geomine3d.domain.packageimport.ImportStatus;
import com.geomine3d.domain.port.ImportRunRepository;
import com.geomine3d.domain.port.UserRepository;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.domain.project.VersionService;
import com.geomine3d.support.MySqlTestContainer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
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

/**
 * W7-02 任务状态机与 CAS 认领（真实 MySQL，无测试事务）。
 *
 * <p>并发认领会让多个线程同时执行
 * {@code UPDATE import_runs SET status='RUNNING' WHERE id=? AND status='PENDING'}；
 * InnoDB 行锁保证只有一个影响 1 行，其余返回 0。这正是多实例防重复执行的依据。</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class ImportJobCasTest {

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
        ImportRun job = newJob();
        int contenders = 8;
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(contenders);
        try {
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < contenders; i++) {
                futures.add(pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return importRuns.claimPending(job.id(), Instant.now());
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
        assertThat(importRuns.findById(job.id()).orElseThrow().status())
                .isEqualTo(ImportStatus.RUNNING);
        // 已离开 PENDING 的任务不能被再次认领。
        assertThat(importRuns.claimPending(job.id(), Instant.now())).isFalse();
    }

    @Test
    void progressAndTerminalStateArePersisted() {
        AppUser admin = admin();
        Project project = projectService.create(unique("progress"), "进度", "Gauss-Kruger");
        ModelVersion version = versionService.createDraft(project.id(), "v1", admin.id());
        ImportRun job = importRuns.insertPending(project.id(), admin.id(), "trace-progress",
                Instant.now());
        assertThat(job.status()).isEqualTo(ImportStatus.PENDING);
        assertThat(job.progress()).isZero();
        assertThat(job.stage()).isEqualTo("QUEUED");
        assertThat(importRuns.claimPending(job.id(), Instant.now())).isTrue();

        importRuns.updateProgress(job.id(), 45, "VALIDATED", Instant.now());
        ImportRun running = importRuns.findById(job.id()).orElseThrow();
        assertThat(running.status()).isEqualTo(ImportStatus.RUNNING);
        assertThat(running.progress()).isEqualTo(45);
        assertThat(running.stage()).isEqualTo("VALIDATED");

        ImportRun done = importRuns.completeSuccess(job.id(), version.id(),
                List.of("shared_geometry=true"), Instant.now());
        assertThat(done.status()).isEqualTo(ImportStatus.SUCCESS);
        assertThat(done.modelVersionId()).isEqualTo(version.id());
        assertThat(done.progress()).isEqualTo(100);
        assertThat(done.stage()).isEqualTo("SUCCESS");
        assertThat(done.warnings()).containsExactly("shared_geometry=true");
        assertThat(done.terminal()).isTrue();
    }

    @Test
    void failureKeepsLocatableErrorsAndDoesNotOverwriteTerminalState() {
        ImportRun job = newJob();
        assertThat(importRuns.claimPending(job.id(), Instant.now())).isTrue();

        ImportRun failed = importRuns.completeFailure(job.id(), List.of(new FieldIssue(
                "L01", "layers[0].shell_glb.path", "shells/L01_shell.glb", "存在",
                null, "MISSING_FILE")), Instant.now());
        assertThat(failed.status()).isEqualTo(ImportStatus.FAILED);
        assertThat(failed.errors()).hasSize(1);
        assertThat(failed.errors().get(0).reason()).isEqualTo("MISSING_FILE");
        assertThat(failed.stage()).isEqualTo("FAILED");

        // 终态不可回退：再次认领或成功更新都无效。
        assertThat(importRuns.claimPending(job.id(), Instant.now())).isFalse();
        ModelVersion version = versionService.createDraft(job.projectId(), "v1", admin().id());
        ImportRun after = importRuns.completeSuccess(job.id(), version.id(), List.of(), Instant.now());
        assertThat(after.status()).isEqualTo(ImportStatus.FAILED);
    }

    @Test
    void staleRecoveryFailsOldJobsButLeavesFreshOnesRunning() {
        Instant now = Instant.now();
        ImportRun stale = importRuns.insertPending(newJobProjectId(), admin().id(), "trace-stale",
                now.minus(Duration.ofHours(2)));
        ImportRun fresh = importRuns.insertPending(newJobProjectId(), admin().id(), "trace-fresh",
                now);

        int recovered = importRuns.failStale(now.minus(Duration.ofMinutes(10)), now,
                List.of(new FieldIssue(null, "status", null, null, null, "JOB_INTERRUPTED")));

        assertThat(recovered).isGreaterThanOrEqualTo(1);
        ImportRun staleAfter = importRuns.findById(stale.id()).orElseThrow();
        assertThat(staleAfter.status()).isEqualTo(ImportStatus.FAILED);
        assertThat(staleAfter.errors().get(0).reason()).isEqualTo("JOB_INTERRUPTED");
        assertThat(importRuns.findById(fresh.id()).orElseThrow().status())
                .isEqualTo(ImportStatus.PENDING);
    }

    // ------------------------------------------------------------------

    private ImportRun newJob() {
        return importRuns.insertPending(newJobProjectId(), admin().id(),
                "trace-" + UUID.randomUUID(), Instant.now());
    }

    private long newJobProjectId() {
        return projectService.create(unique("cas"), "CAS", "Gauss-Kruger").id();
    }

    private AppUser admin() {
        return userRepository.findByUsername("admin").orElseThrow();
    }

    private static String unique(String prefix) {
        return prefix + "-" + UUID.randomUUID();
    }
}
