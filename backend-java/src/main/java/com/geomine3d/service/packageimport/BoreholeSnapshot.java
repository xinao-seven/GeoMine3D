package com.geomine3d.service.packageimport;

import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 版本绑定的钻孔快照（BREAKDOWN §2.3 BoreholeSnapshot 契约）。
 *
 * <p>W2-03 从冻结的 12-04 SQLite 快照只读导出 12 孔、268 层段；同一份快照文件
 * 的 SHA-256 参与版本去重，因此重导同快照会复用既有版本。
 * Q03 裁决：允许真正无钻孔的 READY 版本，此时使用 {@link #EMPTY_CANONICAL_JSON}
 * 的固定摘要，避免“没有快照”和“空快照”出现两种不稳定表示。</p>
 */
public record BoreholeSnapshot(
        String sourceRef,
        String crsKey,
        List<BoreholeSnapshotHole> holes
) {

    /** 无钻孔版本使用的规范化空快照（固定字节，保证摘要稳定）。 */
    public static final String EMPTY_CANONICAL_JSON =
            "{\"sourceRef\":\"none\",\"holes\":[]}";

    public static final byte[] EMPTY_CANONICAL_BYTES =
            EMPTY_CANONICAL_JSON.getBytes(StandardCharsets.UTF_8);

    public BoreholeSnapshot {
        holes = List.copyOf(holes);
    }

    public int holeCount() {
        return holes.size();
    }

    public int segmentCount() {
        return holes.stream().mapToInt(hole -> hole.segments().size()).sum();
    }

    public boolean isEmpty() {
        return holes.isEmpty();
    }

    public static BoreholeSnapshot emptySnapshot() {
        return new BoreholeSnapshot("none", null, List.of());
    }
}
