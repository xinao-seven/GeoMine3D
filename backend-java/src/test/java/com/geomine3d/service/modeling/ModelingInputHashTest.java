package com.geomine3d.service.modeling;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;

/** 输入哈希覆盖完整输入且稳定，用于进行中任务去重。 */
class ModelingInputHashTest {

    @Test
    void sameInputsProduceSameHash() {
        byte[] location = "name,x,y,z\nA,1,2,3\n".getBytes(StandardCharsets.UTF_8);
        byte[] strata = "hole,layer,top,bottom\nA,泥岩,0,5\n".getBytes(StandardCharsets.UTF_8);
        byte[] params = "{\"gridSpacing\":200}".getBytes(StandardCharsets.UTF_8);

        assertThat(ModelingInputHash.compute(location, strata, null, null, params))
                .isEqualTo(ModelingInputHash.compute(location, strata, null, null, params));
    }

    @Test
    void anyInputChangeChangesHash() {
        byte[] location = "name,x,y,z\nA,1,2,3\n".getBytes(StandardCharsets.UTF_8);
        byte[] strata = "hole,layer,top,bottom\nA,泥岩,0,5\n".getBytes(StandardCharsets.UTF_8);
        String baseline = ModelingInputHash.compute(location, strata, null, null,
                new byte[]{'p'});

        assertThat(ModelingInputHash.compute(
                "name,x,y,z\nA,1,2,4\n".getBytes(StandardCharsets.UTF_8), strata, null, null,
                new byte[]{'p'})).isNotEqualTo(baseline);
        assertThat(ModelingInputHash.compute(location, strata,
                new byte[]{'t'}, null, new byte[]{'p'})).isNotEqualTo(baseline);
        assertThat(ModelingInputHash.compute(location, strata, null, null,
                new byte[]{'q'})).isNotEqualTo(baseline);
    }
}
