package com.geomine3d.service.modeling.engine;

import com.geomine3d.service.modeling.ModelingTaskErrors;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** 引擎退出码映射：2/3 输入错误，其余非零与超时为引擎失败。 */
class EngineExitCodesTest {

    @Test
    void mapsInputErrorsToInputInvalid() {
        assertThat(EngineExitCodes.inputInvalid(2)).isTrue();
        assertThat(EngineExitCodes.inputInvalid(3)).isTrue();
        assertThat(EngineExitCodes.taskErrorCode(2, false))
                .isEqualTo(ModelingTaskErrors.INPUT_INVALID);
        assertThat(EngineExitCodes.taskErrorCode(3, false))
                .isEqualTo(ModelingTaskErrors.INPUT_INVALID);
        assertThat(EngineExitCodes.reason(3, false)).isEqualTo("ENGINE_INPUT_INVALID");
    }

    @Test
    void mapsOtherFailuresAndTimeoutToEngineFailed() {
        for (int exit : new int[]{1, 4, 5, 6, 7, -1}) {
            assertThat(EngineExitCodes.taskErrorCode(exit, false))
                    .isEqualTo(ModelingTaskErrors.ENGINE_FAILED);
        }
        assertThat(EngineExitCodes.taskErrorCode(0, true))
                .isEqualTo(ModelingTaskErrors.ENGINE_FAILED);
        assertThat(EngineExitCodes.reason(0, true)).isEqualTo("ENGINE_TIMEOUT");
        assertThat(EngineExitCodes.reason(7, false)).isEqualTo("ENGINE_OUTPUT_EXISTS");
        assertThat(EngineExitCodes.reason(9, false)).isEqualTo("ENGINE_EXIT_9");
    }
}
