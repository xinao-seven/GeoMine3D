package com.geomine3d.borehole;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.test.web.servlet.MvcResult;

import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * W2-03 验收：12-04 冻结 SQLite 导出的 12 孔、268 段快照导入、版本绑定、
 * 重导同快照复用、无钻孔 READY 版本（Q03）、CRS/深度校验。
 *
 * <p>夹具由 {@code scripts/export_borehole_snapshot.py} 从只读 QA SQLite 生成，
 * SQLite 原始摘要 {@code 5f8649f9...} 与 BREAKDOWN §3.5 一致。</p>
 */
class BoreholeSnapshotApiTest extends AbstractApiTest {

    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";

    @Test
    void importsTwelveHolesAnd268SegmentsBoundToVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "borehole-basic", "Gauss-Kruger")
                .path("id").asText();
        byte[] snapshot = snapshot();

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 1, true), snapshot);
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        JsonNode version = json(result).path("data").path("version");
        assertThat(version.path("state").asText()).isEqualTo("READY");
        assertThat(version.path("boreholeSnapshotSha256").asText())
                .isEqualTo(sha256Hex(snapshot));

        JsonNode holes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                admin, projectId, version.path("id").asText()).path("data");
        assertThat(holes).hasSize(12);
        int segments = 0;
        for (JsonNode hole : holes) {
            segments += hole.path("segments").size();
        }
        assertThat(segments).isEqualTo(268);

        JsonNode j107 = findHole(holes, "J107");
        assertThat(j107.path("totalDepthM").asDouble()).isEqualTo(242.8d);
        assertThat(j107.path("collarZM").asDouble()).isEqualTo(1276.46d);
        assertThat(j107.path("sourceRef").asText()).startsWith("sqlite:boreholes/");
        assertThat(j107.path("segments")).hasSize(36);

        JsonNode first = j107.path("segments").get(0);
        assertThat(first.path("sequenceNo").asInt()).isEqualTo(1);
        assertThat(first.path("layerName").asText()).isEqualTo("风积砂");
        assertThat(first.path("topDepthM").asDouble()).isEqualTo(0.0d);
        assertThat(first.path("bottomDepthM").asDouble()).isEqualTo(7.88d);
        assertThat(first.path("topElevationM").asDouble()).isEqualTo(1276.46d);
        assertThat(first.path("bottomElevationM").asDouble()).isEqualTo(1268.58d);
        assertThat(first.path("colorHex").asText()).isEqualTo("#ead4aa");
        assertThat(first.path("sourceRef").asText()).startsWith("sqlite:borehole_segments/");
    }

    @Test
    void reimportSameSnapshotReusesVersion() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "borehole-reuse", "Gauss-Kruger")
                .path("id").asText();
        byte[] snapshot = snapshot();

        JsonNode first = json(importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 2, true), snapshot)).path("data");
        MvcResult secondResult = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 2, true), snapshot);
        assertThat(secondResult.getResponse().getStatus()).isEqualTo(200);
        JsonNode second = json(secondResult).path("data");

        assertThat(second.path("reused").asBoolean()).isTrue();
        assertThat(second.path("version").path("id").asText())
                .isEqualTo(first.path("version").path("id").asText());
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM boreholes WHERE model_version_id = ?",
                first.path("version").path("id").asLong())).isEqualTo(12);
        assertThat(count("SELECT COUNT(*) FROM borehole_segments s "
                        + "JOIN boreholes b ON b.id = s.borehole_id WHERE b.model_version_id = ?",
                first.path("version").path("id").asLong())).isEqualTo(268);
    }

    @Test
    void acceptsReadyVersionWithoutBoreholes() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "borehole-empty", "Gauss-Kruger")
                .path("id").asText();

        JsonNode withSnapshot = json(importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 3, true), snapshot())).path("data");
        JsonNode withoutSnapshot = json(importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 3, true), null)).path("data");

        assertThat(withoutSnapshot.path("version").path("state").asText()).isEqualTo("READY");
        assertThat(withoutSnapshot.path("version").path("id").asText())
                .isNotEqualTo(withSnapshot.path("version").path("id").asText());
        assertThat(withoutSnapshot.path("version").path("boreholeSnapshotSha256").asText())
                .isNotEqualTo(withSnapshot.path("version").path("boreholeSnapshotSha256").asText());
        JsonNode holes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes", admin, projectId,
                withoutSnapshot.path("version").path("id").asText()).path("data");
        assertThat(holes).isEmpty();
    }

    @Test
    void resourceBindingKeepsSourceIdentityAndLeavesNativeSnapshotUntouched() throws Exception {
        String admin = adminToken();
        String project = createProject(admin, "resource-binding", "Gauss-Kruger").path("id").asText();
        String target = json(importPackage(admin, project, PackageFixtures.singleLayer("L01", 3, true), null))
                .at("/data/version/id").asText();
        String source = json(importPackage(admin, project, PackageFixtures.singleLayer("L01", 3, true), snapshot()))
                .at("/data/version/id").asText();
        String path = "/api/v1/projects/{p}/versions/{v}/boreholes";
        String resources = path + "?scope=RESOURCE";
        assertThat(getJson(path, admin, project, target).path("data")).isEmpty();
        assertThat(getJson(resources, admin, project, source).path("data")).hasSize(12);
        jdbcTemplate.update("INSERT INTO borehole_resource_sources "
                + "(project_id, model_version_id, source_version_id) VALUES (?, ?, ?)", project, target, source);
        JsonNode rows = getJson(resources, admin, project, target).path("data");
        assertThat(rows).hasSize(12);
        assertThat(rows.get(0).path("modelVersionId").asText()).isEqualTo(source);
        assertThat(getJson(path, admin, project, target).path("data")).isEmpty();
    }

    @Test
    void measuredLogsUseCatalogAndKeepCollarSeparateFromDisplaySurface() throws Exception {
        String admin = adminToken();
        String p = createProject(admin, "resource-logs", "Gauss-Kruger").path("id").asText();
        String target = json(importPackage(admin, p, PackageFixtures.singleLayer("L01", 3, true), null))
                .at("/data/version/id").asText();
        String source = json(importPackage(admin, p, PackageFixtures.singleLayer("L01", 3, true), snapshot()))
                .at("/data/version/id").asText();
        jdbcTemplate.update("INSERT INTO borehole_resource_sources "
                + "(project_id, model_version_id, source_version_id) VALUES (?, ?, ?)", p, target, source);
        jdbcTemplate.update("""
                INSERT INTO borehole_log_segments (model_version_id,borehole_id,sequence_no,layer_name,
                  asset_code,top_depth_m,bottom_depth_m,surface_z_m,source_ref)
                SELECT ?,id,1,'风积砂','L01',0,7.88,collar_z_m-1,'fixture' FROM boreholes WHERE model_version_id=?
                """, target, source);
        var rows = getJson("/api/v1/projects/{p}/versions/{v}/boreholes?scope=RESOURCE",
                admin, p, target).path("data");
        var hole = findHole(rows, "J107");
        assertThat(hole.path("collarZM").asDouble()).isEqualTo(1276.46);
        assertThat(hole.path("surfaceZM").asDouble()).isEqualTo(1275.46);
        assertThat(hole.path("totalDepthM").asDouble()).isEqualTo(7.88);
        assertThat(hole.at("/segments/0/assetCode").asText()).isEqualTo("L01");
        assertThat(hole.at("/segments/0/colorHex").asText()).startsWith("#");
    }

    @Test
    void collarOverrideOnlyAffectsTargetVersionResourceView() throws Exception {
        String admin = adminToken();
        String p = createProject(admin, "collar-override", "Gauss-Kruger").path("id").asText();
        String target = json(importPackage(admin, p, PackageFixtures.singleLayer("L01", 3, true), null))
                .at("/data/version/id").asText();
        String source = json(importPackage(admin, p, PackageFixtures.singleLayer("L01", 3, true), snapshot()))
                .at("/data/version/id").asText();
        String base = "/api/v1/projects/{p}/versions/{v}/boreholes";
        JsonNode sourceBefore = getJson(base, admin, p, source).path("data");
        double j207Collar = findHole(sourceBefore, "J207").path("collarZM").asDouble();
        double j107Collar = findHole(sourceBefore, "J107").path("collarZM").asDouble();
        assertThat(j107Collar).isNotEqualTo(1259.34d);

        jdbcTemplate.update("INSERT INTO borehole_resource_sources "
                + "(project_id, model_version_id, source_version_id) VALUES (?, ?, ?)", p, target, source);
        jdbcTemplate.update("""
                INSERT INTO borehole_log_segments (model_version_id,borehole_id,sequence_no,layer_name,
                  asset_code,top_depth_m,bottom_depth_m,surface_z_m,collar_override_z_m,source_ref)
                SELECT ?, b.id, 1, '风积砂', 'L01', 0, 7.88,
                       CASE WHEN b.code = 'J107' THEN 1259.34 ELSE b.collar_z_m - 1 END,
                       CASE WHEN b.code = 'J107' THEN 1259.34 ELSE NULL END,
                       'fixture-override'
                  FROM boreholes b WHERE b.model_version_id = ?
                """, target, source);

        JsonNode rows = getJson(base + "?scope=RESOURCE", admin, p, target).path("data");
        assertThat(rows).hasSize(12);
        JsonNode j107 = findHole(rows, "J107");
        assertThat(j107.path("collarZM").asDouble()).isEqualTo(1259.34d);
        assertThat(j107.path("surfaceZM").asDouble()).isEqualTo(1259.34d);
        assertThat(j107.at("/segments/0/topElevationM").asDouble()).isEqualTo(1259.34d);
        assertThat(j107.at("/segments/0/bottomElevationM").asDouble())
                .isEqualTo(1259.34d - 7.88d);
        JsonNode j207 = findHole(rows, "J207");
        assertThat(j207.path("collarZM").asDouble()).isEqualTo(j207Collar);
        assertThat(j207.at("/segments/0/topElevationM").asDouble()).isEqualTo(j207Collar);

        // 源版本与冻结快照保持原孔口高程，override 不回写旧数据。
        JsonNode sourceAfter = getJson(base, admin, p, source).path("data");
        assertThat(findHole(sourceAfter, "J107").path("collarZM").asDouble()).isEqualTo(j107Collar);
        assertThat(getJson(base + "?scope=RESOURCE", admin, p, source).path("data"))
                .isEqualTo(sourceAfter);
    }

    @Test
    void resourceSourceMustBelongToSameProject() throws Exception {
        String admin = adminToken();
        String project = createProject(admin, "resource-owner", "Gauss-Kruger").path("id").asText();
        String other = createProject(admin, "other-project", "Gauss-Kruger").path("id").asText();
        String target = json(importPackage(admin, project, PackageFixtures.singleLayer("L01", 3, true), null))
                .at("/data/version/id").asText();
        String source = json(importPackage(admin, other, PackageFixtures.singleLayer("L01", 3, true), snapshot()))
                .at("/data/version/id").asText();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> jdbcTemplate.update(
                "INSERT INTO borehole_resource_sources (project_id, model_version_id, source_version_id) VALUES (?, ?, ?)",
                project, target, source)).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    }

    @Test
    void rejectsSnapshotCrsMismatch() throws Exception {
        String admin = adminToken();
        // 项目 CRS 与快照 crsKey=Gauss-Kruger 不一致
        String projectId = createProject(admin, "borehole-crs", "EPSG:4545").path("id").asText();

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 4, true), snapshot());
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(result).toString()).contains("SNAPSHOT_CRS_MISMATCH");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void rejectsInvalidDepthRange() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "borehole-depth", "Gauss-Kruger")
                .path("id").asText();
        ObjectNode root = (ObjectNode) objectMapper.readTree(snapshot());
        ObjectNode firstSegment = (ObjectNode) root.path("holes").get(0)
                .path("segments").get(0);
        firstSegment.put("topDepthM", 999.0d);
        firstSegment.put("bottomDepthM", 1000.0d);

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 5, true),
                objectMapper.writeValueAsBytes(root));
        assertThat(result.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(result).toString()).contains("DEPTH_RANGE_INVALID");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void clampsRoundedNegativeTopDepthInsteadOfRejecting() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "borehole-depth-rounding", "Gauss-Kruger")
                .path("id").asText();
        ObjectNode root = (ObjectNode) objectMapper.readTree(snapshot());
        JsonNode firstHole = root.path("holes").get(0);
        String holeCode = firstHole.path("code").asText();
        ObjectNode firstSegment = (ObjectNode) firstHole.path("segments").get(0);
        // V02 真机样例：xlsx 厚度舍入后 top=-1.9539925233402755E-14。
        firstSegment.put("topDepthM", -1.9539925233402755E-14d);
        firstSegment.put("bottomDepthM", 13.269999999999982d);

        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 6, true),
                objectMapper.writeValueAsBytes(root));

        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        String versionId = json(result).path("data").path("version").path("id").asText();
        JsonNode holes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                admin, projectId, versionId).path("data");
        JsonNode segment = findHole(holes, holeCode).path("segments").get(0);
        assertThat(segment.path("topDepthM").asDouble()).isZero();
        assertThat(segment.path("topElevationM").asDouble())
                .isEqualTo(findHole(holes, holeCode).path("collarZM").asDouble());
    }

    // ------------------------------------------------------------------

    private byte[] snapshot() throws Exception {
        try (InputStream in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            return in.readAllBytes();
        }
    }

    private static JsonNode findHole(JsonNode holes, String code) {
        for (JsonNode hole : holes) {
            if (code.equals(hole.path("code").asText())) {
                return hole;
            }
        }
        throw new AssertionError("未找到钻孔 " + code);
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }
}
