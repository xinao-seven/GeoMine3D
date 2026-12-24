package com.geomine3d.asset;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.service.model.BlobKeys;
import com.geomine3d.port.ObjectStore;
import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W1-04 验收：资产 CRUD、文件读取、内容寻址、跨版本/跨项目 404、READY 版本不可变、
 * 删除后按引用回收。
 */
class AssetApiTest extends AbstractApiTest {

    @Autowired
    private ObjectStore objectStore;

    @Test
    void createReadListAndDownloadAsset() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-basic");
        byte[] shared = bytes("render-and-shell");
        JsonNode asset = uploadAsset(admin, fixture, "L01", 1, shared, shared, null);

        assertThat(asset.path("code").asText()).isEqualTo("L01");
        assertThat(asset.path("layerIndex").asInt()).isEqualTo(1);
        assertThat(asset.path("sharedGeometry").asBoolean()).isTrue();
        String renderSha = asset.path("renderSha256").asText();
        assertThat(asset.path("shellSha256").asText()).isEqualTo(renderSha);
        assertThat(renderSha).hasSize(64).isEqualTo(renderSha.toLowerCase());
        assertThat(asset.has("vtuSha256")).isFalse();

        JsonNode list = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, fixture.projectId(), fixture.versionId());
        assertThat(list.path("data").size()).isEqualTo(1);

        JsonNode fetched = getJson("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                admin, fixture.projectId(), fixture.versionId(), asset.path("id").asText());
        assertThat(fetched.path("data").path("id").asText()).isEqualTo(asset.path("id").asText());

        MvcResult render = mockMvc.perform(get(
                        "/api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=render",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ETAG, "\"" + renderSha + "\""))
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "model/gltf-binary"))
                .andReturn();
        assertThat(render.getResponse().getContentAsByteArray()).isEqualTo(shared);

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=vtu",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=unknown",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
    }

    @Test
    void contentAddressingSharesBlobAndDeletionReclaimsByReference() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-cas");
        byte[] sharedRender = bytes("shared-render-" + UUID.randomUUID());
        byte[] shellB = bytes("shell-b-" + UUID.randomUUID());
        byte[] vtuB = bytes("vtu-b-" + UUID.randomUUID());

        JsonNode assetA = uploadAsset(admin, fixture, "L01", 1, sharedRender, sharedRender, null);
        JsonNode assetB = uploadAsset(admin, fixture, "L02", 2, sharedRender, shellB, vtuB);

        String sharedHex = assetA.path("renderSha256").asText();
        assertThat(assetB.path("renderSha256").asText()).isEqualTo(sharedHex);
        assertThat(blobCount(sharedHex)).isEqualTo(1);
        assertThat(objectStore.exists(BlobKeys.objectKey(sharedHex))).isTrue();

        // 删除 A 后，A 的渲染/壳与 B 的渲染共用同一哈希，对象必须保留
        mockMvc.perform(delete("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), assetA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=render",
                        fixture.projectId(), fixture.versionId(), assetB.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk());
        assertThat(blobCount(sharedHex)).isEqualTo(1);
        assertThat(objectStore.exists(BlobKeys.objectKey(sharedHex))).isTrue();

        // 删除 B 后，所有引用消失，file_blobs 与对象一并回收
        mockMvc.perform(delete("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), assetB.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNoContent());

        assertThat(blobCount(sharedHex)).isZero();
        assertThat(blobCount(assetB.path("shellSha256").asText())).isZero();
        assertThat(blobCount(assetB.path("vtuSha256").asText())).isZero();
        assertThat(objectStore.exists(BlobKeys.objectKey(sharedHex))).isFalse();
    }

    @Test
    void patchMetadataAndRejectDuplicateCode() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-patch");
        JsonNode assetA = uploadAsset(admin, fixture, "L01", 1,
                bytes("a-render"), bytes("a-shell"), null);
        JsonNode assetB = uploadAsset(admin, fixture, "L02", 2,
                bytes("b-render"), bytes("b-shell"), null);

        mockMvc.perform(patchMultipart(
                        "/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), assetB.path("id").asText())
                        .file(jsonPart("metadata", Map.of("code", "L01")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ASSET_CONFLICT"));

        mockMvc.perform(patchMultipart(
                        "/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), assetB.path("id").asText())
                        .file(jsonPart("metadata", Map.of("code", "L03", "name", "renamed")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.code").value("L03"))
                .andExpect(jsonPath("$.data.name").value("renamed"))
                .andExpect(jsonPath("$.data.id").value(assetB.path("id").asText()));

        byte[] newRender = bytes("b-render-replaced");
        MvcResult replaced = mockMvc.perform(patchMultipart(
                        "/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), assetB.path("id").asText())
                        .file(filePart("renderGlb", "render.glb", newRender))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode replacedAsset = json(replaced).path("data");
        assertThat(replacedAsset.path("renderSha256").asText())
                .isNotEqualTo(assetB.path("renderSha256").asText());
        // 旧渲染轨只被 B 引用，替换后应被回收
        assertThat(blobCount(assetB.path("renderSha256").asText())).isZero();

        assertThat(blobCount(assetA.path("renderSha256").asText())).isEqualTo(1);
    }

    @Test
    void readyVersionIsImmutable() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-ready");
        JsonNode asset = uploadAsset(admin, fixture, "L01", 1,
                bytes("ready-render"), bytes("ready-shell"), null);
        markVersionReady(fixture.versionId());

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L02", "layerIndex", 2, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", bytes("x")))
                        .file(filePart("shellGlb", "s.glb", bytes("y")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_IMMUTABLE"));

        mockMvc.perform(patchMultipart(
                        "/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .file(jsonPart("metadata", Map.of("name", "nope")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_IMMUTABLE"));

        mockMvc.perform(delete("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_IMMUTABLE"));
    }

    @Test
    void crossProjectAssetAccessReturns404() throws Exception {
        String admin = adminToken();
        Fixture projectA = fixture(admin, "asset-cross-a");
        Fixture projectB = fixture(admin, "asset-cross-b");
        JsonNode assetA = uploadAsset(admin, projectA, "L01", 1,
                bytes("cross-a-render"), bytes("cross-a-shell"), null);

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        projectB.projectId(), projectB.versionId(), assetA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=render",
                        projectB.projectId(), projectB.versionId(), assetA.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound());

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        projectB.projectId(), projectA.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 1, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void uploadValidationReportsLocatableFields() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-validation");

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 1, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest());

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", " ", "layerIndex", 1, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.details[0].field").value("code"));

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 0, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.details[0].field").value("layerIndex"));

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 1, "name", "n", "colorHex", "red")))
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.details[0].field").value("colorHex"));

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L01", "layerIndex", 1, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", new byte[0]))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.details[0].reason").value("EMPTY_FILE"));
    }

    @Test
    void viewerCanReadAssetsButCannotUpload() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-viewer");
        JsonNode asset = uploadAsset(admin, fixture, "L01", 1,
                bytes("viewer-render"), bytes("viewer-shell"), null);

        String username = "viewer-" + UUID.randomUUID();
        createUser(admin, username, "Password123", "VIEWER");
        String viewer = login(username, "Password123");

        mockMvc.perform(get("/api/v1/projects/{p}/versions/{v}/assets/{a}",
                        fixture.projectId(), fixture.versionId(), asset.path("id").asText())
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isOk());

        mockMvc.perform(multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId())
                        .file(jsonPart("metadata", Map.of(
                                "code", "L02", "layerIndex", 2, "name", "n", "colorHex", "#aabbcc")))
                        .file(filePart("renderGlb", "r.glb", bytes("r")))
                        .file(filePart("shellGlb", "s.glb", bytes("s")))
                        .header(HttpHeaders.AUTHORIZATION, bearer(viewer)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void assetsAreListedByLayerIndex() throws Exception {
        String admin = adminToken();
        Fixture fixture = fixture(admin, "asset-order");
        uploadAsset(admin, fixture, "L03", 3, bytes("r3"), bytes("s3"), null);
        uploadAsset(admin, fixture, "L01", 1, bytes("r1"), bytes("s1"), null);
        uploadAsset(admin, fixture, "L02", 2, bytes("r2"), bytes("s2"), null);

        JsonNode list = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, fixture.projectId(), fixture.versionId());
        assertThat(list.path("data").get(0).path("layerIndex").asInt()).isEqualTo(1);
        assertThat(list.path("data").get(1).path("layerIndex").asInt()).isEqualTo(2);
        assertThat(list.path("data").get(2).path("layerIndex").asInt()).isEqualTo(3);
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    private Fixture fixture(String token, String namePrefix) throws Exception {
        JsonNode project = createProject(token, namePrefix + "-" + UUID.randomUUID(), "EPSG:4545");
        JsonNode version = createVersion(token, Long.parseLong(project.path("id").asText()), "draft");
        return new Fixture(project.path("id").asText(), version.path("id").asText());
    }

    private JsonNode uploadAsset(String token, Fixture fixture, String code, int layerIndex,
                                 byte[] render, byte[] shell, byte[] vtu) throws Exception {
        MockMultipartHttpServletRequestBuilder request =
                multipart("/api/v1/projects/{p}/versions/{v}/assets",
                        fixture.projectId(), fixture.versionId());
        request.file(jsonPart("metadata", Map.of(
                "code", code,
                "layerIndex", layerIndex,
                "name", "asset-" + code,
                "kind", "layer",
                "colorHex", "#aabbcc")));
        request.file(filePart("renderGlb", "render.glb", render));
        request.file(filePart("shellGlb", "shell.glb", shell));
        request.header(HttpHeaders.AUTHORIZATION, bearer(token));
        if (vtu != null) {
            request.file(filePart("vtu", "mesh.vtu", vtu));
        }
        MvcResult result = mockMvc.perform(request)
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).path("data");
    }

    /**
     * MockMvc 的 multipart 构建器在部分 Spring 版本会以 POST 发出；
     * 这里显式把请求方法固定为 PATCH，确保命中 @PatchMapping。
     */
    private MockMultipartHttpServletRequestBuilder patchMultipart(String url, Object... uriVars) {
        MockMultipartHttpServletRequestBuilder builder = multipart(HttpMethod.PATCH, url, uriVars);
        builder.with(request -> {
            request.setMethod(HttpMethod.PATCH.name());
            return request;
        });
        return builder;
    }

    private long blobCount(String hex) {
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM file_blobs WHERE sha256 = ?", Long.class,
                BlobKeys.fromHex(hex));
        return count == null ? 0 : count;
    }

    private void markVersionReady(String versionId) {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        byte[] catalog = randomSha();
        byte[] manifest = randomSha();
        byte[] snapshot = randomSha();
        insertBlob(catalog, now);
        insertBlob(manifest, now);
        insertBlob(snapshot, now);
        jdbcTemplate.update("""
                        UPDATE model_versions
                           SET `state` = 'READY',
                               sealed_at = ?,
                               coord_x_origin_m = 0,
                               coord_y_origin_m = 0,
                               coord_z_origin_m = 0,
                               catalog_sha256 = ?,
                               package_manifest_sha256 = ?,
                               borehole_snapshot_sha256 = ?
                         WHERE id = ?
                        """,
                now, catalog, manifest, snapshot, Long.parseLong(versionId));
    }

    private void insertBlob(byte[] sha256, LocalDateTime createdAt) {
        jdbcTemplate.update("INSERT INTO file_blobs (sha256, size_bytes, created_at) VALUES (?, ?, ?)",
                sha256, 1L, createdAt);
    }

    private static byte[] randomSha() {
        byte[] sha = new byte[32];
        new java.security.SecureRandom().nextBytes(sha);
        return sha;
    }

    private static byte[] bytes(String value) {
        int seed = value.hashCode();
        return com.geomine3d.support.GlbFixtures.valid((byte) seed, (byte) (seed >>> 8), (byte) (seed >>> 16));
    }

    private record Fixture(String projectId, String versionId) {
    }
}
