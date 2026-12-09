package com.geomine3d.geometry.vtu;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * W3-04 壳/VTU 独立对照：按冻结 QA 口径（局部 Y=0 平面）切片。
 * QA 生产者：E:/thesis/experiments/scripts/chapter05/check_section_geometry_20261204.py
 * 其 VTU 侧为 pyvista slice(normal=(0,1,0), origin=(0,0,0))，逐对象 code 直接读 vtu/{code}.vtu。
 */
class VtuSliceGoldenTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void eightVtuSliceAreasMatchQa() throws Exception {
        Path root = Path.of(System.getProperty("geomine3d.package", ""));
        Assumptions.assumeTrue(Files.isDirectory(root.resolve("vtu")), "缺少正式 12-04 包 VTU");
        JsonNode golden = JSON.readTree(Files.readString(Path.of("src/test/resources/golden/section-bb-prime.json")));
        double shellTotal = 0, vtuTotal = 0;
        StringBuilder rows = new StringBuilder();
        for (JsonNode obj : golden.path("objects")) {
            String code = obj.path("objectCode").asText();
            Path vtuFile = root.resolve("vtu").resolve(code + ".vtu");
            Assumptions.assumeTrue(Files.isRegularFile(vtuFile), "缺少 VTU：" + vtuFile);
            VtuReader.Grid grid = VtuReader.read(vtuFile);
            double vtu = VtuSliceArea.sum(grid, new VtuSliceArea.Plane(0.0));
            double shell = obj.path("netAreaM2").asDouble();
            shellTotal += shell; vtuTotal += vtu;
            rows.append("| ").append(code).append(" | ").append(vtu).append(" | ").append(shell)
                    .append(" | ").append((shell - vtu) / vtu).append(" |\n");
        }
        System.out.println("\nVTU slice table\n| object | vtu m2 | shell m2 | (shell-vtu)/vtu |\n|---|---:|---:|---:|\n"
                + rows + "| TOTAL | " + vtuTotal + " | " + shellTotal + " | " + (shellTotal - vtuTotal) / vtuTotal + " |");
        // 论文 QA 锚（section_geometry_check.json）：总量 2262887.35，相对差 -3.17e-6。
        assertEquals(2262887.35, vtuTotal, 1.0);
        assertEquals(-3.17e-6, (shellTotal - vtuTotal) / vtuTotal, 2e-8);
    }
}
