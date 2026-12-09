package com.geomine3d.geometry.section;

import java.util.List;

/**
 * 拼链后的剖面环。
 *
 * <p>{@code vertices} 是求交得到的<b>全精度</b> (s,z)，用于计算与绘制；
 * {@code roundedVertices} 是逐点 {@code round(.,2)} 后的论文核验口径，
 * 仅用于 Golden 展示，不参与绘制。两者顺序一致，均按 Python 参照保留
 * 原始拼链顺序（尾点可只在 1e-4 键上回到首点，因此不强制重复闭合首点）。</p>
 */
public record SectionRing(List<SectionLine> vertices, List<SectionLine> roundedVertices,
                          double areaM2, int depth, Integer parentIndex, boolean hole) {
    public SectionRing {
        vertices = List.copyOf(vertices);
        roundedVertices = List.copyOf(roundedVertices);
    }
}
