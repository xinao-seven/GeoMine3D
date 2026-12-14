package com.geomine3d.domain.model;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.port.FileBlobRepository;
import com.geomine3d.support.AbstractWebTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.ResultActions;

import java.security.MessageDigest;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 不开外层事务，验证竞争请求、提交失败回滚及独立失败审计。仅测试上下文替换三个二进制样本。 */
@Import(AuxiliaryModelApiTest.Samples.class)
class AuxiliaryModelApiTest extends AbstractWebTest {
    private static final byte[] ROAD = {1, 2, 3}, FACE = {4, 5, 6}, ALIGN = {7, 8, 9};
    private static final String ROOT = "/api/v1/projects/";
    private String admin;
    private long project, version;
    private String url;

    @Autowired FileBlobRepository blobs;

    @TestConfiguration
    static class Samples {
        @Bean
        @Primary
        QaEngineeringSource samples() throws Exception {
            return new QaEngineeringSource(part("roadway", ROAD), part("workingFace", FACE), part("alignment", ALIGN));
        }

        static QaEngineeringSource.Fingerprint part(String name, byte[] sample) throws Exception {
            return new QaEngineeringSource.Fingerprint(name, sample.length, BlobKeys.toHex(sha(sample)));
        }
    }

    private static byte[] sha(byte[] bytes) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(bytes);
    }

    @BeforeEach
    void ready() throws Exception {
        admin = adminToken();
        project = createProject(admin, "aux-" + UUID.randomUUID(), "Gauss-Kruger").path("id").asLong();
        version = createVersion(admin, project, "12-04").path("id").asLong();
        url = path(project, version);
        byte[] catalog = BlobKeys.fromHex("0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa");
        byte[] manifest = BlobKeys.fromHex("ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53");
        byte[] snapshot = BlobKeys.fromHex("6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69");
        for (byte[] hash : List.of(catalog, manifest, snapshot)) blobs.insertIfAbsent(hash, 1, Instant.now());
        jdbcTemplate.update("""
                UPDATE model_versions SET state='READY', sealed_at=UTC_TIMESTAMP(),
                coord_x_origin_m=37428072.485, coord_y_origin_m=4300144.085, coord_z_origin_m=1149.658512707515,
                catalog_sha256=?, package_manifest_sha256=?, borehole_snapshot_sha256=? WHERE id=?
                """, catalog, manifest, snapshot, version);
    }

    private String path(long p, long v) {
        return ROOT + p + "/versions/" + v + "/auxiliary-models";
    }

    private ResultActions submit(String path, String token, byte[] alignment) throws Exception {
        return mockMvc.perform(multipart(path)
                .file(filePart("roadway", "roadways.glb", ROAD))
                .file(filePart("workingFace", "working_faces.glb", FACE))
                .file(filePart("alignment", "engineering_alignment.json", alignment))
                .header(HttpHeaders.AUTHORIZATION, bearer(token)));
    }

    private JsonNode register() throws Exception {
        return json(submit(url, admin, ALIGN).andExpect(status().isOk()).andReturn()).path("data");
    }

    private JsonNode events() throws Exception {
        return getJson(ROOT + project + "/audit-events?action=AUXILIARY_REGISTER", admin).path("data");
    }

    @Test
    void editorAndViewerCanReadButCannotRegister() throws Exception {
        mockMvc.perform(get(url)).andExpect(status().isUnauthorized());
        var rows = register();
        assertThat(rows.size()).isEqualTo(2);
        assertThat(rows.get(0).path("kind").asText()).isEqualTo("roadway");
        assertThat(rows.get(1).path("kind").asText()).isEqualTo("workingFace");
        assertThat(rows.get(0).path("shiftM").asDouble()).isEqualTo(0.321506);
        assertThat(rows.get(0).path("shiftApplied").asBoolean()).isTrue();
        assertThat(rows.get(0).path("alignmentSha256").asText()).isEqualTo(BlobKeys.toHex(sha(ALIGN)));
        String file = url + "/" + rows.get(1).path("id").asText() + "/file";
        String tag = "\"" + BlobKeys.toHex(sha(FACE)) + "\"";
        mockMvc.perform(get(file).header("If-None-Match", tag)).andExpect(status().isUnauthorized());
        for (String role : List.of("EDITOR", "VIEWER")) {
            String name = "aux-" + UUID.randomUUID();
            createUser(admin, name, "Aux12345!", role);
            String token = login(name, "Aux12345!");
            submit(url, token, ALIGN).andExpect(status().isForbidden());
            assertThat(getJson(url, token).path("data")).isEqualTo(rows);
            byte[] downloaded = mockMvc.perform(get(file).header("Authorization", bearer(token)))
                    .andExpect(status().isOk()).andExpect(header().string("ETag", tag))
                    .andReturn().getResponse().getContentAsByteArray();
            assertThat(downloaded).isEqualTo(FACE);
            mockMvc.perform(get(file).header("Authorization", bearer(token)).header("If-None-Match", tag))
                    .andExpect(status().isNotModified());
        }
        assertThat(blobs.countReferences(sha(FACE))).isPositive();
        assertThat(blobs.countReferences(sha(ALIGN))).isGreaterThanOrEqualTo(2);
        assertThat(count("SELECT COUNT(*) FROM model_assets WHERE model_version_id=?", version)).isZero();
    }

    @Test
    void rejectsBadAlignmentBeforeAndAfterSuccess() throws Exception {
        byte[] tampered = {7, 8, 0};
        submit(url, admin, tampered).andExpect(status().isUnprocessableEntity());
        assertThat(getJson(url, admin).path("data").size()).isZero();
        JsonNode saved = register();
        submit(url, admin, tampered).andExpect(status().isUnprocessableEntity());
        assertThat(getJson(url, admin).path("data")).isEqualTo(saved);
        assertThat(events().get(0).path("result").asText()).isEqualTo("FAILED");
    }

    @Test
    void scopedToProjectAndVersionEvenWithMatchingEtag() throws Exception {
        JsonNode saved = register();
        String file = "/" + saved.get(0).path("id").asText() + "/file";
        long otherProject = createProject(admin, "other", "GK37").path("id").asLong();
        long draft = createVersion(admin, project, "draft").path("id").asLong();
        submit(path(otherProject, version), admin, ALIGN).andExpect(status().isNotFound());
        submit(path(project, draft), admin, ALIGN).andExpect(status().isConflict());
        for (String wrong : List.of(path(otherProject, version), path(project, draft))) {
            mockMvc.perform(get(wrong + file).header("Authorization", bearer(admin)).header("If-None-Match", "*"))
                    .andExpect(status().isNotFound());
        }
    }

    @Test
    void archivePreservesExistingListButStopsWrites() throws Exception {
        JsonNode existing = register();
        jdbcTemplate.update("UPDATE projects SET archived_at=UTC_TIMESTAMP() WHERE id=?", project);
        submit(url, admin, ALIGN).andExpect(status().isConflict());
        assertThat(getJson(url, admin).path("data")).isEqualTo(existing);
    }

    @Test
    void rejectsUnrelatedReadyVersion() throws Exception {
        jdbcTemplate.update("UPDATE model_versions SET borehole_snapshot_sha256=catalog_sha256 WHERE id=?", version);
        submit(url, admin, ALIGN).andExpect(status().isConflict());
        assertThat(getJson(url, admin).path("data").size()).isZero();
    }

    @Test
    void concurrentReplayKeepsOriginalRowsAndAuditsBothRequests() throws Exception {
        CountDownLatch start = new CountDownLatch(1);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> { start.await(); return register(); });
            var second = pool.submit(() -> { start.await(); return register(); });
            start.countDown();
            assertThat(first.get(20, TimeUnit.SECONDS)).isEqualTo(second.get(20, TimeUnit.SECONDS));
            JsonNode log = events();
            assertThat(log.size()).isEqualTo(2);
            assertThat(log.get(1).path("detail").path("before").size()).isZero();
            JsonNode replay = log.get(0).path("detail");
            assertThat(replay.path("reused").asBoolean()).isTrue();
            assertThat(replay.path("before")).isEqualTo(replay.path("after"));
            assertThat(replay.path("after").size()).isEqualTo(2);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void secondInsertConflictRollsBackFirstAndSuccessAudit() throws Exception {
        // 限定到本测试版本，令第二条与第一条违反唯一键。
        jdbcTemplate.execute("CREATE UNIQUE INDEX aux_test_collision ON auxiliary_models "
                + "((IF(model_version_id=" + version + ", 1, NULL)))");
        try {
            submit(url, admin, ALIGN).andExpect(status().isConflict());
            assertThat(getJson(url, admin).path("data").size()).isZero();
            assertThat(events().size()).isEqualTo(1);
            assertThat(events().get(0).path("result").asText()).isEqualTo("FAILED");
        } finally {
            jdbcTemplate.execute("DROP INDEX aux_test_collision ON auxiliary_models");
        }
        assertThat(register().size()).isEqualTo(2);
    }
}
