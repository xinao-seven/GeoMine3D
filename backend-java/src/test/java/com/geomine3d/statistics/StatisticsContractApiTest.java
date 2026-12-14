package com.geomine3d.statistics;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.GlbFixtures;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

import java.io.InputStream;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * P6 契约：工作台统计与白底出图复用的 Java 同版本接口输入口径。
 *
 * <p>P6 的 4 KPI / 2 直方图聚合在前端完成，本测试只锁定 Java 侧输入：
 * 资产接口只返回地层类 model_assets（辅助模型走独立接口），地层名称可按目录去重；
 * 钻孔接口默认返回版本原生快照（12 孔 / 268 段），可提供层厚与孔口高程原始字段。</p>
 */
class StatisticsContractApiTest extends AbstractApiTest {

    private static final String SNAPSHOT_PATH =
            "boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json";

    @Test
    void strataAssetsAndBoreholeSnapshotSupplyP6KpiAndHistogramInputs() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "p6-statistics-inputs", "Gauss-Kruger")
                .path("id").asText();
        JsonNode imported = json(importPackage(admin, projectId, threeStrataPackage(), snapshot()))
                .path("data");
        String versionId = imported.path("version").path("id").asText();

        JsonNode assets = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, projectId, versionId).path("data");
        assertThat(assets.size()).isEqualTo(3);
        Set<String> layerNames = new HashSet<>();
        for (JsonNode asset : assets) {
            assertThat(asset.path("kind").asText()).isIn("explicit", "implicit");
            layerNames.add(asset.path("name").asText());
        }
        // 3 个地层对象名称各异 → 按目录名称去重仍为 3。
        assertThat(layerNames).hasSize(3);

        JsonNode holes = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                admin, projectId, versionId).path("data");
        assertThat(holes.size()).isEqualTo(12);
        int segments = 0;
        int thicknessValid = 0;
        int collarValid = 0;
        for (JsonNode hole : holes) {
            if (hole.hasNonNull("collarZM")) collarValid++;
            for (JsonNode segment : hole.path("segments")) {
                segments++;
                double top = segment.path("topDepthM").asDouble();
                double bottom = segment.path("bottomDepthM").asDouble();
                // 层厚口径 bottomDepthM − topDepthM（真实 0 厚度同样计为有效样本）。
                double thickness = bottom - top;
                if (Double.isFinite(thickness)) thicknessValid++;
            }
        }
        assertThat(segments).isEqualTo(268);
        assertThat(thicknessValid).isEqualTo(268);
        assertThat(collarValid).isEqualTo(12);

        // 辅助模型不混入地质资产列表：独立接口当前为空，资产仍为 3。
        JsonNode auxiliary = getJson("/api/v1/projects/{p}/versions/{v}/auxiliary-models",
                admin, projectId, versionId).path("data");
        assertThat(auxiliary).isEmpty();
        JsonNode assetsAfter = getJson("/api/v1/projects/{p}/versions/{v}/assets",
                admin, projectId, versionId).path("data");
        assertThat(assetsAfter.size()).isEqualTo(3);
    }

    @Test
    void nativeSnapshotRemainsTwelveHolesWhileVersionResourceScopeIsExplicit() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "p6-statistics-snapshot", "Gauss-Kruger")
                .path("id").asText();
        JsonNode imported = json(importPackage(admin, projectId, threeStrataPackage(), snapshot()))
                .path("data");
        String versionId = imported.path("version").path("id").asText();

        // 未挂接资源来源时默认快照 = 12/268，RESOURCE 也回退同一快照，来源切换需显式绑定。
        JsonNode snapshotRows = getJson("/api/v1/projects/{p}/versions/{v}/boreholes",
                admin, projectId, versionId).path("data");
        JsonNode resourceRows = getJson("/api/v1/projects/{p}/versions/{v}/boreholes?scope=RESOURCE",
                admin, projectId, versionId).path("data");
        assertThat(snapshotRows.size()).isEqualTo(12);
        assertThat(resourceRows.size()).isEqualTo(12);
        int snapshotSegments = 0;
        for (JsonNode hole : snapshotRows) snapshotSegments += hole.path("segments").size();
        assertThat(snapshotSegments).isEqualTo(268);
        assertThat(imported.path("version").path("boreholeSnapshotSha256").asText()).hasSize(64);
    }

    private byte[] snapshot() throws Exception {
        try (InputStream in = new ClassPathResource(SNAPSHOT_PATH).getInputStream()) {
            return in.readAllBytes();
        }
    }

    private PackageFixtures.SyntheticPackage threeStrataPackage() {
        List<PackageFixtures.LayerSpec> layers = List.of(
                new PackageFixtures.LayerSpec("L01", 1, "风积砂层", "explicit", "#ead4aa",
                        "L01.glb", "shells/L01_shell.glb"),
                new PackageFixtures.LayerSpec("L02", 2, "土层", "implicit", "#ad7954",
                        "L02.glb", "shells/L02_shell.glb"),
                new PackageFixtures.LayerSpec("L06", 3, "煤3-1", "explicit", "#30343b",
                        "L06.glb", "shells/L06_shell.glb"));
        LinkedHashMap<String, byte[]> files = new LinkedHashMap<>();
        files.put(PackageFixtures.CATALOG, PackageFixtures.catalog(layers, "p6-statistics"));
        for (PackageFixtures.LayerSpec layer : layers) {
            byte[] bytes = GlbFixtures.valid((byte) layer.index(), (byte) 3, (byte) 5);
            files.put(layer.renderPath(), bytes);
            files.put(layer.shellPath(), bytes);
        }
        return new PackageFixtures.SyntheticPackage(files);
    }
}
