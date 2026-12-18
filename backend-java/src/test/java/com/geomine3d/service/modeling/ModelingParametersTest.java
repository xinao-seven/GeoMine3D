package com.geomine3d.service.modeling;

import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 论文口径默认值（V02 P1-1）。
 *
 * <p>引擎把 {@code margin} 解释为“冻结范围之外的额外外扩”，论文 12-04 口径固定为 0。
 * Java/前端默认值必须与引擎一致，否则默认运行产物 {@code thesisProfile=false}，
 * 而 UI 仍显示“论文口径”。</p>
 */
class ModelingParametersTest {

    @Test
    void defaultsMatchPaperCaliberIncludingZeroMargin() {
        ModelingParameters defaults = ModelingParameters.defaults();

        assertThat(defaults.gridSpacing()).isEqualTo(200.0d);
        assertThat(defaults.margin()).isZero();
        assertThat(defaults.pinchThreshold()).isEqualTo(0.15d);
        assertThat(defaults.displayScale()).isEqualTo(20.0d);
        assertThat(defaults.externalCorrections()).isEqualTo("on");
        assertThat(defaults.toMap())
                .containsEntry("gridSpacing", 200.0d)
                .containsEntry("margin", 0.0d)
                .containsEntry("pinchThreshold", 0.15d)
                .containsEntry("displayScale", 20.0d)
                .containsEntry("externalCorrections", "on");
    }

    @Test
    void missingFieldsFallBackToZeroMarginSoExecutorWritesPaperDefaults() {
        // M03 执行器用 task.parameters().toMap() 生成 params.json；
        // 请求未带 margin 时必须写 0，而不是旧默认 200。
        assertThat(ModelingParameters.fromMap(Map.of()).margin()).isZero();
        assertThat(ModelingParameters.fromMap(Map.of("gridSpacing", 200)).toMap())
                .containsEntry("margin", 0.0d);
    }

    @Test
    void explicitNonZeroMarginRemainsSupportedButIsNotDefault() {
        ModelingParameters custom = ModelingParameters.fromMap(Map.of("margin", 200));

        assertThat(custom.margin()).isEqualTo(200.0d);
        assertThat(custom.margin()).isNotEqualTo(ModelingParameters.DEFAULT_MARGIN);
    }
}
