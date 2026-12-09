package com.geomine3d.geometry.section;

import java.util.List;

/** 结点化后的闭合剖面环，首尾保留同一点。 */
public record SectionRing(List<SectionLine> vertices, double areaM2, int depth,
                          Integer parentIndex, boolean hole) {
    public SectionRing {
        vertices = List.copyOf(vertices);
    }
}
