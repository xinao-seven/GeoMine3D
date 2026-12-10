/**
 * 建模双表工具（U04）。
 *
 * 用途：
 * 1. 提交前在前端做“列名/表头”预校验，避免把明显缺列的文件传上去；
 * 2. 生成可直接下载的模板（CSV 与 .xlsx，`borehole-csv/v1`，UTF-8 + LF）；
 * 3. mock 适配器复用同一套解析，保证无后端时也能演示逐行诊断。
 *
 * 输入格式：
 * - `.csv`：前端解析表头做预校验（只读前 4 MB）；行级规则仍由服务端 M01 判定。
 * - `.xlsx`：前端只校验扩展名与大小，**不解析内容**；表头、中文别名与逐行诊断
 *   由服务端 `XlsxReader` / `ModelingInputValidator` 返回。
 * - `.xls` / `.xlsm`：明确拒绝（旧二进制格式/宏工作簿），提示另存为 `.xlsx`。
 *
 * CSV 只实现 RFC 4180 必需子集：逗号分隔、双引号转义、字段内换行、BOM、CRLF。
 * 与 Java `CsvReader` 的口径一致；不猜旧 `bottom_thickness` 方言。
 */

export const LOCATION_COLUMNS = ['borehole_id', 'x', 'y', 'z'] as const
export const STRATA_COLUMNS = ['borehole_id', 'layer_name', 'top_depth', 'bottom_depth'] as const
export const SUPPORT_COLUMNS = ['x', 'y', 'z'] as const

/** 与 M01 `ModelingInputLimits` 对齐的单文件上限。 */
export const MODELING_FILE_MAX_BYTES = 64 * 1024 * 1024
export const MODELING_ACCEPT_ATTRIBUTE =
    '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export type ModelingFileFormat = 'csv' | 'xlsx'

/** 按扩展名判断上传格式；返回 null 表示明确不支持。 */
export function modelingFileFormat(fileName: string): ModelingFileFormat | null {
    if (/\.csv$/i.test(fileName)) return 'csv'
    if (/\.xlsx$/i.test(fileName)) return 'xlsx'
    return null
}

/** 格式不支持的统一提示：与“服务端逐行校验失败”严格区分。 */
export const MODELING_FORMAT_UNSUPPORTED =
    '格式不支持：仅接受 .csv 或 .xlsx；.xls / .xlsm（宏）请另存为 .xlsx 后重试'

export const LOCATION_TEMPLATE =
    'borehole_id,x,y,z\nJ001,37433000.360,4300144.090,1149.660\nJ002,37433400.120,4300520.400,1151.200\n'

export const STRATA_TEMPLATE =
    'borehole_id,layer_name,top_depth,bottom_depth\n' +
    'J001,风积砂,0,12.5\n' +
    'J001,2-2煤,12.5,18.2\n' +
    'J002,风积砂,0,10.8\n' +
    'J002,2-2煤,10.8,16.4\n'

export const SUPPORT_TEMPLATE = 'x,y,z\n37433000.000,4300144.000,1150.000\n'

export type TableKind = 'location' | 'strata' | 'support'

export interface CsvParseResult {
    rows: string[][]
    /** 原文是否被截断（超大文件只读前 N 字节） */
    truncated: boolean
}

/**
 * 解析 CSV 文本。空行（所有单元格去空白后为空）会被跳过，
 * 但物理行号在 `rows` 中不再保留；诊断行号由服务端给出，前端只做表头预校验。
 */
export function parseCsv(text: string): CsvParseResult {
    const source = text.replace(/^﻿/, '')
    const rows: string[][] = []
    let row: string[] = []
    let field = ''
    let quoted = false
    let i = 0

    const pushField = () => {
        row.push(field)
        field = ''
    }
    const pushRow = () => {
        pushField()
        if (row.some(cell => cell.trim() !== '')) rows.push(row)
        row = []
    }

    while (i < source.length) {
        const char = source[i]
        if (quoted) {
            if (char === '"') {
                if (source[i + 1] === '"') {
                    field += '"'
                    i += 2
                    continue
                }
                quoted = false
                i += 1
                continue
            }
            field += char
            i += 1
            continue
        }
        if (char === '"') {
            quoted = true
            i += 1
            continue
        }
        if (char === ',') {
            pushField()
            i += 1
            continue
        }
        if (char === '\r') {
            // CRLF 与单独 CR 都按换行处理
            if (source[i + 1] === '\n') i += 1
            pushRow()
            i += 1
            continue
        }
        if (char === '\n') {
            pushRow()
            i += 1
            continue
        }
        field += char
        i += 1
    }
    // 最后一个字段/行（文件末尾没有换行时）
    if (field !== '' || row.length) pushRow()
    return { rows, truncated: false }
}

/** 读取文件开头一段做预校验，避免 64 MB 文件在浏览器里整段解析。 */
const PREVIEW_BYTES = 4 * 1024 * 1024

