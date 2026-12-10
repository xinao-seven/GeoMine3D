/**
 * 建模任务 mock 适配器（U04 验证用，非生产数据）。
 *
 * 为什么需要：M03 分支尚未并入交付线，U04 只能在契约层实现并验证交互。
 * 本模块在 `javaFetch` 入口接管登录、项目/版本与 `modeling-tasks` 接口，
 * 其余路径返回 null 继续走真实请求，避免把整个 Java 数据源“假装成可用”。
 *
 * 开启方式（二选一）：
 * - 环境变量 `VITE_MODELING_MOCK=1`；
 * - URL `?modeling=mock`（便于单页冒烟，不影响其它脚本）。
 *
 * 行为与契约一致：
 * - 双表缺列/坐标越界/深度倒置 → 422 `MODELING_INPUT_INVALID` + `details`；
 * - 合法输入 → 创建 PENDING 任务，按六阶段推进，SSE 推 progress/done/failed；
 * - 层段名含 `FAIL_ENGINE`（或标签含 fail）→ 引擎阶段失败，`retryable=true`；
 * - 重试生成 `attemptNo+1` / `retryOf` 的新任务，并成功登记 mock 版本。
 */
import type {
    ModelingDiagnostic,
    ModelingFieldIssue,
    ModelingParameters,
    ModelingTaskEvent,
    ModelingTaskView,
} from '@/types/modeling'
import {
    MODELING_CONTRACT_VERSION,
    MODELING_DEFAULT_PARAMETERS,
    MODELING_DEPTH_CONVENTION,
} from '@/types/modeling'
import { parseCsv } from '@/utils/modelingCsv'

const MOCK_PROJECT_ID = '7'
const MOCK_TRACE = 'u04-mock-trace'
const MOCK_VERSION_ON_SUCCESS = '8'

interface MockVersion {
    id: string
    projectId: string
    versionNo: number
    label: string
    state: string
    crsKey: string
    originM: { x: number; y: number; z: number }
    displayZScale: number
    catalogSha256: string
    packageManifestSha256: string
    boreholeSnapshotSha256: string
    sealedAt: string
}

const versions: MockVersion[] = [
    {
        id: '7', projectId: MOCK_PROJECT_ID, versionNo: 7, label: '12-04 正式包',
        state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37',
        originM: { x: 37428072.485, y: 4300144.085, z: 1149.6585127075148 },
        displayZScale: 20, catalogSha256: 'mock-catalog-7', packageManifestSha256: 'mock-package-7',
        boreholeSnapshotSha256: 'mock-snapshot-7', sealedAt: '2026-12-04T08:00:00Z',
    },
]

const project = {
    id: MOCK_PROJECT_ID,
    name: '锦界煤矿（U04 Mock）',
    description: 'U04 建模任务交互验证用 Java 后端替身；不写入任何真实模型。',
    crsKey: 'Gauss-Kruger',
    activeVersionId: '7',
    revision: 2,
    updatedAt: '2026-12-10T08:00:00Z',
    archivedAt: null,
}

const tasks: ModelingTaskView[] = []
/** taskId → 提交时的纳入孔/层段数（重试任务沿用，用于成功文案） */
const taskMeta = new Map<string, { holeCount: number; segmentCount: number }>()
let taskSeq = 100
/** taskId → 取消模拟的清理函数 */
const simulations = new Map<string, () => void>()

/** mock 是否启用（环境变量或 URL 开关）。 */
export function isModelingMockEnabled(): boolean {
    const env = import.meta.env as Record<string, unknown>
    if (String(env.VITE_MODELING_MOCK ?? '').trim() === '1') return true
    if (typeof window === 'undefined') return false
    return new URLSearchParams(window.location.search).get('modeling') === 'mock'
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Trace-Id': MOCK_TRACE,
        },
    })
}

function envelope(data: unknown, meta?: unknown): Response {
    return json(meta ? { data, meta } : { data })
}

function pageOf<T>(items: T[], url: URL): { data: T[]; meta: { page: number; pageSize: number; total: number } } {
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') || 20))
    const start = (page - 1) * pageSize
    return {
        data: items.slice(start, start + pageSize),
        meta: { page, pageSize, total: items.length },
    }
}

function findTask(taskId: string): ModelingTaskView | undefined {
    return tasks.find(task => task.id === taskId)
}

