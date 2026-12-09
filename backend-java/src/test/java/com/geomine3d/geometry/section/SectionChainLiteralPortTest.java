package com.geomine3d.geometry.section;

import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbPrimitive;
import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** 正式 U04F2 上直接运行冻结 Python 链直译，输出链面积/段数诊断。 */
class SectionChainLiteralPortTest {
    private static final double AX = 37421672.485, AY = 4300144.085;
    private static final double BX = 37434472.485, BY = 4300144.085;

    @Test
    void formalU04f2LiteralChainCount() throws Exception {
        // 与 tools/golden/generate_golden.py 的 --package 默认值保持一致；
        // CI/本机可用 -Dgeomine3d.package 覆盖。正式包未挂载时应跳过，不能将诊断测试变成构建错误。
        String defaultPackage = "E:/thesis/experiments/models/deliveries/"
                + "hybrid_five_unit_gpr_engineering_20261204/hybrid";
        Path root = Path.of(System.getProperty("geomine3d.package", defaultPackage));
        Path shell = root.resolve("shells/U04F2_shell.glb");
        Assumptions.assumeTrue(Files.isRegularFile(shell),
                "缺少 12-04 正式包 U04F2 壳文件，已跳过：" + shell);
        GlbMesh mesh = GlbReader.read(shell, new GlbSource("U04F2", "shells/U04F2_shell.glb"));
        var plane = SectionGeometry.Plane.of(AX - 37428072.48500001,
                AY - 4300144.084999999, BX - 37428072.48500001,
                BY - 4300144.084999999);
        List<SectionChainLiteralPort.PortSegment> segments = new ArrayList<>();
        int face = 0;
        for (GlbPrimitive primitive : mesh.primitives()) {
            int[] indices = primitive.indices(); double[] positions = primitive.positions();
            for (int i = 0; i < indices.length; i += 3, face++) {
                Point3[] v = new Point3[3]; double[] d = new double[3];
                for (int k = 0; k < 3; k++) {
                    int at = indices[i + k] * 3;
                    v[k] = new Point3(positions[at], positions[at + 1], positions[at + 2]);
                    d[k] = v[k].subtract(plane.anchorOffset()).dot(plane.unitNormal());
                }
                List<Point3> hits = new ArrayList<>();
                for (int k = 0; k < 3; k++) {
                    int j = (k + 1) % 3;
                    if (!((d[k] > 1e-9 && d[j] < -1e-9) || (d[k] < -1e-9 && d[j] > 1e-9))) continue;
                    double t = d[k] / (d[k] - d[j]);
                    hits.add(v[k].add(v[j].subtract(v[k]).multiply(t)));
                }
                if (hits.size() != 2) continue;
                Point3 a = hits.get(0), b = hits.get(1);
                segments.add(new SectionChainLiteralPort.PortSegment(toLine(a, plane), toLine(b, plane)));
            }
        }
        List<SectionChainLiteralPort.Chain> chains = SectionChainLiteralPort.chain(segments);
        System.out.println("U04F2 literal segments=" + segments.size() + " chains=" + chains.size());
        for (int i = 0; i < chains.size(); i++) {
            var chain = chains.get(i);
            var points = chain.points().stream().map(p -> new SectionLine(Math.rint(p.s() * 100) / 100,
                    Math.rint((p.z() + 1149.6585127075148) * 100) / 100)).toList();
            System.out.println("literal chain " + i + " segments=" + chain.segmentIndices().size()
                    + " area=" + Math.abs(area(points)));
        }
    }

    private static SectionLine toLine(Point3 p, SectionGeometry.Plane plane) {
        return new SectionLine(p.subtract(plane.a()).dot(plane.unitAlong()), p.z(), p.x(), p.y(), p.z());
    }
    private static double area(List<SectionLine> points) {
        double result = 0; for (int i = 0; i < points.size(); i++) {
            var a = points.get(i); var b = points.get((i + 1) % points.size());
            result += a.s() * b.z() - b.s() * a.z();
        } return result / 2;
    }
}
