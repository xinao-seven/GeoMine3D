package com.geomine3d.service.modeling;

/**
 * 建模输入诊断的稳定错误码。
 *
 * <p>这些码同时写入 REST 失败信封的 {@code details[].reason} 和规范化摘要，
 * 前端按码筛选/国际化，不要依赖中文 message。码值一经发布保持稳定。</p>
 */
public final class ModelingDiagnosticCodes {

    // ------------------------------------------------------------------
    // 文件与表头
    // ------------------------------------------------------------------

    /** 请求声明的契约版本不受支持。 */
    public static final String CONTRACT_VERSION_UNSUPPORTED = "CONTRACT_VERSION_UNSUPPORTED";
    /** 请求声明的深度方言不受支持（本版只收 top_bottom）。 */
    public static final String DEPTH_CONVENTION_UNSUPPORTED = "DEPTH_CONVENTION_UNSUPPORTED";
    /** 请求声明的坐标系与 M01 契约不一致。 */
    public static final String CRS_UNSUPPORTED = "CRS_UNSUPPORTED";
    /** 上传文件为空。 */
    public static final String FILE_EMPTY = "FILE_EMPTY";
    /** 上传文件超过字节上限。 */
    public static final String FILE_TOO_LARGE = "FILE_TOO_LARGE";
    /** 文件不是合法 UTF-8。 */
    public static final String ENCODING_INVALID = "ENCODING_INVALID";
    /** 文件使用 UTF-16 等非 UTF-8 编码。 */
    public static final String ENCODING_UNSUPPORTED = "ENCODING_UNSUPPORTED";
    /** CSV 引号未闭合，无法继续解析。 */
    public static final String CSV_UNTERMINATED_QUOTE = "CSV_UNTERMINATED_QUOTE";
    /** CSV 文件没有任何内容。 */
    public static final String CSV_EMPTY = "CSV_EMPTY";
    /** 必填列缺失。 */
    public static final String COLUMN_MISSING = "COLUMN_MISSING";
    /** 必填列在表头中重复出现。 */
    public static final String COLUMN_DUPLICATE = "COLUMN_DUPLICATE";
    /** 数据行数超过限额。 */
    public static final String ROW_LIMIT_EXCEEDED = "ROW_LIMIT_EXCEEDED";

    // ------------------------------------------------------------------
    // XLSX / 文件格式
    // ------------------------------------------------------------------

    /** 不是有效的 .xlsx/OOXML（缺内容类型、坏 ZIP 等）。 */
    public static final String XLSX_INVALID = "XLSX_INVALID";
    /** 工作簿缺少必需部件（workbook.xml / 工作表 XML）。 */
    public static final String XLSX_PART_MISSING = "XLSX_PART_MISSING";
    /** OOXML 部件 XML 解析失败。 */
    public static final String XLSX_XML_INVALID = "XLSX_XML_INVALID";
    /** 工作簿没有任何工作表。 */
    public static final String XLSX_SHEET_MISSING = "XLSX_SHEET_MISSING";
    /** XLSX 条目数/解压总量/单元格文本超过上限。 */
    public static final String XLSX_TOO_LARGE = "XLSX_TOO_LARGE";
    /** 工作簿包含 VBA 宏。 */
    public static final String XLSX_MACRO_UNSUPPORTED = "XLSX_MACRO_UNSUPPORTED";
    /** 旧版 .xls 或加密工作簿，不是 OOXML .xlsx。 */
    public static final String XLS_FORMAT_UNSUPPORTED = "XLS_FORMAT_UNSUPPORTED";

    // ------------------------------------------------------------------
    // 字段与坐标
    // ------------------------------------------------------------------

    /** 必填值为空。 */
    public static final String VALUE_REQUIRED = "VALUE_REQUIRED";
    /** 数值格式不合法或不是有限数。 */
    public static final String NUMBER_INVALID = "NUMBER_INVALID";
    /** 孔号清洗（仅保留字母数字并转大写）后为空。 */
    public static final String BOREHOLE_ID_INVALID = "BOREHOLE_ID_INVALID";
    /** 位置表同一孔号重复出现。 */
    public static final String DUPLICATE_BOREHOLE_ID = "DUPLICATE_BOREHOLE_ID";
    /** 清洗后的孔号碰撞（例如 J-001 与 J001）。 */
    public static final String BOREHOLE_ID_COLLISION = "BOREHOLE_ID_COLLISION";
    /** x 东坐标不在 CGCS2000 GK 37 带。 */
    public static final String COORDINATE_ZONE_MISMATCH = "COORDINATE_ZONE_MISMATCH";
    /** 坐标或高程超出合理范围。 */
    public static final String COORDINATE_OUT_OF_RANGE = "COORDINATE_OUT_OF_RANGE";
    /** 两孔平面坐标重合（告警，允许继续）。 */
    public static final String COORDINATE_COINCIDENT = "COORDINATE_COINCIDENT";

    // ------------------------------------------------------------------
    // 跨表与层段
    // ------------------------------------------------------------------

    /** 层段表出现位置表中不存在的孔号。 */
    public static final String STRATA_HOLE_WITHOUT_LOCATION = "STRATA_HOLE_WITHOUT_LOCATION";
    /** 位置表有孔但层段表没有该孔（告警，孔被排除）。 */
    public static final String BOREHOLE_WITHOUT_STRATA = "BOREHOLE_WITHOUT_STRATA";
    /** 深度为负。 */
    public static final String DEPTH_NEGATIVE = "DEPTH_NEGATIVE";
    /** 浮点舍入产生的微小负深度已按 0 处理（告警，不拒绝导入）。 */
    public static final String DEPTH_ROUNDING_CLAMPED = "DEPTH_ROUNDING_CLAMPED";
    /** 层顶埋深大于层底埋深。 */
    public static final String DEPTH_ORDER_INVALID = "DEPTH_ORDER_INVALID";
    /** 零厚度层段（告警，允许继续）。 */
    public static final String ZERO_THICKNESS = "ZERO_THICKNESS";
    /** 层段重叠（告警，允许继续）。 */
    public static final String LAYER_OVERLAP = "LAYER_OVERLAP";
    /** 层段不连续/缺层（告警，允许继续）。 */
    public static final String LAYER_GAP = "LAYER_GAP";
    /** 孔内层名重复（告警，允许继续）。 */
    public static final String DUPLICATE_LAYER_NAME = "DUPLICATE_LAYER_NAME";
    /** 完全重复的层段行（告警，允许继续）。 */
    public static final String DUPLICATE_INTERVAL_ROW = "DUPLICATE_INTERVAL_ROW";
    /** 终孔深缺失，按最大层底埋深派生（告警，并写入摘要）。 */
    public static final String TOTAL_DEPTH_DERIVED = "TOTAL_DEPTH_DERIVED";
    /** 中文“深度/厚度”表头按整表数据推断为 bottom_thickness 并转换（告警）。 */
    public static final String DEPTH_DIALECT_INFERRED = "DEPTH_DIALECT_INFERRED";
    /** 清洗、匹配、排除后没有任何可建模的孔。 */
    public static final String NO_VALID_BOREHOLE = "NO_VALID_BOREHOLE";

    private ModelingDiagnosticCodes() {
    }
}
