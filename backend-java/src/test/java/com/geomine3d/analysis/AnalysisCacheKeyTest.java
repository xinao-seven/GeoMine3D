package com.geomine3d.analysis;

import com.geomine3d.service.analysis.AnalysisCacheKey;
import com.geomine3d.service.analysis.AnalysisModels.Point2;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * W4-04 指纹口径：只有决定结果的输入参与键；任一参数变化都必须换键。
 */
class AnalysisCacheKeyTest {

    private static final Point2 A = new Point2(37421672.485, 4300144.085);
    private static final Point2 B = new Point2(37434472.485, 4300144.085);
    private static final String ALGORITHM = "frozen-python-section-v1";
    private static final String REVISION = "0.1.0-W1";
    private static final String NEXT_REVISION = "0.1.0-W2";

    @Test
    void sameInputsProduceSameFingerprint() {
        AnalysisCacheKey.Key first = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION);
        AnalysisCacheKey.Key second = AnalysisCacheKey.section(7L,
                new Point2(A.x(), A.y()), new Point2(B.x(), B.y()), 300.0, ALGORITHM, REVISION);
        assertThat(second.fingerprint()).isEqualTo(first.fingerprint());
        assertThat(first.fingerprint()).hasSize(64);
    }

    @Test
    void swappingEndpointsChangesFingerprint() {
        // A→B 与 B→A 的里程、左法向和偏距符号都相反，必须是两个结果。
        assertThat(AnalysisCacheKey.section(7L, B, A, 300.0, ALGORITHM, REVISION).fingerprint())
                .isNotEqualTo(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION)
                        .fingerprint());
    }

    @Test
    void anyEndpointChangeChangesFingerprint() {
        AnalysisCacheKey.Key base = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION);
        assertThat(AnalysisCacheKey.section(7L, new Point2(A.x() + 0.001, A.y()), B, 300.0,
                ALGORITHM, REVISION).fingerprint()).isNotEqualTo(base.fingerprint());
        assertThat(AnalysisCacheKey.section(7L, A, new Point2(B.x(), B.y() - 0.001), 300.0,
                ALGORITHM, REVISION).fingerprint()).isNotEqualTo(base.fingerprint());
    }

    @Test
    void corridorWidthChangeChangesFingerprint() {
        assertThat(AnalysisCacheKey.corridor(7L, A, B, 301.0, ALGORITHM, REVISION).fingerprint())
                .isNotEqualTo(AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM, REVISION)
                        .fingerprint());
    }

    @Test
    void modelVersionOrAlgorithmChangeChangesFingerprint() {
        AnalysisCacheKey.Key base = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION);
        assertThat(AnalysisCacheKey.section(8L, A, B, 300.0, ALGORITHM, REVISION).fingerprint())
                .isNotEqualTo(base.fingerprint());
        assertThat(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM + "-next", REVISION)
                .fingerprint()).isNotEqualTo(base.fingerprint());
    }

    @Test
    void implementationRevisionChangeChangesFingerprint() {
        // 算法名不变、实现版本变化（发布新代码）也必须换键，避免 W4-05 的 1 ULP 旧缓存。
        AnalysisCacheKey.Key base = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION);
        AnalysisCacheKey.Key next = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM,
                NEXT_REVISION);
        assertThat(next.fingerprint()).isNotEqualTo(base.fingerprint());
        assertThat(next.canonical()).contains("|algorithm=" + ALGORITHM)
                .contains("|revision=" + NEXT_REVISION);
        assertThat(base.canonical()).contains("|algorithm=" + ALGORITHM)
                .contains("|revision=" + REVISION);
        // 三类结果都带实现版本维度。
        assertThat(AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM, NEXT_REVISION)
                .fingerprint())
                .isNotEqualTo(AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM, REVISION)
                        .fingerprint());
        assertThat(AnalysisCacheKey.virtualBorehole(7L, A, ALGORITHM, NEXT_REVISION).fingerprint())
                .isNotEqualTo(AnalysisCacheKey.virtualBorehole(7L, A, ALGORITHM, REVISION)
                        .fingerprint());
    }

    @Test
    void blankRevisionNormalizesToUnknown() {
        assertThat(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, "  ").canonical())
                .contains("|revision=unknown")
                .isEqualTo(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, null).canonical());
    }

    @Test
    void kindSeparatesSectionCorridorAndVirtual() {
        AnalysisCacheKey.Key section = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM, REVISION);
        AnalysisCacheKey.Key corridor = AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM,
                REVISION);
        AnalysisCacheKey.Key virtual = AnalysisCacheKey.virtualBorehole(7L, A, ALGORITHM, REVISION);
        assertThat(section.fingerprint()).isNotEqualTo(corridor.fingerprint());
        assertThat(virtual.fingerprint()).isNotEqualTo(section.fingerprint());
    }

    @Test
    void negativeZeroIsNormalized() {
        assertThat(AnalysisCacheKey.section(7L, new Point2(-0.0, 0.0), B, 300.0, ALGORITHM,
                REVISION).fingerprint())
                .isEqualTo(AnalysisCacheKey.section(7L, new Point2(0.0, -0.0), B, 300.0,
                        ALGORITHM, REVISION).fingerprint());
    }

    @Test
    void nonFiniteCoordinatesAreRejected() {
        assertThatThrownBy(() -> AnalysisCacheKey.section(7L,
                new Point2(Double.NaN, 0.0), B, 300.0, ALGORITHM, REVISION))
                .hasMessageContaining("有限");
    }
}
