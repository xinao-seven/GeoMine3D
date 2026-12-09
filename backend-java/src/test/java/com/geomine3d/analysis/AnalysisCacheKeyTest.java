package com.geomine3d.analysis;

import com.geomine3d.domain.analysis.AnalysisCacheKey;
import com.geomine3d.domain.analysis.AnalysisModels.Point2;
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

    @Test
    void sameInputsProduceSameFingerprint() {
        AnalysisCacheKey.Key first = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM);
        AnalysisCacheKey.Key second = AnalysisCacheKey.section(7L,
                new Point2(A.x(), A.y()), new Point2(B.x(), B.y()), 300.0, ALGORITHM);
        assertThat(second.fingerprint()).isEqualTo(first.fingerprint());
        assertThat(first.fingerprint()).hasSize(64);
    }

    @Test
    void swappingEndpointsChangesFingerprint() {
        // A→B 与 B→A 的里程、左法向和偏距符号都相反，必须是两个结果。
        assertThat(AnalysisCacheKey.section(7L, B, A, 300.0, ALGORITHM).fingerprint())
                .isNotEqualTo(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM).fingerprint());
    }

    @Test
    void anyEndpointChangeChangesFingerprint() {
        AnalysisCacheKey.Key base = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM);
        assertThat(AnalysisCacheKey.section(7L, new Point2(A.x() + 0.001, A.y()), B, 300.0,
                ALGORITHM).fingerprint()).isNotEqualTo(base.fingerprint());
        assertThat(AnalysisCacheKey.section(7L, A, new Point2(B.x(), B.y() - 0.001), 300.0,
                ALGORITHM).fingerprint()).isNotEqualTo(base.fingerprint());
    }

    @Test
    void corridorWidthChangeChangesFingerprint() {
        assertThat(AnalysisCacheKey.corridor(7L, A, B, 301.0, ALGORITHM).fingerprint())
                .isNotEqualTo(AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM).fingerprint());
    }

    @Test
    void modelVersionOrAlgorithmChangeChangesFingerprint() {
        AnalysisCacheKey.Key base = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM);
        assertThat(AnalysisCacheKey.section(8L, A, B, 300.0, ALGORITHM).fingerprint())
                .isNotEqualTo(base.fingerprint());
        assertThat(AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM + "-next").fingerprint())
                .isNotEqualTo(base.fingerprint());
    }

    @Test
    void kindSeparatesSectionCorridorAndVirtual() {
        AnalysisCacheKey.Key section = AnalysisCacheKey.section(7L, A, B, 300.0, ALGORITHM);
        AnalysisCacheKey.Key corridor = AnalysisCacheKey.corridor(7L, A, B, 300.0, ALGORITHM);
        AnalysisCacheKey.Key virtual = AnalysisCacheKey.virtualBorehole(7L, A, ALGORITHM);
        assertThat(section.fingerprint()).isNotEqualTo(corridor.fingerprint());
        assertThat(virtual.fingerprint()).isNotEqualTo(section.fingerprint());
    }

    @Test
    void negativeZeroIsNormalized() {
        assertThat(AnalysisCacheKey.section(7L, new Point2(-0.0, 0.0), B, 300.0, ALGORITHM)
                .fingerprint())
                .isEqualTo(AnalysisCacheKey.section(7L, new Point2(0.0, -0.0), B, 300.0,
                        ALGORITHM).fingerprint());
    }

    @Test
    void nonFiniteCoordinatesAreRejected() {
        assertThatThrownBy(() -> AnalysisCacheKey.section(7L,
                new Point2(Double.NaN, 0.0), B, 300.0, ALGORITHM))
                .hasMessageContaining("有限");
    }
}
