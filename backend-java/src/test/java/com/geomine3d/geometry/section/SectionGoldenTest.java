package com.geomine3d.geometry.section;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * W3-01 冻结 Golden 的 Java 逐对象对照。
 * 正式输入不在仓库中时测试自动跳过；CI/业主验收机通过 -Dgeomine3d.package 指定包根目录。
 */
class SectionGoldenTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final double AX = 37421672.485, AY = 4300144.085;
    private static final double BX = 37434472.485, BY = 4300144.085;

    @Test
    void allEightShellsMatchFrozenGolden() throws Exception {
        Path packageRoot = Path.of(System.getProperty("geomine3d.package", ""));
        Assumptions.assumeTrue(Files.isDirectory(packageRoot), "-Dgeomine3d.package 未指定正式 12-04 包，跳过");
        Path goldenPath = Path.of("src/test/resources/golden/section-bb-prime.json");
        JsonNode golden = JSON.readTree(Files.readString(goldenPath));
        JsonNode origin = JSON.readTree(Files.readString(Path.of("src/test/resources/golden/input-manifest.json")))
                .path("package").path("originRestore");
        double xOrigin = origin.path("xOriginM").asDouble();
        double yOrigin = origin.path("yOriginM").asDouble();
        double zOrigin = origin.path("zOriginM").asDouble();
        System.out.println("origin=" + xOrigin + "," + yOrigin + "," + zOrigin);
        // GLB 顶点为局部工程坐标，剖面端点先按同一原点平移；结果 z 再恢复真实标高。
        SectionGeometry.Plane plane = SectionGeometry.Plane.of(AX - xOrigin, AY - yOrigin,
                BX - xOrigin, BY - yOrigin);
        List<String> report = new ArrayList<>();
        double total = 0;
        for (JsonNode expected : golden.path("objects")) {
            String code = expected.path("objectCode").asText();
            Path shell = packageRoot.resolve("shells").resolve(code + "_shell.glb");
            Assumptions.assumeTrue(Files.isRegularFile(shell), "缺少壳：" + shell);
            GlbMesh mesh = GlbReader.read(shell, new GlbSource(code, "shells/" + code + "_shell.glb"));
            if (code.equals("L01")) {
                var prim = mesh.primitives().get(0);
                System.out.println("java verts=" + prim.vertexCount() + " faces=" + prim.triangleCount()
                        + " p0=" + java.util.Arrays.toString(java.util.Arrays.copyOf(prim.positions(), 9))
                        + " i0=" + java.util.Arrays.toString(java.util.Arrays.copyOf(prim.indices(), 15)));
            }
            SectionGeometry.Result actual = SectionGeometry.intersect(mesh, plane, true, zOrigin);
            System.out.println(code + " tri=" + actual.triangleCount() + " seg=" + actual.segmentCount() + " rings=" + actual.rings().size());
            assertEquals(expected.path("ringCount").asInt(), actual.rings().size(), code + " 环数不一致");
            double expectedArea = expected.path("netAreaM2").asDouble();
            double relative = Math.abs(actual.netAreaM2() - expectedArea) / Math.abs(expectedArea);
            assertTrue(relative <= 1e-6, code + " 面积相对差=" + relative);
            assertTrue(actual.rings().stream().allMatch(r -> r.areaM2() >= SectionGeometry.AREA_FILTER_M2));
            report.add("| " + code + " | " + actual.rings().size() + " | " + expectedArea + " | "
                    + actual.netAreaM2() + " | " + relative + " |");
            total += actual.netAreaM2();
        }
        System.out.println("\nGolden section difference table\n| object | rings | golden m2 | java m2 | relative diff |\n|---|---:|---:|---:|---:|\n"
                + String.join("\n", report) + "\n| TOTAL | | | " + total + " | |");
    }
}
