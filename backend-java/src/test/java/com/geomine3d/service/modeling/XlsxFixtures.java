package com.geomine3d.service.modeling;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 测试用最小 XLSX 生成器。
 *
 * <p>只生成 M01 读取器需要的 OOXML 部件，用于覆盖：内联字符串、共享字符串、
 * 多工作表、标题行下移、缺部件、宏和损坏 ZIP 等分支。真实样例由
 * {@code src/test/resources/modeling/xlsx/} 下的 openpyxl 文件覆盖。</p>
 */
final class XlsxFixtures {

    static final String CONTENT_TYPES = """
            <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
            <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
              <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
              <Default Extension="xml" ContentType="application/xml"/>
              <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
            %s</Types>
            """;

    private XlsxFixtures() {
    }

    /** 一个工作表：名称 + 行（每行是字符串单元格）。 */
    record Sheet(String name, List<List<String>> rows) {
    }

    static Sheet sheet(String name, List<List<String>> rows) {
        return new Sheet(name, rows);
    }

    /** 构造内联字符串工作簿。 */
    static byte[] workbook(Sheet... sheets) {
        return build(sheets, false, false);
    }

    /** 构造共享字符串工作簿。 */
    static byte[] workbookWithSharedStrings(Sheet... sheets) {
        return build(sheets, true, false);
    }

    /** 构造带 VBA 宏部件的 .xlsm 风格工作簿。 */
    static byte[] workbookWithMacro(Sheet... sheets) {
        return build(sheets, false, true);
    }

    /** 任意 ZIP 条目，用于构造缺部件/坏包。 */
    static byte[] rawZip(Map<String, byte[]> entries) {
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
                for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                    zip.putNextEntry(new ZipEntry(entry.getKey()));
                    zip.write(entry.getValue());
                    zip.closeEntry();
                }
            }
            return output.toByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** ZIP 魔数正确但内容损坏。 */
    static byte[] corruptZip() {
        return new byte[]{'P', 'K', 3, 4, 0, 0, 0, 0};
    }

    /** OLE2 复合文档魔数（旧 .xls / 加密工作簿）。 */
    static byte[] ole2() {
        return new byte[]{(byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0,
                (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1, 0, 0, 0, 0};
    }

    private static byte[] build(Sheet[] sheets, boolean sharedStrings, boolean macro) {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        entries.put("[Content_Types].xml",
                utf8(contentTypes(sheets.length)));
        entries.put("_rels/.rels", utf8(rootRels()));
        entries.put("xl/workbook.xml", utf8(workbookXml(sheets)));
        entries.put("xl/_rels/workbook.xml.rels", utf8(workbookRels(sheets.length)));

        List<String> shared = sharedStrings ? collectSharedStrings(sheets) : List.of();
        Map<String, Integer> sharedIndex = new LinkedHashMap<>();
        for (int i = 0; i < shared.size(); i++) {
            sharedIndex.put(shared.get(i), i);
        }
        if (sharedStrings) {
            entries.put("xl/sharedStrings.xml", utf8(sharedStringsXml(shared)));
        }
        for (int i = 0; i < sheets.length; i++) {
            entries.put("xl/worksheets/sheet" + (i + 1) + ".xml",
                    utf8(sheetXml(sheets[i], sharedStrings, sharedIndex)));
        }
        if (macro) {
            entries.put("xl/vbaProject.bin", new byte[]{1, 2, 3, 4});
        }
        return rawZip(entries);
    }

    private static String contentTypes(int sheetCount) {
        StringBuilder overrides = new StringBuilder();
        for (int i = 1; i <= sheetCount; i++) {
            overrides.append("  <Override PartName=\"/xl/worksheets/sheet").append(i)
                    .append(".xml\" ContentType=\"application/vnd.openxmlformats-officedocument.")
                    .append("spreadsheetml.worksheet+xml\"/>\n");
        }
        return CONTENT_TYPES.formatted(overrides.toString());
    }

    private static String rootRels() {
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
                </Relationships>
                """;
    }

    private static String workbookXml(Sheet[] sheets) {
        StringBuilder values = new StringBuilder();
        for (int i = 0; i < sheets.length; i++) {
            values.append("    <sheet name=\"").append(xml(sheets[i].name()))
                    .append("\" sheetId=\"").append(i + 1)
                    .append("\" r:id=\"rId").append(i + 1).append("\"/>\n");
        }
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  <sheets>
                %s  </sheets>
                </workbook>
                """.formatted(values);
    }

    private static String workbookRels(int sheetCount) {
        StringBuilder values = new StringBuilder();
        for (int i = 1; i <= sheetCount; i++) {
            values.append("  <Relationship Id=\"rId").append(i)
                    .append("\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/")
                    .append("relationships/worksheet\" Target=\"worksheets/sheet")
                    .append(i).append(".xml\"/>\n");
        }
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                %s</Relationships>
                """.formatted(values);
    }

    private static List<String> collectSharedStrings(Sheet[] sheets) {
        List<String> values = new ArrayList<>();
        Map<String, Boolean> seen = new LinkedHashMap<>();
        for (Sheet sheet : sheets) {
            for (List<String> row : sheet.rows()) {
                for (String value : row) {
                    if (value != null && !value.isEmpty() && seen.putIfAbsent(value, Boolean.TRUE) == null) {
                        values.add(value);
                    }
                }
            }
        }
        return values;
    }

    private static String sharedStringsXml(List<String> values) {
        StringBuilder items = new StringBuilder();
        for (String value : values) {
            items.append("  <si><t>").append(xml(value)).append("</t></si>\n");
        }
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                     count="%d" uniqueCount="%d">
                %s</sst>
                """.formatted(values.size(), values.size(), items);
    }

    private static String sheetXml(Sheet sheet, boolean sharedStrings,
                                   Map<String, Integer> sharedIndex) {
        StringBuilder rows = new StringBuilder();
        for (int rowIndex = 0; rowIndex < sheet.rows().size(); rowIndex++) {
            List<String> row = sheet.rows().get(rowIndex);
            int excelRow = rowIndex + 1;
            rows.append("    <row r=\"").append(excelRow).append("\">");
            for (int column = 0; column < row.size(); column++) {
                String value = row.get(column);
                if (value == null || value.isEmpty()) {
                    continue;
                }
                String reference = columnName(column) + excelRow;
                if (sharedStrings) {
                    rows.append("<c r=\"").append(reference).append("\" t=\"s\"><v>")
                            .append(sharedIndex.get(value)).append("</v></c>");
                } else {
                    rows.append("<c r=\"").append(reference)
                            .append("\" t=\"inlineStr\"><is><t>")
                            .append(xml(value)).append("</t></is></c>");
                }
            }
            rows.append("</row>\n");
        }
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <sheetData>
                %s  </sheetData>
                </worksheet>
                """.formatted(rows);
    }

    private static String columnName(int index) {
        StringBuilder builder = new StringBuilder();
        int value = index + 1;
        while (value > 0) {
            int remainder = (value - 1) % 26;
            builder.insert(0, (char) ('A' + remainder));
            value = (value - 1) / 26;
        }
        return builder.toString();
    }

    private static String xml(String value) {
        return value.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }

    private static byte[] utf8(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }
}
