package com.geomine3d.service.modeling;

import java.util.List;

/**
 * 通用表格数据模型：表头行号 + 表头 + 数据行。
 *
 * <p>CSV 与 XLSX 解析器都归一到本结构，后续校验、诊断和规范化完全不感知
 * 文件格式。{@code headerRow} 使用源文件的物理行号：CSV 为 1，XLSX 为
 * Excel 行号（可能因标题行而下移）。</p>
 *
 * @param headerRow 表头所在行号（1 起）
 * @param header    表头单元格（按列序，已去首尾空白）
 * @param rows      数据行（已忽略全空行）
 */
record TableData(int headerRow, List<String> header, List<TableRow> rows) {

    TableData {
        header = List.copyOf(header);
        rows = List.copyOf(rows);
    }
}

/**
 * 一条表格数据行。
 *
 * @param rowNumber 源文件物理行号（CSV 行号 / Excel 行号，1 起）
 * @param fields    按列序排列的字段（已去首尾空白）
 */
record TableRow(int rowNumber, List<String> fields) {

    TableRow {
        fields = List.copyOf(fields);
    }
}
