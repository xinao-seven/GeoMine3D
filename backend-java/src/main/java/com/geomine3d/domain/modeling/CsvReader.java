package com.geomine3d.domain.modeling;

import java.util.ArrayList;
import java.util.List;

/**
 * 最小 CSV 解析器（UTF-8 文本已由调用方解码并去掉 BOM）。
 *
 * <p>设计目标：</p>
 * <ul>
 *   <li>按 RFC 4180 处理双引号与 {@code ""} 转义，允许字段内换行；</li>
 *   <li>记录每条记录的起始物理行号，供逐行诊断；</li>
 *   <li>忽略全空行（全空行在 Excel 导出中很常见）；</li>
 *   <li>不把数字/日期等类型语义带进解析层，交给校验器按字段处理。</li>
 * </ul>
 *
 * <p>无法恢复的语法错误（空文件、引号未闭合）抛 {@link CsvParseException}；
 * 其余问题（缺列、数值非法等）由校验器按行收集，避免一处错误掩盖整表。</p>
 */
final class CsvReader {

    private CsvReader() {
    }

    static CsvTable read(String text) {
        List<CsvRow> records = new ArrayList<>();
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
                    records.add(new CsvRow(recordLine, fields));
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
            throw new CsvParseException(recordLine, ModelingDiagnosticCodes.CSV_UNTERMINATED_QUOTE,
                    "第 " + recordLine + " 行的引号未闭合，无法继续解析");
        }

        // 文件末尾没有换行时，最后一个字段/记录尚未落盘
        if (field.length() > 0 || !fields.isEmpty()) {
            fields.add(field.toString().trim());
            records.add(new CsvRow(recordLine, fields));
        }

        if (records.isEmpty()) {
            throw new CsvParseException(1, ModelingDiagnosticCodes.CSV_EMPTY, "CSV 文件为空");
        }

        // 第一条记录是表头；数据区的全空行直接忽略
        CsvRow headerRow = records.get(0);
        List<CsvRow> rows = new ArrayList<>();
        for (int i = 1; i < records.size(); i++) {
            CsvRow row = records.get(i);
            boolean blank = row.fields().stream().allMatch(String::isEmpty);
            if (!blank) {
                rows.add(row);
            }
        }
        return new CsvTable(headerRow.fields(), rows);
    }
}
