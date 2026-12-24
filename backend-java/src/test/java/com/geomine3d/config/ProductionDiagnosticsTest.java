package com.geomine3d.config;

import com.geomine3d.common.web.ErrorDetail;
import com.geomine3d.controller.packageimport.dto.ImportRunView;
import org.junit.jupiter.api.Test;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;
import java.util.List;
import static org.assertj.core.api.Assertions.assertThat;

class ProductionDiagnosticsTest {
    @Test void keepsSafeSummariesOnly() throws Exception {
        var builder = new Jackson2ObjectMapperBuilder();
        new ProductionDiagnostics().redactTaskDiagnostics().customize(builder);
        var mapper = builder.build();
        var view = new ImportRunView("1", "2", "FAILED", null, false,
                List.of("包内存在首版未消费的辅助文件 /private", "private"),
                List.of(new ErrorDetail("private", "private", "/private", "private", "private", "MISSING_CATALOG"),
                        new ErrorDetail(null, null, null, null, null, "private")),
                50, "FAILED", null, null, "trace");
        String json = mapper.writeValueAsString(view);
        assertThat(json).contains("缺少交付包目录文件", "部分辅助文件", "trace").doesNotContain("private");
    }
}
