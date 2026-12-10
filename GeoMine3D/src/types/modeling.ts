/**
 * 建模任务类型（二期 U04，对齐 M01/M03 契约）。
 *
 * 字段名与 Java 后端 `ModelingTaskView` / `ModelingTaskEvent` 完全一致，
 * 不做前端别名，避免“接口改一个字母、界面静默显示空值”。
 */

/** M03 状态机（modeling_tasks.status）。 */
export type ModelingTaskStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'

/** 六阶段界面口径；后端 stage 是自由字符串（含引擎子阶段），由前端归并。 */
export type ModelingDisplayStage =
    | 'QUEUED'
    | 'VALIDATING_INPUT'
    | 'MODELING'
    | 'PREPARING_PACKAGE'
    | 'IMPORTING'
    | 'SUCCESS'

/** 引擎参数（M02 params.json 契约，默认值为论文 12-04 口径）。 */
export interface ModelingParameters {
    gridSpacing: number
    margin: number
    pinchThreshold: number
    displayScale: number
    externalCorrections: 'on' | 'off'
}

/** 一条 M01 逐行/文件级诊断。 */
export interface ModelingDiagnostic {
    severity: 'ERROR' | 'WARNING'
    code: string
    file: string | null
    row: number | null
    column: string | null
    holeCode: string | null
    expected: string | null
    actual: string | null
    message: string
}

/** 统一错误信封里的字段级明细，引擎失败诊断也复用。 */
export interface ModelingFieldIssue {
    objectCode: string | null
    field: string | null
    path: string | null
    expected: string | null
    actual: string | null
    reason: string | null
}

/** M03 任务诊断容器。 */
export interface ModelingTaskDiagnostics {
    validation: ModelingDiagnostic[]
    engineCode: string | null
    engineMessage: string | null
    engineDetails: ModelingFieldIssue[]
    stderrTail: string | null
}

/** M03 任务详情/列表项。 */
export interface ModelingTaskView {
    id: string
    projectId: string
    label: string
    status: ModelingTaskStatus
    stage: string
    progress: number
    message: string | null
    attemptNo: number
    retryOf: string | null
    retryable: boolean
    inputSha256: string | null
    contractVersion: string
    crsKey: string
    depthConvention: string
    parameters: ModelingParameters | null
    diagnostics: ModelingTaskDiagnostics | null
    logSummary: string | null
    engineProfile: Record<string, any> | null
    errorCode: string | null
    errorMessage: string | null
    versionId: string | null
    importRunId: string | null
    traceId: string | null
    createdAt: string | null
    updatedAt: string | null
    startedAt: string | null
    finishedAt: string | null
}

/** M03 SSE 快照（progress/done/failed 共用同一结构）。 */
export interface ModelingTaskEvent {
    id: string
    projectId: string
    status: ModelingTaskStatus
    stage: string
    progress: number
    message: string | null
    attemptNo: number
    retryable: boolean
    versionId: string | null
    importRunId: string | null
    traceId: string | null
    updatedAt: string | null
}

/** 列表信封 `meta`。 */
export interface ModelingTaskPageMeta {
    page: number
    pageSize: number
    total: number
}

/** 提交建模任务的表单输入。 */
export interface SubmitModelingInput {
    locationFile: File
    strataFile: File
    /** 可选外部支持表（x/y/z）；不传时引擎使用镜像内置冻结资产。 */
    supportFile?: File | null
    /** `terrainSupportFile` 与 `supportFile` 二选一；本页统一走通用 supportFile。 */
    label?: string
    contractVersion?: string
    depthConvention?: string
    parameters: ModelingParameters
}

/** M01 规范化契约版本与深度方言（本页固定，只读展示）。 */
export const MODELING_CONTRACT_VERSION = 'borehole-csv/v1'
export const MODELING_DEPTH_CONVENTION = 'top_bottom'
export const MODELING_DEFAULT_CRS = 'CGCS2000_GK_37'

/**
 * 论文 12-04 默认参数（与 Java `ModelingParameters.defaults()` / 引擎一致）。
 * `margin` 在引擎里是“冻结范围之外额外外扩”，论文口径为 0；
 * 默认参数必须让产物 `thesisProfile=true`。
 */
export const MODELING_DEFAULT_PARAMETERS: ModelingParameters = {
    gridSpacing: 200,
    margin: 0,
    pinchThreshold: 0.15,
    displayScale: 20,
    externalCorrections: 'on',
}

/** 参数面板的范围校验，与 Java `ModelingParameters.validate()` 一致。 */
export const MODELING_PARAMETER_RANGES = {
    gridSpacing: { min: 50, max: 1000, step: 10, unit: 'm', label: '网格间距' },
    margin: { min: 0, max: 5000, step: 10, unit: 'm', label: '外扩边距' },
    pinchThreshold: { min: 0, max: 10, step: 0.01, unit: 'm', label: '尖灭阈值' },
    displayScale: { min: 1, max: 100, step: 1, unit: '×', label: '显示倍率' },
} as const

/** 六阶段展示定义。 */
export const MODELING_STAGES: Array<{
    key: ModelingDisplayStage
    label: string
    range: string
    hint: string
}> = [
    { key: 'QUEUED', label: '排队', range: '0%', hint: '任务已登记，等待执行线程认领' },
    { key: 'VALIDATING_INPUT', label: '校验输入', range: '1–9%', hint: '双表规范化与逐行校验' },
    { key: 'MODELING', label: '引擎建模', range: '10–89%', hint: '容器内插值与产物导出' },
    { key: 'PREPARING_PACKAGE', label: '准备打包', range: '90%', hint: '校验引擎产物目录' },
    { key: 'IMPORTING', label: '导入版本', range: '90–99%', hint: 'W2 导入并登记 READY 版本' },
    { key: 'SUCCESS', label: '完成', range: '100%', hint: '版本登记成功' },
]

/** 状态中文名。 */
export const MODELING_STATUS_LABELS: Record<ModelingTaskStatus, string> = {
    PENDING: '排队中',
    RUNNING: '建模中',
    SUCCEEDED: '成功',
    FAILED: '失败',
}

/** 后端引擎子阶段 → 六阶段展示口径。 */
export function toDisplayStage(stage: string | null | undefined, status?: ModelingTaskStatus): ModelingDisplayStage {
    if (status === 'SUCCEEDED') return 'SUCCESS'
    const value = String(stage ?? '').toUpperCase()
    // 失败时后端保留最后业务阶段（如 IMPORTING_FAILED），按前缀归位，
    // 不能把导入失败画到“引擎建模”段。
    if (value.endsWith('_FAILED')) {
        const base = value.slice(0, -'_FAILED'.length)
        if (base === 'VALIDATING_INPUT') return 'VALIDATING_INPUT'
        if (base === 'PREPARING_PACKAGE') return 'PREPARING_PACKAGE'
        if (base === 'IMPORTING') return 'IMPORTING'
        return 'MODELING'
    }
    if (!value || value === 'QUEUED' || value === 'PENDING') return 'QUEUED'
    if (value === 'VALIDATING_INPUT') return 'VALIDATING_INPUT'
    if (value === 'PREPARING_PACKAGE') return 'PREPARING_PACKAGE'
    if (value === 'IMPORTING') return 'IMPORTING'
    if (value === 'SUCCESS' || value === 'SUCCEEDED') return 'SUCCESS'
    // PREPARING_INPUT / MODELING / EXPORTING / VERIFYING / FINALIZING / FAILED 都归入引擎建模段
    return 'MODELING'
}