function eventOf(task: ModelingTaskView): ModelingTaskEvent {
    return {
        id: task.id,
        projectId: task.projectId,
        status: task.status,
        stage: task.stage,
        progress: task.progress,
        message: task.message,
        attemptNo: task.attemptNo,
        retryable: task.retryable,
        versionId: task.versionId,
        importRunId: task.importRunId,
        traceId: task.traceId,
        updatedAt: task.updatedAt,
    }
}

function nowIso(): string {
    return new Date().toISOString()
}

/** 解析引擎参数；与 ModelingParameters.fromMap 的范围校验保持一致。 */
function parseParameters(raw: string | null): { parameters: ModelingParameters | null; issue: ModelingFieldIssue | null } {
    let map: Record<string, unknown> = {}
    if (raw && raw.trim()) {
        try {
            const parsed = JSON.parse(raw)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { parameters: null, issue: paramsIssue('params', 'JSON 对象', raw, 'PARAMS_INVALID') }
            }
            map = parsed as Record<string, unknown>
        } catch {
            return { parameters: null, issue: paramsIssue('params', 'JSON 对象', raw, 'PARAMS_INVALID') }
        }
    }
    const number = (key: keyof typeof MODELING_DEFAULT_PARAMETERS): number | ModelingFieldIssue => {
        const value = map[key]
        if (value === undefined || value === null) return Number(MODELING_DEFAULT_PARAMETERS[key])
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return paramsIssue(key, '数字', value, 'PARAMS_INVALID')
        }
        return value
    }
    const gridSpacing = number('gridSpacing')
    if (typeof gridSpacing !== 'number') return { parameters: null, issue: gridSpacing }
    const margin = number('margin')
    if (typeof margin !== 'number') return { parameters: null, issue: margin }
    const pinchThreshold = number('pinchThreshold')
    if (typeof pinchThreshold !== 'number') return { parameters: null, issue: pinchThreshold }
    const displayScale = number('displayScale')
    if (typeof displayScale !== 'number') return { parameters: null, issue: displayScale }

    const range: Array<[keyof ModelingParameters, number, number, number]> = [
        ['gridSpacing', gridSpacing, 50, 1000],
        ['margin', margin, 0, 5000],
        ['pinchThreshold', pinchThreshold, 0, 10],
        ['displayScale', displayScale, 1, 100],
    ]
    for (const [field, value, min, max] of range) {
        if (value < min || value > max) {
            return { parameters: null, issue: paramsIssue(field, `${min}..${max}`, value, 'PARAMS_INVALID') }
        }
    }
    const rawCorrections = map.externalCorrections
    let externalCorrections: 'on' | 'off' = MODELING_DEFAULT_PARAMETERS.externalCorrections
    if (rawCorrections !== undefined && rawCorrections !== null) {
        if (typeof rawCorrections === 'boolean') externalCorrections = rawCorrections ? 'on' : 'off'
        else if (rawCorrections === 'on' || rawCorrections === 'off') externalCorrections = rawCorrections
        else {
            return { parameters: null, issue: paramsIssue('externalCorrections', 'on/off', rawCorrections, 'PARAMS_INVALID') }
        }
    }
    return {
        parameters: { gridSpacing, margin, pinchThreshold, displayScale, externalCorrections },
        issue: null,
    }
}

function paramsIssue(field: string, expected: string, actual: unknown, reason: string): ModelingFieldIssue {
    return {
        objectCode: null,
        field,
        path: 'params',
        expected,
        actual: actual === null || actual === undefined ? null : String(actual),
        reason,
    }
}

interface ValidationOutcome {
    errors: ModelingFieldIssue[]
    warnings: ModelingDiagnostic[]
    holeCount: number
    segmentCount: number
    failEngine: boolean
}

/** xlsx 是 ZIP/OOXML；mock 不内置解析器，遇到时明确说明而非把二进制当 CSV 误报。 */
async function looksLikeXlsx(file: File): Promise<boolean> {
    if (!/\.xlsx$/i.test(file.name)) return false
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b
        && (head[2] === 0x03 || head[2] === 0x05) && (head[3] === 0x04 || head[3] === 0x06)
}

