package com.geomine3d.packageimport;

import com.geomine3d.domain.identity.AppUser;
import com.geomine3d.domain.packageimport.PackageImportResult;
import com.geomine3d.domain.packageimport.PackageImportService;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.port.UserRepository;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import com.geomine3d.support.ByteArrayPendingUpload;
import com.geomine3d.support.MySqlTestContainer;
import com.geomine3d.support.PackageFixtures;
import com.geomine3d.support.PackageFixtures.SyntheticPackage;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 并发同包导入：两个线程同时导入同一交付包。
 *
 * <p>该测试**不加 @Transactional**，让服务自己提交/回滚事务，从而真实验证
 * {@code (project_id, package_manifest_sha256, borehole_snapshot_sha256)} 唯一约束
 * 和失败方回滚后复用既有版本的行为。</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class PackageImportConcurrencyTest {

    @Autowired
    private PackageImportService packageImportService;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @DynamicPropertySource
    static void mysqlProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MySqlTestContainer.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", MySqlTestContainer.INSTANCE::getUsername);
        registry.add("spring.datasource.password", MySqlTestContainer.INSTANCE::getPassword);
    }

    @Test
    void concurrentSamePackageYieldsOneVersionAndOneReuse() throws Exception {
        AppUser admin = userRepository.findByUsername("admin").orElseThrow();
        Project project = projectService.create("import-concurrency", "并发导入测试",
                "Gauss-Kruger");

        SyntheticPackage pkg = PackageFixtures.twoLayers("concurrency");
        List<PackageUpload> uploads = new ArrayList<>();
        pkg.files().forEach((path, bytes) ->
                uploads.add(new PackageUpload(path, new ByteArrayPendingUpload(bytes, path))));

        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<PackageImportResult>> futures = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                futures.add(pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return packageImportService.importPackage(project.id(), "并发导入",
                            uploads, null, null, admin.id());
                }));
            }
            start.countDown();

            List<PackageImportResult> results = new ArrayList<>();
            for (Future<PackageImportResult> future : futures) {
                results.add(future.get(60, TimeUnit.SECONDS));
            }

            long versionId = results.get(0).version().id();
            assertThat(results).allSatisfy(result ->
                    assertThat(result.version().id()).isEqualTo(versionId));
            // 一方新建、另一方必须复用；不允许出现两个版本
            assertThat(results.stream().filter(PackageImportResult::reused).count())
                    .isEqualTo(1);
            assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?",
                    project.id())).isEqualTo(1);
            assertThat(count("SELECT COUNT(*) FROM model_assets WHERE model_version_id = ?",
                    versionId)).isEqualTo(2);
            assertThat(count("SELECT COUNT(*) FROM import_runs WHERE project_id = ? AND `status` = 'SUCCESS'",
                    project.id())).isEqualTo(2);
        } finally {
            pool.shutdownNow();
        }
    }

    private long count(String sql, Object... args) {
        Long value = jdbcTemplate.queryForObject(sql, Long.class, args);
        return value == null ? 0 : value;
    }
}
