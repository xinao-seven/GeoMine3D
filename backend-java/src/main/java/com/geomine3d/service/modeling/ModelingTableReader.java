package com.geomine3d.service.modeling;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 表格读取入口：按内容识别 CSV 或 XLSX，归一到 {@link TableData}。
 *
 * <p>识别规则不看扩展名，避免用户把 .xlsx 改名后上传：</p>
 * <ul>
 *   <li>ZIP 魔数（{@code PK}）→ 按 OOXML .xlsx 解析；</li>
 *   <li>OLE2 魔数（旧 .xls / 加密工作簿）→ 明确拒绝并提示另存为未加密 .xlsx；</li>
 *   <li>其余按 UTF-8 CSV 解析（严格解码，拒绝 UTF-16 与非法字节）。</li>
 * </ul>
 *
 * <p>CSV 与 XLSX 的校验、诊断和规范化完全共用同一套规则；差异只在解析器。</p>
 */
final class ModelingTableReader {

    private ModelingTableReader() {
    }

    static TableData read(byte[] bytes, List<String> requiredColumns, int maxRows,
                          long maxUncompressedBytes) {
        if (isZip(bytes)) {
            return XlsxReader.read(bytes, requiredColumns, maxRows, maxUncompressedBytes);
        }
        if (isOle2(bytes)) {
            throw new TableReadException(null, ModelingDiagnosticCodes.XLS_FORMAT_UNSUPPORTED,
                    null, "疑似旧版 .xls 或加密工作簿；M01 只支持 .xlsx 与 .csv，"
                            + "请另存为未加密的 .xlsx 后重新上传");
        }
        return CsvReader.read(decodeUtf8(bytes));
    }

    /** ZIP 文件头：普通/空/分卷 ZIP 都视为可能的 .xlsx。 */
    private static boolean isZip(byte[] bytes) {
        return bytes.length >= 4
                && bytes[0] == 'P' && bytes[1] == 'K'
                && ((bytes[2] == 3 && bytes[3] == 4)
                || (bytes[2] == 5 && bytes[3] == 6)
                || (bytes[2] == 7 && bytes[3] == 8));
    }

    /** OLE2 复合文档：旧 .xls 与常见加密 OOXML 的容器。 */
    private static boolean isOle2(byte[] bytes) {
        byte[] magic = {(byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0,
                (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1};
        if (bytes.length < magic.length) {
            return false;
        }
        for (int i = 0; i < magic.length; i++) {
            if (bytes[i] != magic[i]) {
                return false;
            }
        }
        return true;
    }

    private static String decodeUtf8(byte[] bytes) {
        if (bytes.length >= 2
                && ((bytes[0] == (byte) 0xFF && bytes[1] == (byte) 0xFE)
                || (bytes[0] == (byte) 0xFE && bytes[1] == (byte) 0xFF))) {
            throw new TableReadException(null, ModelingDiagnosticCodes.ENCODING_UNSUPPORTED,
                    null, "仅支持 UTF-8 编码的 CSV；请另存为 UTF-8 或 .xlsx");
        }
        try {
            String text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
            if (!text.isEmpty() && text.charAt(0) == '﻿') {
                text = text.substring(1);
            }
            return text;
        } catch (CharacterCodingException e) {
            throw new TableReadException(null, ModelingDiagnosticCodes.ENCODING_INVALID,
                    null, "文件不是合法的 UTF-8 编码；CSV 请另存为 UTF-8，"
                            + "Excel 请上传 .xlsx");
        }
    }
}