/** 双表逐行校验的 mock 版：覆盖 M01 最常见的错误/告警类别。 */
async function validateUpload(
    locationFile: File,
    strataFile: File,
    label: string,
): Promise<ValidationOutcome> {
    const errors: ModelingFieldIssue[] = []
    const warnings: ModelingDiagnostic[] = []
    const locationRows = parseCsv(await locationFile.text()).rows
    const strataRows = parseCsv(await strataFile.text()).rows

    const checkHeader = (rows: string[][], file: string, required: string[]) => {
        if (!rows.length) {
            errors.push({ objectCode: null, field: null, path: file, expected: required.join(','), actual: null, reason: 'CSV_EMPTY' })
            return new Map<string, number>()
        }
        const header = rows[0].map(cell => cell.trim())
        const index = new Map<string, number>()
        header.forEach((column, position) => {
            if (!index.has(column)) index.set(column, position)
        })
        for (const column of required) {
            if (!index.has(column)) {
                errors.push({
                    objectCode: null, field: column, path: `${file}#L1`,
                    expected: column, actual: header.join(','), reason: 'COLUMN_MISSING',
                })
            }
        }
        return index
    }

    const locationIndex = checkHeader(locationRows, 'locationFile', ['borehole_id', 'x', 'y', 'z'])
    const strataIndex = checkHeader(strataRows, 'strataFile', ['borehole_id', 'layer_name', 'top_depth', 'bottom_depth'])
    if (!locationIndex.size || !strataIndex.size) {
        return { errors, warnings, holeCount: 0, segmentCount: 0, failEngine: false }
    }

    const location = new Map<string, { row: number; id: string }>()
    for (let i = 1; i < locationRows.length; i += 1) {
        const row = locationRows[i]
        const physicalRow = i + 1
        const id = String(row[locationIndex.get('borehole_id')!] ?? '').trim()
        const x = Number(row[locationIndex.get('x')!])
        const y = Number(row[locationIndex.get('y')!])
        const z = Number(row[locationIndex.get('z')!])
        if (!id) {
            errors.push({ objectCode: null, field: 'borehole_id', path: `locationFile#L${physicalRow}`, expected: '非空', actual: '', reason: 'VALUE_REQUIRED' })
            continue
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            errors.push({ objectCode: id, field: 'x/y/z', path: `locationFile#L${physicalRow}`, expected: '数值', actual: row.join(','), reason: 'NUMBER_INVALID' })
            continue
        }
        if (x < 37_000_000 || x >= 38_000_000) {
            errors.push({ objectCode: id, field: 'x', path: `locationFile#L${physicalRow}`, expected: '37 带号前缀', actual: String(x), reason: 'COORDINATE_ZONE_MISMATCH' })
            continue
        }
        if (location.has(id)) {
            errors.push({ objectCode: id, field: 'borehole_id', path: `locationFile#L${physicalRow}`, expected: '唯一', actual: id, reason: 'DUPLICATE_BOREHOLE_ID' })
            continue
        }
        location.set(id, { row: physicalRow, id })
    }

    const holesWithStrata = new Set<string>()
    let segmentCount = 0
    let failEngine = false
    for (let i = 1; i < strataRows.length; i += 1) {
        const row = strataRows[i]
        const physicalRow = i + 1
        const id = String(row[strataIndex.get('borehole_id')!] ?? '').trim()
        const layer = String(row[strataIndex.get('layer_name')!] ?? '').trim()
        const top = Number(row[strataIndex.get('top_depth')!])
        const bottom = Number(row[strataIndex.get('bottom_depth')!])
        if (/FAIL_ENGINE/i.test(layer)) failEngine = true
        if (!layer || !id) {
            errors.push({ objectCode: id || null, field: 'layer_name', path: `strataFile#L${physicalRow}`, expected: '非空', actual: row.join(','), reason: 'VALUE_REQUIRED' })
            continue
        }
        if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
            errors.push({ objectCode: id, field: 'top_depth/bottom_depth', path: `strataFile#L${physicalRow}`, expected: '数值', actual: row.join(','), reason: 'NUMBER_INVALID' })
            continue
        }
        if (!location.has(id)) {
            errors.push({ objectCode: id, field: 'borehole_id', path: `strataFile#L${physicalRow}`, expected: '位置表存在该孔', actual: id, reason: 'STRATA_HOLE_WITHOUT_LOCATION' })
            continue
        }
        if (top < 0 || bottom < 0) {
            errors.push({ objectCode: id, field: 'top_depth/bottom_depth', path: `strataFile#L${physicalRow}`, expected: '>= 0', actual: `${top}/${bottom}`, reason: 'DEPTH_NEGATIVE' })
            continue
        }
        if (top > bottom) {
            errors.push({ objectCode: id, field: 'bottom_depth', path: `strataFile#L${physicalRow}`, expected: '>= top_depth', actual: `${top}/${bottom}`, reason: 'DEPTH_ORDER_INVALID' })
            continue
        }
        holesWithStrata.add(id)
        segmentCount += 1
        if (bottom - top <= 1e-6) {
            warnings.push({
                severity: 'WARNING', code: 'ZERO_THICKNESS', file: 'strataFile', row: physicalRow,
                column: 'bottom_depth', holeCode: id, expected: null, actual: `${top}/${bottom}`,
                message: '层段厚度为 0，按尖灭处理，任务继续。',
            })
        }
    }

    for (const [id, info] of location) {
        if (!holesWithStrata.has(id)) {
            warnings.push({
                severity: 'WARNING', code: 'BOREHOLE_WITHOUT_STRATA', file: 'locationFile', row: info.row,
                column: 'borehole_id', holeCode: id, expected: null, actual: id,
                message: '位置表有孔但层段表无有效层段，该孔已从建模中排除。',
            })
        }
    }
    if (!errors.length && holesWithStrata.size === 0) {
        errors.push({ objectCode: null, field: null, path: 'strataFile', expected: '至少 1 个有效孔', actual: '0', reason: 'NO_VALID_BOREHOLE' })
    }
    if (/fail/i.test(label)) failEngine = true
    const holeCount = holesWithStrata.size
    return { errors, warnings, holeCount, segmentCount, failEngine }
}

