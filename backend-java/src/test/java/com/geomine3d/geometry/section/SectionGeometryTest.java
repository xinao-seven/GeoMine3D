package com.geomine3d.geometry.section;

import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbPrimitive;
import com.geomine3d.geometry.glb.GlbSource;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

class SectionGeometryTest {
    @Test
    void intersectsBoxAndBuildsOneAreaRing() {
        // x=[0,10], y=[-1,1], z=[100,110] 的封闭盒；剖面沿 x 轴，偏移 1 mm。
        double[] p = {
                0,-1,100, 10,-1,100, 10,1,100, 0,1,100,
                0,-1,110, 10,-1,110, 10,1,110, 0,1,110
        };
        int[] i = {
                0,1,2, 0,2,3, 4,6,5, 4,7,6,
                0,4,5, 0,5,1, 3,2,6, 3,6,7,
                0,3,7, 0,7,4, 1,5,6, 1,6,2
        };
        GlbPrimitive primitive = new GlbPrimitive(p, i, new double[]{0,-1,100}, new double[]{10,1,110});
        SectionGeometry.Result result = SectionGeometry.intersect(
                new GlbMesh(new GlbSource("TEST", "box.glb"), List.of(primitive)),
                SectionGeometry.Plane.of(0, 0, 10, 0), true);
        assertEquals(1, result.rings().size());
        assertEquals(100.0, result.netAreaM2(), 1e-8);
        assertEquals(12, result.triangleCount());
    }
}
