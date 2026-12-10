package com.geomine3d.domain.modeling;

import java.util.List;

/**
 * 最小 CSV 表模型：表头 + 数据行。
 *
 * <p>只服务 M01 的双表契约，不追求完整的 CSV 方言。支持逗号分隔、双引号
 * 转义（{@code ""} 表示一个引号）、字段内换行、CRLF/LF，忽略全空行。</p>
 */
record CsvTable(List<String> header, List<CsvRow> rows) {

    CsvTable {
        header = List.copyOf(header);
        rows = List.copyOf(rows);
    }
}

/**
 * 一条 CSV 数据行。
 *
 * @param lineNumber 记录起始物理行号（1 起，表头为第 1 行）
 * @param fields     按列序排列的字段（已去首尾空白）
 */
record CsvRow(int lineNumber, List<String> fields) {

    CsvRow {
        fields = List.copyOf(fields);
    }
}