function createTask(input: {
    label: string
    parameters: ModelingParameters
    warnings: ModelingDiagnostic[]
    holeCount: number
    segmentCount: number
    failEngine: boolean
    attemptNo: number
    retryOf: string | null
}): ModelingTaskView {
    taskSeq += 1
    const timestamp = nowIso()
    const task: ModelingTaskView = {
        id: String(taskSeq),
        projectId: MOCK_PROJECT_ID,
        label: input.label || '建模任务',
        status: 'PENDING',
        stage: 'QUEUED',
        progress: 0,
        message: '任务已登记，等待执行线程认领',
        attemptNo: input.attemptNo,
        retryOf: input.retryOf,
        retryable: false,
        inputSha256: `mock-input-${taskSeq}`,
        contractVersion: MODELING_CONTRACT_VERSION,
        crsKey: 'CGCS2000_GK_37',
        depthConvention: MODELING_DEPTH_CONVENTION,
        parameters: input.parameters,
        diagnostics: {
            validation: input.warnings,
            engineCode: null,
            engineMessage: null,
            engineDetails: [],
            stderrTail: null,
        },
        logSummary: null,
        engineProfile: null,
        errorCode: null,
        errorMessage: null,
        versionId: null,
        importRunId: null,
        traceId: `mock-trace-${taskSeq}`,
        createdAt: timestamp,
        updatedAt: timestamp,
        startedAt: null,
        finishedAt: null,
    }
    tasks.unshift(task)
    taskMeta.set(task.id, { holeCount: input.holeCount, segmentCount: input.segmentCount })
    startSimulation(task, {
        failEngine: input.failEngine,
        holeCount: input.holeCount,
        segmentCount: input.segmentCount,
    })
    return task
}

interface SimulationMeta {
    failEngine: boolean
    holeCount: number
    segmentCount: number
}