export interface CsvInspection {
    fileName: string
    size: number
    /** 实际格式；错误态也保留，便于界面显示图标与文案 */
    format: ModelingFileFormat
    /** true = .xlsx 内容交给服务端解析，前端不做表头预校验 */
    deferred: boolean
    rowCount: number | null
    header: string[]
    missingColumns: string[]
    duplicateColumns: string[]
    emptyFile: boolean
    truncated: boolean
    error: string | null
}

/**
 * 建模文件统一预校验入口。
 * `.xlsx` 只校验扩展名与大小（内容由服务端解析）；`.csv` 额外做表头预校验。
 */
export async function inspectModelingFile(file: File, kind: TableKind): Promise<CsvInspection> {
    const format = modelingFileFormat(file.name)
    // 不支持的类型由调用方先用 modelingFileFormat 拦截；这里兜底成错误态。
    if (!format) {
        return baseInspection(file, 'csv', { error: MODELING_FORMAT_UNSUPPORTED })
    }
    if (!file.size) {
        return baseInspection(file, format, { error: '文件为空（0 字节）' })
    }
    if (file.size > MODELING_FILE_MAX_BYTES) {
        return baseInspection(file, format, {
            error: `文件超过 64 MB 上限（当前 ${formatBytes(file.size)}）`,
        })
    }
    if (format === 'xlsx') {
        // xlsx 是 ZIP/OOXML，不在浏览器里解析；表头与逐行诊断以服务端返回为准。
        return baseInspection(file, 'xlsx', { deferred: true })
    }
    return inspectCsvFile(file, kind)
}

function baseInspection(
    file: File,
    format: ModelingFileFormat,
    overrides: Partial<CsvInspection> = {},
): CsvInspection {
    return {
        fileName: file.name,
        size: file.size,
        format,
        deferred: false,
        rowCount: null,
        header: [],
        missingColumns: [],
        duplicateColumns: [],
        emptyFile: file.size === 0,
        truncated: false,
        error: null,
        ...overrides,
    }
}

/** 仅解析 CSV 表头；调用前已由 {@link inspectModelingFile} 完成类型与大小校验。 */
export async function inspectCsvFile(file: File, kind: TableKind): Promise<CsvInspection> {
    const required: string[] = kind === 'location'
        ? [...LOCATION_COLUMNS]
        : kind === 'strata'
            ? [...STRATA_COLUMNS]
            : [...SUPPORT_COLUMNS]
    const base = baseInspection(file, 'csv')
    if (!file.size) {
        return { ...base, error: '文件为空（0 字节）' }
    }
    try {
        const preview = file.size > PREVIEW_BYTES ? file.slice(0, PREVIEW_BYTES) : file
        const text = await preview.text()
        const { rows, truncated } = parseCsv(text)
        if (!rows.length) {
            return { ...base, truncated, error: '没有可解析的 CSV 记录' }
        }
        const header = rows[0].map(cell => cell.trim())
        const seen = new Set<string>()
        const duplicateColumns: string[] = []
        for (const column of header) {
            if (seen.has(column)) duplicateColumns.push(column)
            seen.add(column)
        }
        const missingColumns = required.filter(column => !seen.has(column))
        return {
            ...base,
            header,
            missingColumns,
            duplicateColumns: duplicateColumns.filter(column => required.includes(column)),
            rowCount: file.size > PREVIEW_BYTES ? null : Math.max(0, rows.length - 1),
            truncated: truncated || file.size > PREVIEW_BYTES,
        }
    } catch {
        return { ...base, error: '文件不是有效的 UTF-8 文本' }
    }
}

/** 把表头检查结果压成一句界面文案；null 表示可以提交。 */
export function describeInspectionError(inspection: CsvInspection | null): string | null {
    if (!inspection) return '尚未选择文件'
    if (inspection.error) return inspection.error
    if (inspection.missingColumns.length) return `缺少必填列：${inspection.missingColumns.join('、')}`
    if (inspection.duplicateColumns.length) return `必填列重复：${inspection.duplicateColumns.join('、')}`
    return null
}

/** 通过预校验后的摘要文案；xlsx 明确标注“服务端解析”。 */
export function describeInspectionSummary(inspection: CsvInspection | null): string {
    if (!inspection) return ''
    if (inspection.deferred) {
        return '服务端解析 .xlsx：表头与逐行校验将在提交后返回诊断'
    }
    return `表头预校验通过：${inspection.header.join(' / ') || '—'}`
}

export function formatBytes(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${Math.max(0, bytes)} B`
}

/** xlsx 静态模板地址；生产构建后由 Vite 从 public/ 原样发布。 */
export function modelingXlsxTemplateUrl(kind: TableKind): string {
    const base = import.meta.env.BASE_URL || '/'
    return `${base.endsWith('/') ? base : `${base}/`}templates/modeling/${kind}-template.xlsx`
}

/** 触发浏览器下载（模板与诊断 CSV 共用）。 */
export function downloadTextFile(fileName: string, content: string, mime = 'text/csv;charset=utf-8') {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    // 下一轮事件循环再释放，确保浏览器已开始下载
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 按 RFC 4180 转义单个字段。 */
export function csvCell(value: unknown): string {
    const text = value === null || value === undefined ? '' : String(value)
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
