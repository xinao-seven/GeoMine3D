package com.geomine3d.domain.model;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.domain.port.FileBlobRepository;
import com.geomine3d.support.AbstractWebTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.ResultActions;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * P4 沉陷场契约测试：登记、幂等重放、内容哈希 ETag/304、权限、版本归属与剖面采样。
 *
 * <p>数组与 npz 都在测试内合成（3 个顶点、2 个阶段），GLB 本体不参与解析；
 * 版本绑定只核对 {@code model_assets.render_sha256}，因此用字节哈希即可覆盖。</p>
 */
class SettlementFieldApiTest extends AbstractWebTest {

    private static final String ROOT = "/api/v1/projects/";
    private static final String FIELD = "unit_sim_field";
    private static final int VERTICES = 3;

    @Autowired FileBlobRepository blobs;

    private final ObjectMapper mapper = new ObjectMapper();
    private String admin;
    private long project;
    private long version;
    private String url;
    private byte[] catalogSha;
    private byte[] packageManifestSha;
    private byte[] boreholeSnapshotSha;
    private byte[] glbSha;
    private byte[] positions;
    private byte[] dataBin;
    private byte[] manifestBytes;
    private byte[] npzBytes;

    @BeforeEach
    void ready() throws Exception {
        admin = adminToken();
        project = createProject(admin, "settle-" + UUID.randomUUID(), "Gauss-Kruger").path("id").asLong();
        version = createVersion(admin, project, "12-04").path("id").asLong();
        url = ROOT + project + "/versions/" + version + "/settlement-fields";
        catalogSha = sha("catalog".getBytes(StandardCharsets.UTF_8));
        packageManifestSha = sha("package-manifest".getBytes(StandardCharsets.UTF_8));
        boreholeSnapshotSha = sha("borehole-snapshot".getBytes(StandardCharsets.UTF_8));
        glbSha = sha("glb-L01".getBytes(StandardCharsets.UTF_8));
        blobs.insertIfAbsent(catalogSha, 7, Instant.now());
        blobs.insertIfAbsent(packageManifestSha, 7, Instant.now());
        blobs.insertIfAbsent(boreholeSnapshotSha, 7, Instant.now());
        blobs.insertIfAbsent(glbSha, 7, Instant.now());
        jdbcTemplate.update("""
                UPDATE model_versions SET state='READY', sealed_at=UTC_TIMESTAMP(),
                coord_x_origin_m=1000.0, coord_y_origin_m=2000.0, coord_z_origin_m=50.0,
                display_z_scale=20, catalog_sha256=?, package_manifest_sha256=?,
                borehole_snapshot_sha256=? WHERE id=?
                """, catalogSha, packageManifestSha, boreholeSnapshotSha, version);
        jdbcTemplate.update("""
                INSERT INTO model_assets
                    (model_version_id, code, layer_index, name, kind, color_hex,
                     render_sha256, shell_sha256, vtu_sha256)
                VALUES (?, 'L01', 1, '风积砂层', 'explicit', '#EAD4AA', ?, ?, NULL)
                """, version, glbSha, glbSha);

        positions = floatBytes(new float[]{0, 0, 0, 10, 0, -5, 20, 0, -10});
        dataBin = floatBytes(new float[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0,                 // stage 0: 全零
                0, 0, -1, 0, 0, -2, 0, 0, -3,               // stage 1: 竖向位移
        });
        manifestBytes = manifest();
        npzBytes = positionsNpz();
    }

    private ResultActions submit(String path, String token) throws Exception {
        return mockMvc.perform(multipart(path)
                .file(filePart("manifest", "manifest.json", manifestBytes))
                .file(filePart("data", "settlement_field.bin", dataBin))
                .file(filePart("npz", "settlement_field.npz", npzBytes))
                .param("fieldName", FIELD)
                .header(HttpHeaders.AUTHORIZATION, bearer(token)));
    }

    private JsonNode register() throws Exception {
        return json(submit(url, admin).andExpect(status().isOk()).andReturn()).path("data");
    }

    private JsonNode events() throws Exception {
        return getJson(ROOT + project + "/audit-events?action=SETTLEMENT_FIELD_REGISTER", admin)
                .path("data");
    }