/** 六阶段模拟；约 2.6 s 完成，SSE 轮询能看到完整过程。 */
function startSimulation(task: ModelingTaskView, meta: SimulationMeta) {
    simulations.get(task.id)?.()
    const timers: number[] = []
    let cancelled = false
    const apply = (patch: Partial<ModelingTaskView>) => {
        if (cancelled) return
        Object.assign(task, patch, { updatedAt: nowIso() })
    }
    const steps: Array<{ after: number; patch: Partial<ModelingTaskView> }> = [
        { after: 140, patch: { status: 'RUNNING', stage: 'VALIDATING_INPUT', progress: 1, message: '输入校验通过，准备任务目录', startedAt: nowIso() } },
        { after: 260, patch: { stage: 'PREPARING_INPUT', progress: 5, message: '任务目录就绪，启动建模引擎' } },
        { after: 360, patch: { stage: 'MODELING', progress: 10, message: '界面插值 1/15' } },
        { after: 300, patch: { progress: 28, message: '界面插值 5/15' } },
        { after: 300, patch: { progress: 46, message: '界面插值 9/15' } },
        { after: 300, patch: { progress: 64, message: '界面插值 13/15' } },
        { after: 300, patch: { progress: 79, message: '界面插值 15/15' } },
        { after: 260, patch: { stage: 'EXPORTING', progress: 84, message: '导出网格与目录' } },
        { after: 240, patch: { stage: 'PREPARING_PACKAGE', progress: 90, message: '引擎产物就绪，准备导入版本' } },
        { after: 260, patch: { stage: 'IMPORTING', progress: 95, message: '导入 hybrid 包并登记版本' } },
    ]
    let elapsed = 0
    for (const step of steps) {
        elapsed += step.after
        // 失败场景在 MODELING 41% 左右终止，保留可重试状态
        if (meta.failEngine && step.patch.progress && step.patch.progress > 41) continue
        timers.push(window.setTimeout(() => apply(step.patch), elapsed))
    }
    timers.push(window.setTimeout(() => {
        if (meta.failEngine) {
            const diagnostic: ModelingFieldIssue = {
                objectCode: null,
                field: 'controls',
                path: 'engine',
                expected: '每个层位 ≥2 个实测控制点',
                actual: '局部煤2-2 控制点不足',
                reason: 'CONTROLS_OBSERVED',
            }
            apply({
                status: 'FAILED',
                stage: 'MODELING',
                progress: 41,
                message: '引擎拒绝：局部煤2-2 实测控制点不足',
                errorCode: 'MODELING_ENGINE_FAILED',
                errorMessage: '建模引擎返回退出码 3：局部煤2-2 实测控制点不足（mock）',
                retryable: true,
                finishedAt: nowIso(),
                diagnostics: {
                    validation: task.diagnostics?.validation ?? [],
                    engineCode: 'CONTROLS_OBSERVED',
                    engineMessage: '局部煤2-2 实测控制点不足（mock）',
                    engineDetails: [diagnostic],
                    stderrTail: '[mock] engine exit 3\n[mock] CONTROLS_OBSERVED: 局部煤2-2 控制点不足\n',
                },
            })
        } else {
            if (!versions.some(item => item.id === MOCK_VERSION_ON_SUCCESS)) {
                versions.push({
                    id: MOCK_VERSION_ON_SUCCESS, projectId: MOCK_PROJECT_ID, versionNo: 8,
                    label: task.label, state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37',
                    originM: { x: 37428072.485, y: 4300144.085, z: 1149.6585127075148 },
                    displayZScale: 20, catalogSha256: 'mock-catalog-8',
                    packageManifestSha256: `mock-package-${task.id}`,
                    boreholeSnapshotSha256: `mock-snapshot-${task.id}`,
                    sealedAt: nowIso(),
                })
            }
            apply({
                status: 'SUCCEEDED',
                stage: 'SUCCEEDED',
                progress: 100,
                message: `建模完成：${meta.holeCount} 孔 / ${meta.segmentCount} 层段`,
                versionId: MOCK_VERSION_ON_SUCCESS,
                importRunId: `mock-import-${task.id}`,
                retryable: false,
                finishedAt: nowIso(),
                engineProfile: {
                    image: 'geomine3d/modeling-engine:0.1.0',
                    imageId: 'sha256:mock-engine',
                    engineVersion: '0.1.0',
                    parameters: task.parameters,
                    externalCorrections: task.parameters?.externalCorrections,
                    mesh: { nodes: 123456, gridSpacing: task.parameters?.gridSpacing },
                    durationSeconds: 2.6,
                    packageMode: 'hybrid',
                    versionId: MOCK_VERSION_ON_SUCCESS,
                    importRunId: `mock-import-${task.id}`,
                    thesisProfile: { vendored: true, verified: true, commit: 'mock' },
                },
            })
        }
    }, elapsed + 320))
    simulations.set(task.id, () => {
        cancelled = true
        timers.forEach(timer => window.clearTimeout(timer))
        simulations.delete(task.id)
    })
}

