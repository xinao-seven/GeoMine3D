package com.geomine3d.geometry.section;

import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.Geometry;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipFile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SectionV2Test {
    // 独立参照：壳三角面与偏移 1 mm 的平面求交，按全部交段端点划分里程区间。
    // 各区间中点的竖直交点按标高排序、奇偶配对，厚度乘区间宽度累加，不依赖拼环。
    private static final double[][] SOURCE = {
            {207726.4906, 207701.3129, 278067.2025, 278067.3859, 316827.237, 184040.0301, 241471.9418},
            {263902.5474, 263122.3756, 278152.893, 278152.7103, 337253.2324, 143060.8799, 360737.6653},
            {582474.9959, 583164.7821, 453568.3107, 453568.0195, 501036.8888, 577506.9748, 698857.6},
            {254960.4594, 255330.3273, 141439.2049, 141439.1371, 174339.0647, 140276.9955, 178602.1336},
            {38167.2109, 38231.8323, 147007.9753, 147008.0474, 139846.6508, 69764.1731, 77615.0768},
            {13296.7739, 13401.4392, 6321.8371, 6321.8314, 4619.7214, 2035.0835, 2023.2579},
            {41036.9181, 41055.7384, 40990.3728, 40990.3754, 47467.98, 31695.0004, 40276.0847},
            {786978.2898, 787247.8373, 918036.5417, 918036.574, 1128249.6784, 665518.4075, 841643.9891}
    };

    @Test
    void realShellsHaveSimpleRingsAndMatchSource(@TempDir Path dir) throws Exception {
        var archive = Path.of("../deploy-data/deliveries/ch34_C182_delivery_20261221/hybrid_V2.zip");
        String[] codes = {"L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07"};
        double[][] lines = {
                {-409.6,-6400,-409.6,6400}, {-396.8,-6400,-396.8,6400},
                {-6400,0,6400,0}, {6400,0,-6400,0}, {-6500,-4000,6500,4000},
                {-5000,1000,5000,1000}, {-6500,2400,6500,2400}
        };
        var factory = new GeometryFactory();
        Geometry[] occupied = new Geometry[lines.length];
        try (var zip = new ZipFile(archive.toFile())) {
            for (int k = 0; k < codes.length; k++) {
                String entry = "shells/" + codes[k] + "_shell.glb";
                Path file = dir.resolve(codes[k] + ".glb");
                try (var input = zip.getInputStream(zip.getEntry(entry))) {
                    Files.copy(input, file);
                }
                var mesh = GlbReader.read(file, new GlbSource(codes[k], entry));
                for (int i = 0; i < lines.length; i++) {
                    double[] p = lines[i];
                    var plane = SectionGeometry.Plane.of(p[0], p[1], p[2], p[3]);
                    var result = SectionGeometry.intersect(mesh, plane, true, 1149.6585127075148);
                    double area = 0;
                    Geometry shape = factory.createPolygon();
                    String label = codes[k] + " line " + i;
                    for (var ring : result.rings()) {
                        var polygon = factory.createPolygon(ring.vertices().stream()
                                .map(v -> new Coordinate(v.s(), v.z())).toArray(Coordinate[]::new));
                        assertTrue(polygon.isValid(), label);
                        shape = shape.symDifference(polygon);
                        area += ring.hole() ? -polygon.getArea() : polygon.getArea();
                    }
                    // 现有业务规则过滤面积不足 1 m² 的孤环，比较全精度几何而非两位小数报表。
                    assertEquals(SOURCE[k][i], area, 1.0, label);
                    assertEquals(area, shape.getArea(), 0.01, label);
                    if (occupied[i] == null) occupied[i] = shape;
                    else {
                        assertTrue(occupied[i].intersection(shape).getArea() < 1.0, label);
                        occupied[i] = occupied[i].union(shape);
                    }
                }
            }
        }
    }
}