    @Test
    void registersAndListsBoundFieldWithHashesAndStages() throws Exception {
        mockMvc.perform(get(url)).andExpect(status().isUnauthorized());
        JsonNode body = register();
        assertThat(body.path("reused").asBoolean()).isFalse();
        JsonNode field = body.path("field");
        assertThat(field.path("fieldName").asText()).isEqualTo(FIELD);
        assertThat(field.path("dataKind").asText()).isEqualTo("simulated");
        assertThat(field.path("stageCount").asInt()).isEqualTo(2);
        assertThat(field.path("layerCount").asInt()).isEqualTo(1);
        assertThat(field.path("vertexCount").asInt()).isEqualTo(VERTICES);
        assertThat(field.path("stages").size()).isEqualTo(2);
        assertThat(field.path("stages").get(1).path("label").asText()).isEqualTo("12 个月");
        assertThat(field.path("dataSha256").asText()).isEqualTo(hex(sha(dataBin)));
        assertThat(field.path("manifestSha256").asText()).isEqualTo(hex(sha(manifestBytes)));
        assertThat(field.path("npzSha256").asText()).isEqualTo(hex(sha(npzBytes)));

        JsonNode list = getJson(url, admin).path("data");
        assertThat(list.size()).isEqualTo(1);
        assertThat(list.get(0).path("id").asText()).isEqualTo(field.path("id").asText());
        // 分析资产不占用 model_assets，也不改动版本内容。
        assertThat(count("SELECT COUNT(*) FROM model_assets WHERE model_version_id=?", version))
                .isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM settlement_fields WHERE model_version_id=?", version))
                .isEqualTo(1);
        JsonNode log = events();
        assertThat(log.size()).isEqualTo(1);
        assertThat(log.get(0).path("result").asText()).isEqualTo("SUCCESS");
        assertThat(log.get(0).path("detail").path("reused").asBoolean()).isFalse();
    }

    @Test
    void replayIsIdempotentAndConflictingContentIsRejected() throws Exception {
        JsonNode first = register();
        JsonNode replay = register();
        assertThat(replay.path("reused").asBoolean()).isTrue();
        assertThat(replay.path("field").path("id").asText())
                .isEqualTo(first.path("field").path("id").asText());

        byte[] tampered = dataBin.clone();
        tampered[0] = 1; // 改内容但保持长度
        byte[] original = dataBin;
        dataBin = tampered;
        manifestBytes = manifestWithDataHash(hex(sha(original)));
        submit(url, admin).andExpect(status().isUnprocessableEntity());
        dataBin = original;
        manifestBytes = manifest();
        submit(url, admin).andExpect(status().isOk());
    }

    @Test
    void rejectsManifestThatDoesNotMatchVersionOrArray() throws Exception {
        // dataKind 非模拟
        manifestBytes = manifestWith(m -> m.put("dataKind", "measured"));
        submit(url, admin).andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("SETTLEMENT_FIELD_INVALID"));
        manifestBytes = manifest();

        // 数组 sha 不符
        manifestBytes = manifestWith(m -> ((ObjectNode) m.path("data"))
                .put("sha256", "0".repeat(64)));
        submit(url, admin).andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.message").value(containsString("sha256")));
        manifestBytes = manifest();