/** SSE：先发当前快照，状态变化推 progress，终态推 done/failed 后关闭。 */
function sseResponse(task: ModelingTaskView, signal?: AbortSignal | null): Response {
    const encoder = new TextEncoder()
    let timer = 0
    let closed = false
    let lastSignature = ''

    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            const send = (event: string, data: unknown) => {
                const payload = typeof data === 'string' ? data : JSON.stringify(data)
                controller.enqueue(encoder.encode(`event: ${event}\ndata: ${payload}\n\n`))
            }
            const finish = () => {
                closed = true
                window.clearTimeout(timer)
                try { controller.close() } catch { /* 已关闭 */ }
            }
            const tick = () => {
                if (closed) return
                const current = findTask(task.id)
                if (!current) {
                    send('error', '建模任务不存在或已被删除')
                    finish()
                    return
                }
                const event = eventOf(current)
                const signature = `${event.status}|${event.progress}|${event.stage}`
                if (signature !== lastSignature) {
                    lastSignature = signature
                    send('progress', event)
                }
                if (current.status === 'SUCCEEDED') {
                    send('done', event)
                    finish()
                    return
                }
                if (current.status === 'FAILED') {
                    send('failed', event)
                    finish()
                    return
                }
                timer = window.setTimeout(tick, 120)
            }
            tick()
        },
        cancel() {
            closed = true
            window.clearTimeout(timer)
        },
    })

    signal?.addEventListener('abort', () => {
        closed = true
        window.clearTimeout(timer)
    }, { once: true })

    return new Response(stream, {
        status: 200,
        headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            'X-Trace-Id': MOCK_TRACE,
        },
    })
}

/**
 * mock 请求入口。返回 null 表示“本适配器不处理”，调用方继续真实请求。
 */
