/**
 * 把 M03 的两类诊断（M01 逐行校验、引擎失败）收敛成一张表，
 * 并提供诊断 CSV 导出（与界面列一致）。
 */
import type {
    ModelingDiagnostic,
    ModelingFieldIssue,
    ModelingTaskView,
} from '@/types/modeling'
import { csvCell } from '@/utils/modelingCsv'

export type DiagnosticSource = 'validation' | 'engine'

export interface DiagnosticRow {
    severity: 'ERROR' | 'WARNING'
    code: string
    file: string
    /** 1 起物理行号；文件级问题为 null */
    row: number | null
    column: string
    holeCode: string
    message: string
    source: DiagnosticSource
    expected?: string | null
    actual?: string | null
}

/** 日志尾部等长文本不适合进表，单独展示。 */
export interface DiagnosticBundle {
    rows: DiagnosticRow[]
    errorCount: number
    warningCount: number
    stderrTail: string
    truncatedHint: string | null
}

function fromValidation(item: ModelingDiagnostic): DiagnosticRow {
    return {
        severity: item.severity === 'ERROR' ? 'ERROR' : 'WARNING',
        code: item.code || 'UNKNOWN',
        file: item.file || '—',
        row: typeof item.row === 'number' ? item.row : null,
        column: item.column || '—',
        holeCode: item.holeCode || '—',
        message: item.message || '',
        source: 'validation',
        expected: item.expected,
        actual: item.actual,
    }
}

