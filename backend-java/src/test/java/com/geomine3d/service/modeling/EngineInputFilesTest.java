package com.geomine3d.service.modeling;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 引擎任务目录表头必须使用 Python 可识别的 name/hole 别名。 */
class EngineInputFilesTest {

    @Test
    void writesEngineDialectHeadersAndRows() {
        NormalizedBorehole hole = new NormalizedBorehole("B001", 37_428_000.5d, 4_300_100.25d,
                1200.0d, 21.5d, ModelingContract.TOTAL_DEPTH_SOURCE_DERIVED,
                List.of(new NormalizedInterval("B001", "泥岩", 0.0d, 18.0d),
                        new NormalizedInterval("B001", "煤3-1", 18.0d, 21.5d)));

        String location = EngineInputFiles.locationCsv(List.of(hole));
        String strata = EngineInputFiles.strataCsv(List.of(hole));

        assertThat(location.lines().findFirst().orElseThrow())
                .isEqualTo("name,x,y,z");
        assertThat(location).contains("B001,37428000.5,4300100.25,1200");
        assertThat(strata.lines().findFirst().orElseThrow())
                .isEqualTo("hole,layer,top_depth,bottom_depth");
        assertThat(strata).contains("B001,泥岩,0,18")
                .contains("B001,煤3-1,18,21.5");
    }

    @Test
    void rejectsUnsupportedContractParameters() {
        assertThatThrownBy(() -> ModelingParameters.fromMap(
                java.util.Map.of("gridSpacing", "200")))
                .hasMessageContaining("gridSpacing");
        assertThatThrownBy(() -> ModelingParameters.fromMap(
                java.util.Map.of("displayScale", 0)))
                .hasMessageContaining("displayScale");
    }

    @Test
    void parsesDefaultsAndBooleanCorrections() {
        assertThat(ModelingParameters.fromMap(java.util.Map.of()).toMap())
                .containsEntry("gridSpacing", 200.0d)
                .containsEntry("externalCorrections", "on");
        assertThat(ModelingParameters.fromMap(
                java.util.Map.of("externalCorrections", false)).externalCorrections())
                .isEqualTo("off");
        assertThat(ModelingParameters.fromMap(
                java.util.Map.of("externalCorrections", "OFF")).externalCorrections())
                .isEqualTo("off");
    }
}
