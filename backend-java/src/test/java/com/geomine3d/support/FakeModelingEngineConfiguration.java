package com.geomine3d.support;

import com.geomine3d.service.modeling.engine.ModelingEngineRunner;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/** 契约测试注入假引擎；application-test.yml 中的 enabled=false 关闭真实 Docker 执行器。 */
@TestConfiguration
public class FakeModelingEngineConfiguration {

    @Bean
    @Primary
    public ModelingEngineRunner fakeModelingEngineRunner() {
        return FakeModelingEngineRunner.instance();
    }
}
