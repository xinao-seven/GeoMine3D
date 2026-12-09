package com.geomine3d.api.common;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.headers.Header;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.media.ArraySchema;
import io.swagger.v3.oas.models.media.ObjectSchema;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.responses.ApiResponses;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.springdoc.core.customizers.OperationCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * OpenAPI 文档入口：/v3/api-docs，Swagger UI：/swagger-ui.html。
 *
 * <p>所有控制器由 springdoc 自动收录；这里额外补齐两项文档契约：</p>
 * <ul>
 *   <li>统一错误信封 {@code {code,message,details,traceId}} 的 Schema；</li>
 *   <li>给每个业务操作挂上统一的 4xx/5xx 响应说明与 {@code X-Trace-Id} 响应头，
 *       使错误结构在文档中集中可查，而不是散落在各 Controller。</li>
 * </ul>
 */
@Configuration
public class OpenApiConfig {

    private static final String ERROR_SCHEMA_REF = "#/components/schemas/ApiError";

    @Bean
    public OpenAPI geoMineOpenApi() {
        return new OpenAPI()
                .info(new Info()
                        .title("GeoMine3D Java Backend")
                        .version("W7")
                        .description("项目、模型版本、资产、JWT/RBAC、交付包导入、发布/回滚、钻孔快照、"
                                + "审计、W4 剖面/走廊/虚拟孔分析与 W6 剖面书签。"
                                + "W4 分析接口要求显式 modelVersionId，接受任意 READY 版本（含历史版本），"
                                + "草稿拒绝并返回可定位错误。"
                                + "W6-01 剖面书签：ADMIN/EDITOR 可保存并管理自己的书签，VIEWER 只读（Q08），"
                                + "ADMIN 可读全部以便审计；书签固定模型版本，旧书签始终读原版本。"
                                + "成功响应统一为 {data}（列表附加 meta）；错误统一为 "
                                + "{code,message,details,traceId}，响应头 X-Trace-Id 与日志 traceId 一致。"))
                .components(new Components()
                        .addSecuritySchemes("bearerAuth",
                                new SecurityScheme()
                                        .type(SecurityScheme.Type.HTTP)
                                        .scheme("bearer")
                                        .bearerFormat("JWT"))
                        .addSchemas("ErrorDetail", errorDetailSchema())
                        .addSchemas("ApiError", apiErrorSchema()))
                .addSecurityItem(new SecurityRequirement().addList("bearerAuth"));
    }

    /** 给所有业务操作统一补充错误响应（不覆盖控制器已声明的成功响应）。 */
    @Bean
    public OperationCustomizer uniformErrorResponses() {
        return (operation, handlerMethod) -> {
            ApiResponses responses = operation.getResponses() == null
                    ? new ApiResponses() : operation.getResponses();
            addError(responses, "400", "INVALID_REQUEST",
                    "请求参数、JSON 或 multipart 校验失败；details[] 定位到具体字段");
            addError(responses, "401", "AUTH_REQUIRED / INVALID_CREDENTIALS",
                    "未登录、JWT 过期/签名无效或账户已禁用");
            addError(responses, "403", "FORBIDDEN", "RBAC 权限不足");
            addError(responses, "404", "NOT_FOUND",
                    "资源不存在，或跨项目/跨版本不可见（不泄露存在性）");
            addError(responses, "409", "CONFLICT / REVISION_CONFLICT / VERSION_NOT_READY / "
                            + "VERSION_IMMUTABLE / ROLLBACK_TARGET_INVALID / PROJECT_ARCHIVED / "
                            + "ASSET_CONFLICT / USERNAME_EXISTS",
                    "业务状态冲突、乐观锁过期或版本不可变");
            addError(responses, "422", "PACKAGE_INVALID / GLB_UNSUPPORTED",
                    "交付包契约或 GLB 结构不合法；details[] 可定位 objectCode/field/path");
            addError(responses, "500", "INTERNAL_ERROR",
                    "未预期错误；响应体 traceId 可用于检索服务端日志");
            operation.setResponses(responses);
            return operation;
        };
    }

    private static void addError(ApiResponses responses, String code, String errorCodes,
                                 String description) {
        if (responses.containsKey(code)) {
            return;
        }
        ApiResponse response = new ApiResponse()
                .description("错误码 " + errorCodes + "：" + description)
                .content(new io.swagger.v3.oas.models.media.Content().addMediaType(
                        org.springframework.http.MediaType.APPLICATION_JSON_VALUE,
                        new io.swagger.v3.oas.models.media.MediaType()
                                .schema(new Schema<>().$ref(ERROR_SCHEMA_REF))))
                .addHeaderObject(TraceIdFilter.TRACE_HEADER, new Header()
                        .description("请求追踪 ID，与响应体 traceId、服务端日志 MDC 一致")
                        .schema(new StringSchema()));
        responses.addApiResponse(code, response);
    }

    private static Schema<?> errorDetailSchema() {
        return new ObjectSchema()
                .description("字段级错误明细；无对应值的键仍保留（值为 null）")
                .addProperty("objectCode", new StringSchema()
                        .description("对象编码，例如 L01/U04F2")
                        .example("L01"))
                .addProperty("field", new StringSchema()
                        .description("出错字段，例如 layers[0].shell_glb.path")
                        .example("modelVersionId"))
                .addProperty("path", new StringSchema()
                        .description("包内相对路径或请求路径片段")
                        .example("shells/L01_shell.glb"))
                .addProperty("expected", new StringSchema().description("期望值或约束"))
                .addProperty("actual", new StringSchema().description("实际值"))
                .addProperty("reason", new StringSchema()
                        .description("机器可读原因，例如 MISSING_FILE / VERSION_REFERENCE_MISSING")
                        .example("MISSING_FILE"));
    }

    private static Schema<?> apiErrorSchema() {
        return new ObjectSchema()
                .description("统一错误响应；成功响应为 {data}，列表附加 meta")
                .addProperty("code", new StringSchema()
                        .description("错误码，见各操作 responses 说明")
                        .example("NOT_FOUND"))
                .addProperty("message", new StringSchema()
                        .description("面向用户的中文说明")
                        .example("项目不存在"))
                .addProperty("details", new ArraySchema()
                        .description("字段级明细，可为空数组")
                        .items(new Schema<>().$ref("#/components/schemas/ErrorDetail")))
                .addProperty("traceId", new StringSchema()
                        .description("请求追踪 ID，与响应头 X-Trace-Id、日志 MDC 相同")
                        .example("46d62f43ca5b4c73a497e2067a809f38"))
                .required(java.util.List.of("code", "message", "details", "traceId"));
    }
}