        // GLB 哈希不属于该版本
        manifestBytes = manifestWith(m -> {
            ((ObjectNode) m.path("layers").get(0)).put("glbSha256", "1".repeat(64));
            ((ObjectNode) m.path("data").path("layers").get(0)).put("vertexCount", VERTICES);
        });
        submit(url, admin).andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.message").value(containsString("GLB 哈希")));
        manifestBytes = manifest();
        assertThat(getJson(url, admin).path("data").size()).isZero();
        assertThat(events().get(0).path("result").asText()).isEqualTo("FAILED");
    }

    @Test
    void contentHashesDriveEtagAnd304AfterOwnershipCheck() throws Exception {
        JsonNode field = register().path("field");
        String id = field.path("id").asText();
        String manifestTag = "\"" + field.path("manifestSha256").asText() + "\"";
        String dataTag = "\"" + field.path("dataSha256").asText() + "\"";

        mockMvc.perform(get(url + "/" + id + "/manifest").header("Authorization", bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(header().string("ETag", manifestTag))
                .andExpect(header().string("Cache-Control", containsString("no-cache")));
        mockMvc.perform(get(url + "/" + id + "/data").header("Authorization", bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(header().string("ETag", dataTag));
        mockMvc.perform(get(url + "/" + id + "/manifest").header("Authorization", bearer(admin))
                        .header("If-None-Match", manifestTag))
                .andExpect(status().isNotModified());
        mockMvc.perform(get(url + "/" + id + "/data").header("Authorization", bearer(admin))
                        .header("If-None-Match", dataTag))
                .andExpect(status().isNotModified());
        // If-None-Match: * 也按命中处理
        mockMvc.perform(get(url + "/" + id + "/data").header("Authorization", bearer(admin))
                        .header("If-None-Match", "*"))
                .andExpect(status().isNotModified());

        long otherProject = createProject(admin, "other-" + UUID.randomUUID(), "GK37").path("id").asLong();
        for (String wrong : List.of(
                ROOT + otherProject + "/versions/" + version + "/settlement-fields",
                ROOT + project + "/versions/" + createVersion(admin, project, "draft").path("id").asLong()
                        + "/settlement-fields")) {
            mockMvc.perform(get(wrong + "/" + id + "/data").header("Authorization", bearer(admin))
                            .header("If-None-Match", "*"))
                    .andExpect(status().isNotFound());
        }
    }

    @Test
    void editorAndViewerCanReadButCannotRegister() throws Exception {
        JsonNode field = register().path("field");
        String id = field.path("id").asText();
        for (String role : List.of("EDITOR", "VIEWER")) {
            String name = "settle-role-" + UUID.randomUUID();
            createUser(admin, name, "Settle12345!", role);
            String token = login(name, "Settle12345!");
            submit(url, token).andExpect(status().isForbidden());
            assertThat(getJson(url, token).path("data").size()).isEqualTo(1);
            mockMvc.perform(get(url + "/" + id + "/data").header("Authorization", bearer(token)))
                    .andExpect(status().isOk())
                    .andExpect(header().string("ETag", "\"" + field.path("dataSha256").asText() + "\""));
        }
    }

    @Test
    void profileSamplesCurrentLineAndStage() throws Exception {
        String id = register().path("field").path("id").asText();
        // stage 0：全线全零
        JsonNode zero = getJson(url + "/" + id + "/profile?ax=0&ay=0&bx=20&by=0&stage=0",
                admin).path("data");
        assertThat(zero.path("lengthM").asDouble()).isEqualTo(20.0, org.assertj.core.data.Offset.offset(1e-9));
        assertThat(zero.path("stageLabel").asText()).isEqualTo("0 个月");
        assertThat(zero.path("points").size()).isEqualTo(201);
        assertThat(zero.path("minDzM").asDouble()).isEqualTo(0.0, org.assertj.core.data.Offset.offset(1e-12));
        assertThat(zero.path("direction").asText()).isEqualTo("none");
        assertThat(zero.path("source").asText()).contains("模拟");

        // stage 1：沿线 dz 依次为 -1 / -2 / -3（最近顶点）
        JsonNode settled = getJson(url + "/" + id + "/profile?ax=0&ay=0&bx=20&by=0&stage=1",
                admin).path("data");
        assertThat(settled.path("stageIndex").asInt()).isEqualTo(1);
        assertThat(settled.path("direction").asText()).isEqualTo("downward");
        assertThat(settled.path("directionLabel").asText()).contains("负值为下沉");
        assertThat(settled.path("minDzM").asDouble()).isEqualTo(-3.0);
        assertThat(settled.path("points").get(0).path("s").asDouble()).isEqualTo(0.0);
        assertThat(settled.path("points").get(0).path("dz").asDouble()).isEqualTo(-1.0);
        assertThat(settled.path("points").get(200).path("s").asDouble()).isEqualTo(20.0);
        assertThat(settled.path("points").get(200).path("dz").asDouble()).isEqualTo(-3.0);

        // 阶段越界与退化线都返回可诊断的 422
        mockMvc.perform(get(url + "/" + id + "/profile?ax=0&ay=0&bx=20&by=0&stage=9")
                        .header("Authorization", bearer(admin)))
                .andExpect(status().isUnprocessableEntity());
        mockMvc.perform(get(url + "/" + id + "/profile?ax=0&ay=0&bx=0&by=0")
                        .header("Authorization", bearer(admin)))
                .andExpect(status().isUnprocessableEntity());
    }

    @Test
    void archivedProjectStopsRegistrationButKeepsList() throws Exception {
        JsonNode field = register();
        jdbcTemplate.update("UPDATE projects SET archived_at=UTC_TIMESTAMP() WHERE id=?", project);
        submit(url, admin).andExpect(status().isConflict());
        assertThat(getJson(url, admin).path("data").get(0).path("id").asText())
                .isEqualTo(field.path("field").path("id").asText());
    }

    @Test
    void draftVersionRejectsRegistration() throws Exception {
        long draft = createVersion(admin, project, "draft").path("id").asLong();
        submit(ROOT + project + "/versions/" + draft + "/settlement-fields", admin)
                .andExpect(status().isConflict());
    }

    // ------------------------------------------------------------------
    // 合成 manifest / 数组 / npz
    // ------------------------------------------------------------------

    private byte[] manifest() throws Exception {
        return manifestWith(m -> { });
    }

    private byte[] manifestWithDataHash(String dataHash) throws Exception {
        return manifestWith(m -> ((ObjectNode) m.path("data")).put("sha256", dataHash));
    }

    private interface Mutation {
        void apply(ObjectNode manifest) throws Exception;
    }

    private byte[] manifestWith(Mutation mutation) throws Exception {
        ObjectNode root = mapper.createObjectNode();
        root.put("schemaVersion", "settlement-field/1");
        root.put("fieldName", FIELD);
        root.put("dataKind", "simulated");
        root.put("unit", "m");
        root.put("declaration", "模拟数据：单元测试合成场，不是实测沉陷。");
        root.put("generatedUtc", "2026-12-14T00:00:00+00:00");
        ObjectNode modelPackage = root.putObject("modelPackage");
        modelPackage.put("catalogSha256", hex(catalogSha));
        modelPackage.put("totalVertices", VERTICES);
        ArrayNode stages = root.putArray("stages");
        stages.addObject().put("index", 0).put("months", 0).put("label", "0 个月")
                .put("progress", 0).put("maxSubsidenceM", 0).put("meanSubsidenceM", 0)
                .put("affectedVertices", 0).put("influenceRadiusM", 294).put("radiusScale", 0.7);
        stages.addObject().put("index", 1).put("months", 12).put("label", "12 个月")
                .put("progress", 1).put("maxSubsidenceM", 3).put("meanSubsidenceM", 2)
                .put("affectedVertices", 3).put("influenceRadiusM", 420).put("radiusScale", 1.0);
        root.put("maxSubsidenceM", 3);
        ArrayNode layers = root.putArray("layers");
        ObjectNode layer = layers.addObject();
        layer.put("code", "L01").put("vertexCount", VERTICES)
                .put("glbSha256", hex(glbSha))
                .put("positionSha256", hex(sha(positions)))
                .put("byteOffset", 0).put("byteLength", dataBin.length)
                .put("stageStrideBytes", VERTICES * 12);
        ObjectNode data = root.putObject("data");
        data.put("dtype", "float32").put("components", 3)
                .put("layout", "layer-major,stage-major,vertex-major,xyz")
                .put("byteLength", dataBin.length).put("sha256", hex(sha(dataBin)));
        ArrayNode dataLayers = data.putArray("layers");
        dataLayers.addObject().put("code", "L01").put("vertexCount", VERTICES)
                .put("byteOffset", 0).put("byteLength", dataBin.length)
                .put("stageStrideBytes", VERTICES * 12);
        mutation.apply(root);
        return mapper.writeValueAsBytes(root);
    }

    private byte[] positionsNpz() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            zip.putNextEntry(new ZipEntry("positions_L01.npy"));
            zip.write(npy((float[]) toFloats(positions), VERTICES, 3));
            zip.closeEntry();
        }
        return out.toByteArray();
    }

    private static float[] toFloats(byte[] bytes) {
        ByteBuffer buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        float[] values = new float[bytes.length / 4];
        for (int i = 0; i < values.length; i += 1) {
            values[i] = buffer.getFloat();
        }
        return values;
    }

    private static byte[] npy(float[] values, int rows, int cols) {
        String header = "{'descr': '<f4', 'fortran_order': False, 'shape': ("
                + rows + ", " + cols + "), }";
        byte[] headerBytes = (header + "\n").getBytes(StandardCharsets.ISO_8859_1);
        ByteBuffer out = ByteBuffer.allocate(10 + headerBytes.length + values.length * 4)
                .order(ByteOrder.LITTLE_ENDIAN);
        out.put((byte) 0x93).put("NUMPY".getBytes(StandardCharsets.ISO_8859_1));
        out.put((byte) 1).put((byte) 0);
        out.putShort((short) headerBytes.length);
        out.put(headerBytes);
        for (float value : values) {
            out.putFloat(value);
        }
        return out.array();
    }

    private static byte[] floatBytes(float[] values) {
        ByteBuffer buffer = ByteBuffer.allocate(values.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        for (float value : values) {
            buffer.putFloat(value);
        }
        return buffer.array();
    }

    private static byte[] sha(String text) throws Exception {
        return sha(text.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] sha(byte[] bytes) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(bytes);
    }

    private static String hex(byte[] bytes) {
        return java.util.HexFormat.of().formatHex(bytes);
    }
}
