package com.geomine3d.geometry.glb;

import java.util.Arrays;

/**
 * 一个已解析的 indexed TRIANGLES primitive。
 *
 * <p>坐标保持 GLB 内的 Z-up 局部米制，读取时由 float32 提升为 double，
 * 不做原点平移、Y-up 或 20× 显示缩放——这些都属于消费方的显示变换
 * （见 {@code geometry/package-info.java}）。</p>
 *
 * @param positions 顶点坐标，按 {@code [x0,y0,z0, x1,y1,z1, ...]} 紧密排列
 * @param indices   三角形索引，长度为 3 的倍数
 * @param min       包围盒最小值 {@code [x,y,z]}
 * @param max       包围盒最大值 {@code [x,y,z]}
 */
public record GlbPrimitive(double[] positions, int[] indices, double[] min, double[] max) {

    public GlbPrimitive {
        if (positions.length % 3 != 0) {
            throw new IllegalArgumentException("positions 长度必须是 3 的倍数");
        }
        if (indices.length % 3 != 0) {
            throw new IllegalArgumentException("indices 长度必须是 3 的倍数");
        }
        min = Arrays.copyOf(min, 3);
        max = Arrays.copyOf(max, 3);
    }

    public int vertexCount() {
        return positions.length / 3;
    }

    public int triangleCount() {
        return indices.length / 3;
    }
}
