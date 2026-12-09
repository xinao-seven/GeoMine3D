package com.geomine3d.packageimport;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.domain.model.BlobKeys;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.GlbFixtures;
import com.geomine3d.support.PackageFixtures;
import com.geomine3d.support.PackageFixtures.LayerSpec;
import com.geomine3d.support.PackageFixtures.SyntheticPackage;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W2-01 验收：文件夹/ZIP 双形式导入、catalog/GLB 契约校验、内容寻址、同包复用、
 * 失败不留部分版本、可定位错误、权限。
 */
class PackageImportApiTest extends AbstractApiTest {

    @Autowired
    private ObjectStore objectStore;

    @Test
    void importsFolderPackageAndCreatesReadyVersion() throws Exception {
        String admin = adminToken();
        JsonNode project = createProject(admin, "import-basic", "Gauss-Kruger");
        String projectId = project.path("id").asText();

        MvcResult result = importPackage(admin, projectId, PackageFixtures.twoLayers("basic"), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        JsonNode data = json(result).path("data");
        assertThat(data.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(data.path("reused").asBoolean()).isFalse();
        assertThat(data.path("version").path("state").asText()).isEqualTo("READY");
        assertThat(data.path("version").path("versionNo").asLong()).isEqualTo(1);
        assertThat(data.path("version").path("displayZScale").asDouble()).isEqualTo(20.0d);
        assertThat(data.path("version").path("catalogSha256").asText()).hasSize(64);
        assertThat(data.path("version").path("packageManifestSha256").asText()).hasSize(64);
        assertThat(data.path("version").path("boreholeSnapshotSha256").asText()).hasSize(64);
        // 两层都是 shared_geometry，另有一条“未提供钻孔快照”的 Q03 提示
        assertThat(data.path("warnings")).hasSize(3);
        assertThat(data.path("warnings").get(0).asText()).contains("shared_geometry=true");
        assertThat(data.path("warnings").toString()).contains("未提供钻孔快照");

        String versionId = data.path("version").path("id").asText();
        JsonNode assets = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, projectId, versionId);
        assertThat(assets.path("data")).hasSize(2);
        assertThat(assets.path("data").get(0).path("sharedGeometry").asBoolean()).isTrue();
        assertThat(assets.path("data").get(0).path("renderSha256").asText())
                .isEqualTo(assets.path("data").get(0).path("shellSha256").asText());
        // 内容确实写进了对象存储（内容寻址键）
        assertThat(objectStore.exists(BlobKeys.objectKey(
                assets.path("data").get(0).path("renderSha256").asText()))).isTrue();

        JsonNode run = getJson("/api/v1/projects/{p}/package-imports/{id}",
                admin, projectId, data.path("id").asText());
        assertThat(run.path("data").path("version").path("id").asText()).isEqualTo(versionId);
        assertThat(run.path("data").path("warnings")).hasSize(3);
    }

    @Test
    void reimportSamePackageReusesExistingVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-reuse", "Gauss-Kruger").path("id").asText();
        SyntheticPackage pkg = PackageFixtures.twoLayers("reuse");

        JsonNode first = json(importPackage(admin, projectId, pkg, null)).path("data");
        MvcResult secondResult = importPackage(admin, projectId, pkg, null);
        assertThat(secondResult.getResponse().getStatus()).isEqualTo(200);
        JsonNode second = json(secondResult).path("data");

        assertThat(second.path("reused").asBoolean()).isTrue();
        assertThat(second.path("version").path("id").asText())
                .isEqualTo(first.path("version").path("id").asText());
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM import_runs WHERE project_id = ?", projectId))
                .isEqualTo(2);
    }

    @Test
    void importsZipArchiveAndWrapperRootDirectory() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-zip", "Gauss-Kruger").path("id").asText();

        SyntheticPackage pkg = PackageFixtures.twoLayers("zip");
        MockMultipartHttpServletRequestBuilder builder = multipart(
                "/api/v1/projects/{p}/package-imports", projectId)
                .file(pkg.archive());
        MvcResult zipped = mockMvc.perform(
                        builder.header(HttpHeaders.AUTHORIZATION, bearer(admin)))
                .andExpect(status().isCreated()).andReturn();
        assertThat(json(zipped).path("data").path("version").path("state").asText())
                .isEqualTo("READY");

