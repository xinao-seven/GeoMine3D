package com.geomine3d.service.modeling;

/**
 * 表格解析错误。带上稳定诊断码、可选行号/列名，由校验器转成逐行诊断。
 *
 * <p>CSV 与 XLSX 共用同一异常类型；行号对 CSV 是物理行号、对 XLSX 是
 * Excel 行号，保证前端定位一致。</p>
 */
final class TableReadException extends RuntimeException {

    private final Integer rowNumber;
    private final String code;
    private final String column;

    TableReadException(Integer rowNumber, String code, String column, String message) {
        super(message);
        this.rowNumber = rowNumber;
        this.code = code;
        this.column = column;
    }

    Integer rowNumber() {
        return rowNumber;
    }

    String code() {
        return code;
    }

    String column() {
        return column;
    }
}
