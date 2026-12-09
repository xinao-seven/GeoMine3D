package com.geomine3d.geometry.glb;

/**
 * 流式校验结果：不把顶点/索引数组整体留在内存，只返回计数与包围盒。
 * W2-01 导入校验使用该结果，避免大包把堆内存打满。
 */
public record GlbSummary(
        GlbSource source,
        long vertexCount,
        long triangleCount,
        int primitiveCount,
        double[] min,
        double[] max
) {
}