function fromEngineIssue(issue: ModelingFieldIssue, message: string): DiagnosticRow {
    const path = issue.path || 'engine'
    const match = /#L(\d+)$/.exec(path)
    return {
        severity: 'ERROR',
        code: issue.reason || 'ENGINE_FAILED',
        file: path.replace(/#L\d+$/, ''),
        row: match ? Number(match[1]) : null,
        column: issue.field || '—',
        holeCode: issue.objectCode || '—',
        message,
        source: 'engine',
        expected: issue.expected,
        actual: issue.actual,
    }
}

/** 任务详情的诊断聚合；没有诊断时返回空数组而不是伪造占位行。 */
export function collectTaskDiagnostics(task: ModelingTaskView | null): DiagnosticBundle {
    const rows: DiagnosticRow[] = []
    if (!task?.diagnostics) {
        return { rows, errorCount: 0, warningCount: 0, stderrTail: '', truncatedHint: null }
    }
    const { validation = [], engineCode, engineMessage, engineDetails = [], stderrTail } = task.diagnostics
    rows.push(...validation.map(fromValidation))

    if (engineCode || engineMessage) {
        const message = [engineMessage, engineCode ? `（${engineCode}）` : ''].filter(Boolean).join(' ')
        if (engineDetails.length) {
            rows.push(...engineDetails.map(issue => fromEngineIssue(issue, message)))
        } else {
            rows.push({
                severity: 'ERROR',
                code: engineCode || 'ENGINE_FAILED',
                file: 'engine',
                row: null,
                column: '—',
                holeCode: '—',
                message,
                source: 'engine',
            })
        }
    } else if (task.status === 'FAILED' && task.errorCode) {
        // 队列满/启动补偿等任务级失败没有引擎诊断，也给出可读的一行
        rows.push({
            severity: 'ERROR',
            code: task.errorCode,
            file: 'task',
            row: null,
            column: '—',
            holeCode: '—',
            message: task.errorMessage || '任务失败，后端未提供更详细的诊断。',
            source: 'engine',
        })
    }

    return {
        rows,
        errorCount: rows.filter(row => row.severity === 'ERROR').length,
        warningCount: rows.filter(row => row.severity === 'WARNING').length,
        stderrTail: stderrTail ? String(stderrTail) : '',
        truncatedHint: null,
    }
}

const DIAGNOSTIC_MESSAGES: Record<string, string> = {
    COLUMN_MISSING: '缺少必填列',
    COLUMN_DUPLICATE: '必填列在表头重复',
    VALUE_REQUIRED: '必填字段为空',
    NUMBER_INVALID: '字段不是有效数值',
    BOREHOLE_ID_INVALID: '孔号清洗后为空或超长',
    DUPLICATE_BOREHOLE_ID: '位置表孔号重复，该孔整体排除',
    BOREHOLE_ID_COLLISION: '孔号清洗后碰撞，该孔整体排除',
    COORDINATE_ZONE_MISMATCH: '坐标超出项目 CRS 带号范围',
    COORDINATE_OUT_OF_RANGE: '坐标超出合理范围',
    COORDINATE_COINCIDENT: '两孔平面坐标重合，请确认是否重复孔',
    STRATA_HOLE_WITHOUT_LOCATION: '层段表孔号在位置表中不存在',
    BOREHOLE_WITHOUT_STRATA: '位置表有孔但层段表无有效层段，已排除',
    DEPTH_NEGATIVE: '层顶/层底埋深不能为负',
    DEPTH_ORDER_INVALID: '层底埋深须大于或等于层顶埋深',
    ZERO_THICKNESS: '层段厚度为 0，按尖灭处理',
    LAYER_OVERLAP: '相邻层段重叠，请确认层序',
    LAYER_GAP: '相邻层段之间缺段，请确认层序',
    DUPLICATE_LAYER_NAME: '同一孔内层名重复',
    DUPLICATE_INTERVAL_ROW: '层段行完全重复',
    TOTAL_DEPTH_DERIVED: '终孔深按最大层底埋深派生',
    NO_VALID_BOREHOLE: '没有可建模的孔',
    FILE_EMPTY: '文件为空',
    FILE_TOO_LARGE: '文件超过大小上限',
    ENCODING_INVALID: '文件不是合法 UTF-8',
    ENCODING_UNSUPPORTED: '不支持 UTF-16 编码',
    CSV_EMPTY: 'CSV 没有记录',
    CSV_UNTERMINATED_QUOTE: '双引号未闭合',
    ROW_LIMIT_EXCEEDED: '数据行数超限',
    PARAMS_INVALID: '引擎参数不合法',
    FILE_REQUIRED: '缺少必填文件',
    CONTRACT_VERSION_UNSUPPORTED: '契约版本不受支持',
    DEPTH_CONVENTION_UNSUPPORTED: '深度方言不受支持',
    CRS_UNSUPPORTED: '项目 CRS 无法映射到建模契约',
}

/** 诊断码的中文说明；未知码返回 fallback，界面至少不会只剩一个英文码。 */
export function diagnosticMessage(code: string | null | undefined, fallback = '建模输入校验失败'): string {
    if (!code) return fallback
    return DIAGNOSTIC_MESSAGES[code] ?? fallback
}

/**
 * 提交被 422 拒绝时，从错误信封 `details` 还原诊断行。
 * 后端不会为校验失败创建任务行，因此这些诊断只存在于本次提交的界面状态里。
 */
export function rowsFromErrorDetails(details: unknown, message = '建模输入校验失败'): DiagnosticRow[] {
    if (!Array.isArray(details)) return []
    return details
        .filter((item): item is ModelingFieldIssue => Boolean(item && typeof item === 'object'))
        .map(issue => {
            const row = fromEngineIssue(issue, message)
            // M01 的 FieldIssue 只有 reason，没有 message；按稳定码补中文说明
            return { ...row, severity: 'ERROR' as const, message: diagnosticMessage(issue.reason, message) }
        })
}

const DIAGNOSTIC_HEADER = ['severity', 'code', 'file', 'row', 'column', 'holeCode', 'message', 'source']

/** 导出诊断 CSV；行号列保持物理行号，方便对照原始表。 */
export function diagnosticsToCsv(rows: DiagnosticRow[]): string {
    const lines = [DIAGNOSTIC_HEADER.join(',')]
    for (const row of rows) {
        lines.push([
            row.severity,
            row.code,
            row.file,
            row.row ?? '',
            row.column,
            row.holeCode,
            row.message,
            row.source,
        ].map(csvCell).join(','))
    }
    return `${lines.join('\n')}\n`
}