        // 常见上传：把父目录一起带上，importer 应剥掉唯一的包装目录
        LinkedHashMap<String, byte[]> prefixed = new LinkedHashMap<>();
        PackageFixtures.twoLayers("wrapped").files()
                .forEach((path, bytes) -> prefixed.put("hybrid/" + path, bytes));
        JsonNode wrapped = json(importPackage(admin, projectId,
                new SyntheticPackage(prefixed), null)).path("data");
        assertThat(wrapped.path("version").path("state").asText()).isEqualTo("READY");
    }

    @Test
    void warnsAboutUnconsumedVtuZ20AndMergedScene() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-extras", "Gauss-Kruger").path("id").asText();
        SyntheticPackage pkg = PackageFixtures.withUnconsumedExtras(
                PackageFixtures.twoLayers("extras"));

        JsonNode data = json(importPackage(admin, projectId, pkg, null)).path("data");
        assertThat(data.path("warnings").toString()).contains("未消费");
        assertThat(data.path("warnings").toString()).contains("vtu/L01.vtu");
        assertThat(data.path("warnings").toString()).contains("z20/L01_z20.glb");
        assertThat(data.path("warnings").toString()).contains("model_combined.glb");
        // VTU 首版不登记为资产轨道
        JsonNode assets = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, projectId, data.path("version").path("id").asText());
        assertThat(assets.path("data").get(0).has("vtuSha256")).isFalse();
    }

    @Test
    void rejectsMissingShellWithLocatableDetailsAndLeavesNoVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-missing-shell", "Gauss-Kruger")
                .path("id").asText();

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.missingShell(PackageFixtures.twoLayers("missing")), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        JsonNode error = json(result);
        assertThat(error.path("code").asText()).isEqualTo("PACKAGE_INVALID");
        JsonNode detail = error.path("details").get(0);
        assertThat(detail.path("objectCode").asText()).isEqualTo("L01");
        assertThat(detail.path("field").asText()).isEqualTo("layers[0].shell_glb.path");
        assertThat(detail.path("path").asText()).isEqualTo("shells/L01_shell.glb");
        assertThat(detail.path("reason").asText()).isEqualTo("MISSING_FILE");

        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
        assertThat(count("SELECT COUNT(*) FROM import_runs WHERE project_id = ? AND `status` = 'FAILED'",
                projectId)).isEqualTo(1);
    }

    @Test
    void rejectsCorruptedGlbAndReportsObjectAndFile() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-bad-glb", "Gauss-Kruger").path("id").asText();

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.corruptedRender(PackageFixtures.twoLayers("bad-glb")), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        JsonNode error = json(result);
        assertThat(error.path("details").toString()).contains("L01");
        assertThat(error.path("details").toString()).contains("L01.glb");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void rejectsCatalogContractViolations() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-catalog", "Gauss-Kruger").path("id").asText();

        // 颜色非法
        ObjectNode badColor = PackageFixtures.parseCatalog(PackageFixtures.catalog(
                List.of(new LayerSpec("L01", 1, "层", "explicit", "red",
                        "L01.glb", "shells/L01_shell.glb")), "bad-color"));
        assertErrorContains(admin, projectId, PackageFixtures.withCatalog(
                PackageFixtures.catalog(badColor)), "color_hex");

        // 层序不连续：1 和 3
        ObjectNode discontinuous = PackageFixtures.parseCatalog(PackageFixtures.catalog(
                List.of(new LayerSpec("L01", 1, "层", "explicit", "#aabbcc",
                                "L01.glb", "shells/L01_shell.glb"),
                        new LayerSpec("L02", 3, "层2", "explicit", "#aabbcc",
                                "L02.glb", "shells/L02_shell.glb")), "gap"));
        assertErrorContains(admin, projectId, PackageFixtures.withCatalog(
                PackageFixtures.catalog(discontinuous)), "LAYER_INDEX_NOT_CONTINUOUS");

        // z20 渲染轨
        ObjectNode z20 = PackageFixtures.parseCatalog(PackageFixtures.catalog(
                List.of(new LayerSpec("L01", 1, "层", "explicit", "#aabbcc",
                        "z20/L01_z20.glb", "shells/L01_shell.glb")), "z20"));
        assertErrorContains(admin, projectId,
                PackageFixtures.withCatalog(PackageFixtures.catalog(z20))
                        .with("z20/L01_z20.glb", GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3)),
                "Z20_NOT_SUPPORTED");

        // 旧目录方言：没有 schema_version
        ObjectNode oldDialect = PackageFixtures.parseCatalog(PackageFixtures.catalog(
                List.of(new LayerSpec("L01", 1, "层", "explicit", "#aabbcc",
                        "L01.glb", "shells/L01_shell.glb")), "old"));
        oldDialect.remove("schema_version");
        assertErrorContains(admin, projectId, PackageFixtures.withCatalog(
                PackageFixtures.catalog(oldDialect)), "OLD_DIALECT_NOT_SUPPORTED");

        // catalog 引用 VTU：首版不接收
        ObjectNode vtu = PackageFixtures.parseCatalog(PackageFixtures.catalog(
                List.of(new LayerSpec("L01", 1, "层", "explicit", "#aabbcc",
                        "L01.glb", "shells/L01_shell.glb")), "vtu"));
        ((ObjectNode) vtu.get("layers").get(0)).putObject("vtu").put("path", "vtu/L01.vtu");
        assertErrorContains(admin, projectId,
                PackageFixtures.withCatalog(PackageFixtures.catalog(vtu))
                        .with("vtu/L01.vtu", "<VTKFile/>".getBytes(StandardCharsets.UTF_8)),
                "VTU_NOT_SUPPORTED");
    }

    @Test
    void rejectsPathTraversal() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-traversal", "Gauss-Kruger")
                .path("id").asText();
        SyntheticPackage pkg = PackageFixtures.twoLayers("traversal")
                .with("../evil.glb", GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3));

        MvcResult result = importPackage(admin, projectId, pkg, null);
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(result).path("details").toString()).contains("PATH_TRAVERSAL");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void enforcesPermissions() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "import-rbac", "Gauss-Kruger").path("id").asText();

        createUser(admin, "import-viewer", "Viewer@12345", "VIEWER");
        String viewer = login("import-viewer", "Viewer@12345");
        MvcResult denied = importPackage(viewer, projectId,
                PackageFixtures.twoLayers("viewer"), null);
        assertThat(denied.getResponse().getStatus()).isEqualTo(403);

        createUser(admin, "import-editor", "Editor@12345", "EDITOR");
        String editor = login("import-editor", "Editor@12345");
        MvcResult allowed = importPackage(editor, projectId,
                PackageFixtures.twoLayers("editor"), null);
        assertThat(allowed.getResponse().getStatus()).isEqualTo(201);
    }

    // ------------------------------------------------------------------

    private void assertErrorContains(String token, String projectId, SyntheticPackage pkg,
                                     String expected) throws Exception {
        MvcResult result = importPackage(token, projectId, pkg, null);
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(result).toString()).contains(expected);
        // 每个失败样本都不应留下可见版本
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

}
