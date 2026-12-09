package com.geomine3d.api.common;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** OpenAPI 文档入口：/v3/api-docs，Swagger UI：/swagger-ui.html。 */
@Configuration
public class OpenApiConfig {

    @Bean
    public OpenAPI geoMineOpenApi() {
        return new OpenAPI()
                .info(new Info()
                        .title("GeoMine3D Java Backend")
                        .version("W6")
                        .description("项目、模型版本、资产、JWT/RBAC；W4 分析接口要求显式 modelVersionId，"
                                + "接受任意 READY 版本（含历史版本），草稿拒绝并返回可定位错误。"
                                + "W6-01 剖面书签：ADMIN/EDITOR 可保存并管理自己的书签，VIEWER 只读（Q08），"
                                + "ADMIN 可读全部以便审计；书签固定模型版本，旧书签始终读原版本。"))
                .components(new Components().addSecuritySchemes("bearerAuth",
                        new SecurityScheme()
                                .type(SecurityScheme.Type.HTTP)
                                .scheme("bearer")
                                .bearerFormat("JWT")))
                .addSecurityItem(new SecurityRequirement().addList("bearerAuth"));
    }
}
