package com.geomine3d.domain.modeling;

/**
 * CSV 语法错误。带上起始行号和稳定诊断码，由校验器转成诊断。
 */
final class CsvParseException extends RuntimeException {

    private final int lineNumber;
    private final String code;

    CsvParseException(int lineNumber, String code, String message) {
        super(message);
        this.lineNumber = lineNumber;
        this.code = code;
    }

    int lineNumber() {
        return lineNumber;
    }

    String code() {
        return code;
    }
}
