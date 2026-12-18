package com.geomine3d.service.modeling;

import java.util.ArrayList;
import java.util.List;

/**
 * 最小 CSV 解析器（UTF-8 文本已由 {@link ModelingTableReader} 解码并去掉 BOM）。
 *
 * <p>设计目标：</p>
 * <ul>
 *   <li>按 RFC 4180 处理双引号与 {@code ""} 转义，允许字段内换行；</li>
 *   <li>记录每条记录的起始物理行号，供逐行诊断；</li>
 *   <li>忽略全空行（全空行在 Excel 导出中很常见）；</li>
 *   <li>不把数字/日期等类型语义带进解析层，交给校验器按字段处理。</li>
 * </ul>
 *
 * <p>CSV 的表头固定为第一条记录（第 1 行）；XLSX 允许标题行下移，由
 * {@link XlsxReader} 处理。</p>
 */
final class CsvReader {

    private CsvReader() {
    }

    static TableData read(String text) {
        List<TableRow> records = new ArrayList<>();
        List<String> fields = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean inQuotes = false;

        int line = 1;
        int recordLine = 1;
        int index = 0;
        int length = text.length();

        while (index < length) {
            char current = text.charAt(index);
            if (inQuotes) {
                if (current == '"') {
                    if (index + 1 < length && text.charAt(index + 1) == '"') {
                        // 双引号转义："" -> "
                        field.append('"');
                        index += 2;
                    } else {
                        inQuotes = false;
                        index++;
                    }
                } else {
                    field.append(current);
                    if (current == '\n') {
                        line++;
                    } else if (current == '\r'
                            && (index + 1 >= length || text.charAt(index + 1) != '\n')) {
                        // 单独的 CR 也算换行；CRLF 只在 LF 处计数一次
                        line++;
                    }
                    index++;
                }
                continue;
            }

            switch (current) {
                case '"' -> {
                    inQuotes = true;
                    index++;
                }
                case ',' -> {
                    fields.add(field.toString().trim());
                    field.setLength(0);
                    index++;
                }
                case '\r', '\n' -> {
                    if (current == '\r' && index + 1 < length && text.charAt(index + 1) == '\n') {
                        index += 2;
                    } else {
                        index++;
                    }
                    fields.add(field.toString().trim());
                    field.setLength(0);
                    records.add(new TableRow(recordLine, fields));
                    fields = new ArrayList<>();
                    line++;
                    recordLine = line;
                }
                default -> {
                    field.append(current);
                    index++;
                }
            }
        }

        if (inQuotes) {
            throw new TableReadException(recordLine, ModelingDiagnosticCodes.CSV_UNTERMINATED_QUOTE,
                    null, "第 " + recordLine + " 行的引号未闭合，无法继续解析");
        }

        // 文件末尾没有换行时，最后一个字段/记录尚未落盘
        if (field.length() > 0 || !fields.isEmpty()) {
            fields.add(field.toString().trim());
            records.add(new TableRow(recordLine, fields));
        }

        if (records.isEmpty()) {
            throw new TableReadException(null, ModelingDiagnosticCodes.CSV_EMPTY,
                    null, "CSV 文件为空");
        }

        // 第一条记录是表头；数据区的全空行直接忽略
        TableRow headerRow = records.get(0);
        List<TableRow> rows = new ArrayList<>();
        for (int i = 1; i < records.size(); i++) {
            TableRow row = records.get(i);
            boolean blank = row.fields().stream().allMatch(String::isEmpty);
            if (!blank) {
                rows.add(row);
            }
        }
        return new TableData(1, headerRow.fields(), rows);
    }
}