export async function mockJavaFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
    const method = String(init.method || 'GET').toUpperCase()
    const url = new URL(path, 'http://u04.mock')
    const pathname = url.pathname

    if (method === 'POST' && pathname === '/auth/login') {
        return json({ data: { accessToken: 'u04-mock-token', tokenType: 'Bearer', expiresIn: 3600 } })
    }
    if (method === 'GET' && pathname === '/projects') {
        const result = pageOf([project], url)
        return json({ data: result.data, meta: result.meta })
    }
    const projectMatch = /^\/projects\/([^/]+)$/.exec(pathname)
    if (method === 'GET' && projectMatch) {
        if (projectMatch[1] === MOCK_PROJECT_ID) return envelope(project)
        return json({ code: 'PROJECT_NOT_FOUND', message: '项目不存在', traceId: MOCK_TRACE }, 404)
    }
    if (method === 'GET' && pathname === `/projects/${MOCK_PROJECT_ID}/versions`) {
        return envelope(versions)
    }
    const versionMatch = new RegExp(`^/projects/${MOCK_PROJECT_ID}/versions/([^/]+)$`).exec(pathname)
    if (method === 'GET' && versionMatch) {
        const found = versions.find(item => item.id === versionMatch[1])
        return found
            ? envelope(found)
            : json({ code: 'VERSION_NOT_FOUND', message: '版本不存在', traceId: MOCK_TRACE }, 404)
    }
    if (method === 'GET' && new RegExp(`^/projects/${MOCK_PROJECT_ID}/versions/[^/]+/assets$`).test(pathname)) {
        return envelope([])
    }

    const taskBase = `/projects/${MOCK_PROJECT_ID}/modeling-tasks`
    if (pathname === taskBase && method === 'GET') {
        const status = url.searchParams.get('status')
        const filtered = status ? tasks.filter(task => task.status === status) : tasks
        const result = pageOf(filtered, url)
        return json({ data: result.data, meta: result.meta })
    }
    if (pathname === taskBase && method === 'POST') {
        const form = init.body
        if (!(form instanceof FormData)) {
            return json({ code: 'MODELING_INPUT_INVALID', message: '提交必须是 multipart/form-data', details: [], traceId: MOCK_TRACE }, 422)
        }
        const locationFile = form.get('locationFile')
        const strataFile = form.get('strataFile')
        if (!(locationFile instanceof File) || !(strataFile instanceof File)) {
            return json({
                code: 'MODELING_INPUT_INVALID',
                message: '建模输入校验失败：缺少必填文件',
                details: [
                    missingFileIssue('locationFile', locationFile),
                    missingFileIssue('strataFile', strataFile),
                ].filter(Boolean),
                traceId: MOCK_TRACE,
            }, 422)
        }
        const label = String(form.get('label') ?? '').trim()
        const paramsRaw = form.get('paramsJson')
        const parsedParams = parseParameters(typeof paramsRaw === 'string' ? paramsRaw : null)
        if (parsedParams.issue || !parsedParams.parameters) {
            return json({
                code: 'MODELING_INPUT_INVALID',
                message: '建模参数不合法',
                details: [parsedParams.issue],
                traceId: MOCK_TRACE,
            }, 422)
        }
        if (await looksLikeXlsx(locationFile) || await looksLikeXlsx(strataFile)) {
            // mock 只模拟 CSV 逐行校验；.xlsx 解析属于真实 Java M01（XlsxReader）。
            return json({
                code: 'MODELING_INPUT_INVALID',
                message: 'mock 适配器不解析 .xlsx 内容；请连接真实 Java 后端验证逐行诊断',
                details: [{
                    objectCode: null, field: null, path: 'mock',
                    expected: '真实 Java M01（支持 .xlsx）', actual: 'mock 适配器',
                    reason: 'MOCK_XLSX_UNSUPPORTED',
                }],
                traceId: MOCK_TRACE,
            }, 422)
        }
        const outcome = await validateUpload(locationFile, strataFile, label)
        if (outcome.errors.length) {
            return json({
                code: 'MODELING_INPUT_INVALID',
                message: `建模输入校验失败：共 ${outcome.errors.length} 个错误`,
                details: outcome.errors,
                traceId: MOCK_TRACE,
            }, 422)
        }
        const task = createTask({
            label: label || '建模任务',
            parameters: parsedParams.parameters,
            warnings: outcome.warnings,
            holeCount: outcome.holeCount,
            segmentCount: outcome.segmentCount,
            failEngine: outcome.failEngine,
            attemptNo: 1,
            retryOf: null,
        })
        return json({ data: task }, 202)
    }

    const taskMatch = new RegExp(`^${taskBase}/([^/]+)$`).exec(pathname)
    if (method === 'GET' && taskMatch) {
        const task = findTask(taskMatch[1])
        return task ? envelope(task) : json({ code: 'TASK_NOT_FOUND', message: '建模任务不存在', traceId: MOCK_TRACE }, 404)
    }
    const retryMatch = new RegExp(`^${taskBase}/([^/]+)/retry$`).exec(pathname)
    if (method === 'POST' && retryMatch) {
        const source = findTask(retryMatch[1])
        if (!source) return json({ code: 'TASK_NOT_FOUND', message: '建模任务不存在', traceId: MOCK_TRACE }, 404)
        if (source.status !== 'FAILED' || !source.retryable) {
            return json({ code: 'MODELING_TASK_NOT_RETRYABLE', message: '当前任务不可重试', traceId: MOCK_TRACE }, 409)
        }
        // 重试沿用同一输入；mock 不模拟“再次失败”，便于验证成功衔接
        const meta = taskMeta.get(source.id) ?? { holeCount: 0, segmentCount: 0 }
        const task = createTask({
            label: source.label,
            parameters: source.parameters ?? MODELING_DEFAULT_PARAMETERS,
            warnings: source.diagnostics?.validation ?? [],
            holeCount: meta.holeCount,
            segmentCount: meta.segmentCount,
            failEngine: false,
            attemptNo: source.attemptNo + 1,
            retryOf: source.id,
        })
        return json({ data: task }, 202)
    }
    const eventsMatch = new RegExp(`^${taskBase}/([^/]+)/events$`).exec(pathname)
    if (method === 'GET' && eventsMatch) {
        const task = findTask(eventsMatch[1])
        if (!task) {
            return new Response('event: error\ndata: 建模任务不存在或已被删除\n\n', {
                status: 200,
                headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
            })
        }
        return sseResponse(task, init.signal)
    }

    return null
}

function missingFileIssue(field: string, value: FormDataEntryValue | null): ModelingFieldIssue {
    return {
        objectCode: null,
        field,
        path: field,
        expected: '非空文件',
        actual: value ? '空文件' : '缺失',
        reason: 'FILE_REQUIRED',
    }
}
