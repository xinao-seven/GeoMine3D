package com.geomine3d.common.web;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.List;

/**
 * 统一异常映射：所有错误都返回 {@code {code, message, details, traceId}}。
 * X-Trace-Id 响应头只由 {@link TraceIdFilter} 写入一次（setHeader），本类仅把
 * 同一 traceId 放进响应体，避免过滤器与 Spring MVC 各写一次造成重复头。
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    @org.springframework.beans.factory.annotation.Value("${app.redact-errors:false}")
    private boolean redact;

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(DomainException.class)
    public ResponseEntity<ApiError> handleDomain(DomainException exception) {
        HttpStatus status = statusOf(exception.errorCode());
        if (status.is5xxServerError()) {
            log.error("[{}] {}: {}", TraceIdFilter.currentTraceId(), exception.errorCode(), status.value());
        }
        return build(status, exception.errorCode().name(), exception.getMessage(), exception.details());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiError> handleValidation(MethodArgumentNotValidException exception) {
        List<FieldIssue> issues = exception.getBindingResult().getFieldErrors().stream()
                .map(GlobalExceptionHandler::toIssue)
                .toList();
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "请求参数校验失败", issues);
    }

    @ExceptionHandler(ConstraintViolationException.class)
    public ResponseEntity<ApiError> handleConstraintViolation(ConstraintViolationException exception) {
        List<FieldIssue> issues = exception.getConstraintViolations().stream()
                .map(GlobalExceptionHandler::toIssue)
                .toList();
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "请求参数校验失败", issues);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ApiError> handleUnreadable(HttpMessageNotReadableException exception) {
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "请求体 JSON 或字段类型不合法", List.of());
    }

    @ExceptionHandler(MissingServletRequestPartException.class)
    public ResponseEntity<ApiError> handleMissingPart(MissingServletRequestPartException exception) {
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "缺少 multipart 部分: " + exception.getRequestPartName(),
                List.of(FieldIssue.of(exception.getRequestPartName(), "NOT_NULL")));
    }

    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<ApiError> handleMissingParameter(MissingServletRequestParameterException exception) {
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "缺少查询参数: " + exception.getParameterName(),
                List.of(FieldIssue.of(exception.getParameterName(), "NOT_NULL")));
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ApiError> handleTypeMismatch(MethodArgumentTypeMismatchException exception) {
        return build(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST.name(),
                "路径或查询参数类型不合法: " + exception.getName(),
                List.of(FieldIssue.of(exception.getName(), "FORMAT_INVALID")));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<ApiError> handleUploadTooLarge(MaxUploadSizeExceededException exception) {
        return build(HttpStatus.PAYLOAD_TOO_LARGE, ErrorCode.PACKAGE_TOO_LARGE.name(),
                "上传文件超过大小限制", List.of());
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    public ResponseEntity<ApiError> handleUnsupportedMediaType(HttpMediaTypeNotSupportedException exception) {
        return build(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorCode.UNSUPPORTED_MEDIA_TYPE.name(),
                "不支持的 Content-Type", List.of());
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiError> handleMethodNotSupported(HttpRequestMethodNotSupportedException exception) {
        return build(HttpStatus.METHOD_NOT_ALLOWED, ErrorCode.METHOD_NOT_ALLOWED.name(),
                "不支持的 HTTP 方法", List.of());
    }

    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiError> handleNoResource(NoResourceFoundException exception) {
        return build(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND.name(), "资源不存在", List.of());
    }

    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<ApiError> handleAccessDenied(AccessDeniedException exception) {
        return build(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN.name(), "权限不足", List.of());
    }

    @ExceptionHandler(AuthenticationException.class)
    public ResponseEntity<ApiError> handleAuthentication(AuthenticationException exception) {
        return build(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_REQUIRED.name(), "需要登录认证", List.of());
    }

    @ExceptionHandler(DuplicateKeyException.class)
    public ResponseEntity<ApiError> handleDuplicateKey(DuplicateKeyException exception) {
        return build(HttpStatus.CONFLICT, ErrorCode.CONFLICT.name(), "唯一约束冲突", List.of());
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ApiError> handleDataIntegrity(DataIntegrityViolationException exception) {
        return build(HttpStatus.CONFLICT, ErrorCode.CONFLICT.name(), "数据约束冲突", List.of());
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> handleUnexpected(Exception exception) {
        log.error("[{}] 未预期错误 {}", TraceIdFilter.currentTraceId(), exception.getClass().getSimpleName());
        return build(HttpStatus.INTERNAL_SERVER_ERROR, ErrorCode.INTERNAL_ERROR.name(),
                "服务器内部错误", List.of());
    }

    private static FieldIssue toIssue(FieldError error) {
        return new FieldIssue(null, error.getField(), null, null,
                error.getRejectedValue() == null ? null : String.valueOf(error.getRejectedValue()),
                error.getDefaultMessage());
    }

    private static FieldIssue toIssue(ConstraintViolation<?> violation) {
        return new FieldIssue(null, violation.getPropertyPath().toString(), null, null,
                violation.getInvalidValue() == null ? null : String.valueOf(violation.getInvalidValue()),
                violation.getMessage());
    }

    private ResponseEntity<ApiError> build(HttpStatus status, String code, String message,
                                                 List<FieldIssue> issues) {
        String traceId = TraceIdFilter.currentTraceId();
        if (status.is4xxClientError()) {
            // 4xx 也落一条带 traceId 的日志，便于与响应体/响应头对应
            log.warn("[{}] {} {}", traceId, status.value(), code);
        }
        if (redact || status.is5xxServerError()) {
            message = switch (status.value()) {
                case 401 -> "认证失败，请重新登录或稍后重试";
                case 403 -> "权限不足";
                case 404 -> "资源不存在";
                case 409 -> "资源状态冲突，请刷新后重试";
                case 413 -> "上传内容超过限制";
                case 422 -> "文件格式或内容不符合要求";
                default -> status.is5xxServerError() ? "服务暂不可用" : "请求参数不合法";
            };
            issues = List.of();
        }
        List<ErrorDetail> details = issues == null ? List.of() : issues.stream()
                .map(issue -> new ErrorDetail(issue.objectCode(), issue.field(), issue.path(),
                        issue.expected(), issue.actual(), issue.reason()))
                .toList();
        // X-Trace-Id 由 TraceIdFilter 在过滤器链入口统一写入。这里不能再把同名头
        // 挂到 ResponseEntity 上：Spring MVC 落盘实体头时用 addHeader，会与过滤器
        // 已 set 的头合并成两个值（E2E 曾见 400/403/404 出现重复头）。
        return ResponseEntity.status(status)
                .body(new ApiError(code, message, details, traceId));
    }

    private static HttpStatus statusOf(ErrorCode code) {
        return switch (code) {
            case INVALID_REQUEST -> HttpStatus.BAD_REQUEST;
            case AUTH_REQUIRED, INVALID_CREDENTIALS -> HttpStatus.UNAUTHORIZED;
            case FORBIDDEN -> HttpStatus.FORBIDDEN;
            case NOT_FOUND -> HttpStatus.NOT_FOUND;
            case REVISION_CONFLICT, VERSION_NOT_READY, VERSION_IMMUTABLE, ROLLBACK_TARGET_INVALID,
                 PROJECT_ARCHIVED, ASSET_CONFLICT, USERNAME_EXISTS, CONFLICT -> HttpStatus.CONFLICT;
            case PACKAGE_TOO_LARGE -> HttpStatus.PAYLOAD_TOO_LARGE;
            // 交付包契约/GLB 结构错误以及建模双表内容错误属于
            // “请求可理解但内容不合法”，按 422 返回可定位诊断
            case PACKAGE_INVALID, GLB_UNSUPPORTED, MODELING_INPUT_INVALID,
                 SETTLEMENT_FIELD_INVALID -> HttpStatus.UNPROCESSABLE_ENTITY;
            case UNSUPPORTED_MEDIA_TYPE -> HttpStatus.UNSUPPORTED_MEDIA_TYPE;
            case METHOD_NOT_ALLOWED -> HttpStatus.METHOD_NOT_ALLOWED;
            case DEPENDENCY_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
            case INTERNAL_ERROR -> HttpStatus.INTERNAL_SERVER_ERROR;
        };
    }
}
