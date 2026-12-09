package com.geomine3d.geometry.glb;

import java.util.List;

/**
 * GLB 解析结果（供 W3 求交复用）。
 *
 * @param source     来源（对象编码 + 包内相对路径）
 * @param primitives 场景可达的全部 indexed TRIANGLES primitive
 */
public record GlbMesh(GlbSource source, List<GlbPrimitive> primitives) {

    public GlbMesh {
        primitives = List.copyOf(primitives);
    }

    public long vertexCount() {
        return primitives.stream().mapToLong(GlbPrimitive::vertexCount).sum();
    }

    public long triangleCount() {
        return primitives.stream().mapToLong(GlbPrimitive::triangleCount).sum();
    }
}
