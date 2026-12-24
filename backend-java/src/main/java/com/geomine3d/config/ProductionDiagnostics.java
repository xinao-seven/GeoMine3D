package com.geomine3d.config;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.geomine3d.controller.modeling.dto.ModelingTaskEvent;
import com.geomine3d.controller.modeling.dto.ModelingTaskView;
import com.geomine3d.controller.packageimport.dto.ImportRunView;
import org.springframework.boot.autoconfigure.jackson.Jackson2ObjectMapperBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;

/** 生产响应也要过滤旧任务已存储的诊断与引擎日志。 */
@Configuration
@Profile("prod")
public class ProductionDiagnostics {
    @JsonIgnoreProperties({"message", "errorMessage", "logSummary", "diagnostics", "engineProfile"})
    private interface TaskSummary {}

    @JsonIgnoreProperties({"errors", "warnings"})
    private interface ImportSummary {}

    @Bean
    Jackson2ObjectMapperBuilderCustomizer redactTaskDiagnostics() {
        return builder -> builder.mixIn(ModelingTaskView.class, TaskSummary.class)
                .mixIn(ModelingTaskEvent.class, TaskSummary.class)
                .mixIn(ImportRunView.class, ImportSummary.class);
    }
}
