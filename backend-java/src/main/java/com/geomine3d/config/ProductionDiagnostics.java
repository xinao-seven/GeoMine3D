package com.geomine3d.config;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.fasterxml.jackson.databind.util.StdConverter;
import com.geomine3d.common.web.ErrorDetail;
import java.util.List;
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

    private interface ImportSummary {
        @JsonSerialize(contentConverter = ImportError.class)
        List<ErrorDetail> errors();

        @JsonSerialize(contentConverter = ImportWarning.class)
        List<String> warnings();
    }

    public static class ImportError extends StdConverter<ErrorDetail, ErrorDetail> {
        @Override
        public ErrorDetail convert(ErrorDetail detail) {
            String reason = switch (String.valueOf(detail.reason())) {
                case "MISSING_CATALOG" -> "缺少交付包目录文件";
                case "MISSING_FILE", "FILE_MISSING", "EMPTY_FILE" -> "交付包文件缺失或为空";
                case "PATH_TRAVERSAL", "DUPLICATE_PATH" -> "文件路径不合法或重复";
                case "PACKAGE_TOO_LARGE", "TOO_MANY_FILES" -> "交付包超过大小或数量限制";
                case "JOB_QUEUE_FULL" -> "导入队列已满，请稍后重试";
                case "ZIP_READ_ERROR" -> "压缩包无法读取";
                default -> "导入失败，请核对目录、模型与钻孔快照，或提供跟踪编号联系管理员";
            };
            return new ErrorDetail(null, null, null, null, null, reason);
        }
    }

    public static class ImportWarning extends StdConverter<String, String> {
        @Override
        public String convert(String warning) {
            if (warning.startsWith("未提供钻孔快照")) return "未提供钻孔快照，版本不含钻孔";
            if (warning.startsWith("包内存在首版未消费")) return "部分辅助文件只计入清单，未登记为资产";
            if (warning.contains("shared_geometry=true")) return "渲染模型与闭合壳共用相同几何";
            return "导入存在提示，请凭跟踪编号联系管理员";
        }
    }

    @Bean
    Jackson2ObjectMapperBuilderCustomizer redactTaskDiagnostics() {
        return builder -> builder.mixIn(ModelingTaskView.class, TaskSummary.class)
                .mixIn(ModelingTaskEvent.class, TaskSummary.class)
                .mixIn(ImportRunView.class, ImportSummary.class);
    }
}
