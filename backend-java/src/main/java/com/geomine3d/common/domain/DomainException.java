package com.geomine3d.common.domain;

import java.util.List;

/**
 * 领域异常：携带稳定的错误码与可定位的字段问题。
 *
 * <p>domain 层只抛出本异常，不依赖 HTTP；api 层统一映射为
 * {@code {code, message, details, traceId}}。</p>
 */
public class DomainException extends RuntimeException {

    private final ErrorCode errorCode;
    private final List<FieldIssue> details;

    public DomainException(ErrorCode errorCode, String message) {
        this(errorCode, message, List.of());
    }

    public DomainException(ErrorCode errorCode, String message, List<FieldIssue> details) {
        super(message);
        this.errorCode = errorCode;
        this.details = details == null ? List.of() : List.copyOf(details);
    }

    public ErrorCode errorCode() {
        return errorCode;
    }

    public List<FieldIssue> details() {
        return details;
    }

    public static DomainException notFound(String message) {
        return new DomainException(ErrorCode.NOT_FOUND, message);
    }

    public static DomainException invalid(String message) {
        return new DomainException(ErrorCode.INVALID_REQUEST, message);
    }

    public static DomainException invalid(String message, List<FieldIssue> details) {
        return new DomainException(ErrorCode.INVALID_REQUEST, message, details);
    }

    public static DomainException forbidden(String message) {
        return new DomainException(ErrorCode.FORBIDDEN, message);
    }
}
