/**
 * 剖面环数据获取 —— 全应用唯一的数据源切换点。
 *
 * 数据源由工作上下文决定（`api/workContext`）：
 * - `fixture` / `python`（历史项目）：B—B′ 论文口径开发夹具
 *   `public/fixtures/section-bb-prime.json`（12-04 包，8 对象 / 27 环）；
 * - `java`：W4-01 正式分析接口
 *   `POST /api/v1/projects/{p}/analysis/section`（BREAKDOWN §2.2 P0-3 /
 *   W4-ACCEPTANCE §3.1），返回项目 CRS 真实坐标。
 *
 * 首版 `VITE_SECTION_SOURCE` 仍作为“路由未指定 source 时”的默认值；
 * 但请求路径里的项目与版本统一从上下文读取，不再读模块级常量。
 *
 * F3 追加：端点可拖拽后，`fetchSectionResult` 接收任意 A/B 与 AbortSignal。
 * - java 模式：把新端点直接发给 W4-01 接口；
 * - fixture 模式：冻结夹具只包含 B—B′ 一条线的环，任意线会抛
 *   `SectionLineUnsupportedError`，由 UI 给出明确提示；
 * - 测试/联调用 `setSectionProviderOverride` 注入接口级 provider（不改变产物行为，
 *   默认恒为 null），F3 的自动化验证用它模拟 Java 返回与网络延迟。
 */
import type { SectionCorridor, SectionPoint2, SectionResult } from '@/types'
import {
    JAVA_API_BASE,
    getJavaVersion,
    javaRequest,
    resolveJavaVersion,
} from './javaClient'
import { ENV_SECTION_SOURCE, readEnv } from './env'
import { combineSignals, getContextSignal, getWorkContext } from './workContext'

export type SectionDataSource = 'fixture' | 'java'

/** 首版兼容导出：环境变量默认数据源；运行期判断请用 `getSectionDataSource()` */
export const SECTION_DATA_SOURCE: SectionDataSource = ENV_SECTION_SOURCE

/** 首版兼容导出：默认数据源展示名（界面只出现正式口径，不暴露实现来源） */
export const SECTION_DATA_SOURCE_LABEL =
    SECTION_DATA_SOURCE === 'java' ? '版本分析接口' : '本地冻结数据'

/** 数据源展示名（面板与取证脚本读取；java 以外的历史项目仍走夹具） */
export function sectionSourceLabel(source: 'java' | 'fixture' | 'python'): string {
    return source === 'java' ? '版本分析接口' : '本地冻结数据'
}

const SECTION_FIXTURE_URL = '/fixtures/section-bb-prime.json'

/**
 * B—B′ 论文精确端点与走廊半宽。
 *
 * 数值与 W4-ACCEPTANCE §3.1、冻结 Golden 及夹具逐位一致：
 * A(37421672.485, 4300144.085) → B(37434472.485, 4300144.085)，
 * 长度 12800.00 m，走廊 ±300 m。闸门 G6 要求浏览器送达 Java 的就是这组端点。
 */
export const BB_PRIME_ENDPOINTS = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    corridorHalfWidthM: 300,
} as const

/** 一次剖面请求（BREAKDOWN §2.2 P0-3 SectionRequest 的前端子集） */
export interface SectionRequest {
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM?: number
    /** 固定历史版本（书签恢复用）；缺省时用上下文版本 */
    modelVersionId?: string
}

/** 请求选项：signal 用于取消过期请求 */
export interface SectionFetchOptions {
    signal?: AbortSignal
}

/** 可替换的剖面数据源（接口抽象；默认实现见 fetchSectionResult） */
export type SectionProvider = (
    request: SectionRequest,
    options?: SectionFetchOptions,
) => Promise<SectionResult>

export const DEFAULT_SECTION_REQUEST: SectionRequest = {
    a: { ...BB_PRIME_ENDPOINTS.a },
    b: { ...BB_PRIME_ENDPOINTS.b },
    corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
}

let providerOverride: SectionProvider | null = null

/**
 * 注入剖面 provider（仅测试/联调用）。
 * 传 null 恢复默认数据源。生产页面不会主动调用它。
 */
export function setSectionProviderOverride(provider: SectionProvider | null) {
    providerOverride = provider
}

/** 当前是否注入了自定义 provider（UI 据此允许任意线编辑） */
export function hasSectionProviderOverride() {
    return providerOverride !== null
}

/** 冻结夹具只含 B—B′；任意线请求在 fixture 模式下的明确错误 */
export class SectionLineUnsupportedError extends Error {
    readonly code = 'SECTION_LINE_UNSUPPORTED'

    constructor(message = '冻结夹具仅包含 B—B′ 一条剖面线，任意端点拖动需要 Java 数据源或已注入的测试 provider') {
        super(message)
        this.name = 'SectionLineUnsupportedError'
    }
}

/** 判断请求端点是否仍是 B—B′（1e-6 m 容差，与剖面端点最小距离约定同量级） */
export function isDefaultSectionLine(a: SectionPoint2, b: SectionPoint2, tolerance = 1e-6) {
    return (
        Math.abs(a.x - BB_PRIME_ENDPOINTS.a.x) <= tolerance &&
        Math.abs(a.y - BB_PRIME_ENDPOINTS.a.y) <= tolerance &&
        Math.abs(b.x - BB_PRIME_ENDPOINTS.b.x) <= tolerance &&
        Math.abs(b.y - BB_PRIME_ENDPOINTS.b.y) <= tolerance
    )
}

/** 当前上下文是否使用 Java 剖面接口 */
export function getSectionDataSource(): SectionDataSource {
    return getWorkContext().source === 'java' ? 'java' : 'fixture'
}

/** 冻结请求快照；同一快照同时发环与走廊两路 Java 请求。 */
export interface SectionSnapshot {
    projectId: string
    modelVersionId: string
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    /**
     * 分析孔采用工作台展示的全量实测孔（RESOURCE 182 孔），而不是版本原生 12 孔快照。
     * 只有 Java 分析接口消费该标记；夹具模式没有该字段。
     */
    useResourceBoreholes?: boolean
}

/** 两个 POST 的入参逐字段一致；切版本只解析一次，避免请求中途换版。 */
export function sectionBody(snapshot: SectionSnapshot) {
    return {
        modelVersionId: snapshot.modelVersionId,
        a: { ...snapshot.a },
        b: { ...snapshot.b },
        corridorHalfWidthM: snapshot.corridorHalfWidthM,
        useResourceBoreholes: snapshot.useResourceBoreholes ?? false,
    }
}

export function validateSectionSnapshot(snapshot: SectionSnapshot): string | null {
    if (![snapshot.a.x, snapshot.a.y, snapshot.b.x, snapshot.b.y, snapshot.corridorHalfWidthM].every(Number.isFinite)) {
        return '端点与走廊半宽必须是有限数字'
    }
    if (Math.hypot(snapshot.b.x - snapshot.a.x, snapshot.b.y - snapshot.a.y) < 1) {
        return 'A、B 两点间距必须至少为 1 m'
    }
    if (snapshot.corridorHalfWidthM <= 0) return '走廊半宽必须大于 0'
    return null
}

export function snapshotMatchesResult(snapshot: SectionSnapshot, result: SectionResult | SectionCorridor) {
    return String(result.modelVersionId) === snapshot.modelVersionId
        && Math.abs(result.a.x - snapshot.a.x) <= 1e-6
        && Math.abs(result.a.y - snapshot.a.y) <= 1e-6
        && Math.abs(result.b.x - snapshot.b.x) <= 1e-6
        && Math.abs(result.b.y - snapshot.b.y) <= 1e-6
        && Math.abs(result.corridorHalfWidthM - snapshot.corridorHalfWidthM) <= 1e-9
}

async function javaSnapshot(request: SectionRequest, signal?: AbortSignal): Promise<SectionSnapshot> {
    const context = getWorkContext()
    const version = request.modelVersionId
        ? await getJavaVersion(request.modelVersionId, signal, context.projectId)
        : await resolveJavaVersion(signal)
    return {
        projectId: context.projectId,
        modelVersionId: String(version.id),
        a: { ...request.a },
        b: { ...request.b },
        corridorHalfWidthM: request.corridorHalfWidthM ?? BB_PRIME_ENDPOINTS.corridorHalfWidthM,
        useResourceBoreholes: true,
    }
}

/**
 * 用已冻结快照发环请求。
 * 走廊请求（fetchSectionCorridor）与该函数逐字段共用 `sectionBody(snapshot)`，
 * 保证两条 Java POST 的项目、版本、端点与半宽完全一致。
 */
export async function fetchSectionResultForSnapshot(
    snapshot: SectionSnapshot,
    signal?: AbortSignal,
): Promise<SectionResult> {
    const invalid = validateSectionSnapshot(snapshot)
    if (invalid) throw new Error(invalid)
    const result = await javaRequest<SectionResult>(
        `/projects/${snapshot.projectId}/analysis/section`,
        { method: 'POST', signal, body: JSON.stringify(sectionBody(snapshot)) },
    )
    if (!result || !Array.isArray(result.objects)) throw new Error('Java 剖面响应缺少 objects')
    if (!snapshotMatchesResult(snapshot, result)) throw new Error('剖面响应与当前端点或版本不一致，已丢弃')
    const version = await getJavaVersion(snapshot.modelVersionId, signal, snapshot.projectId)
    if (version.originM) {
        result.provenance = {
            note: `Java 正式剖面接口：project ${snapshot.projectId} / version ${version.id}`,
            frozenService: result.algorithmVersion,
            originRestore: { x: version.originM.x, y: version.originM.y, z: version.originM.z, displayZScale: version.displayZScale ?? 20 },
        }
    }
    return result
}

/** 环请求（先解析版本生成快照，再发请求）；响应必须匹配冻结快照。 */
async function fetchJavaSectionResult(
    request: SectionRequest,
    signal?: AbortSignal,
): Promise<SectionResult> {
    const snapshot = await javaSnapshot(request, signal)
    return fetchSectionResultForSnapshot(snapshot, signal)
}

/** 走廊请求独立取消、独立重试；与环请求使用同一快照。 */
export async function fetchSectionCorridor(
    snapshot: SectionSnapshot,
    signal?: AbortSignal,
): Promise<SectionCorridor> {
    const invalid = validateSectionSnapshot(snapshot)
    if (invalid) throw new Error(invalid)
    const corridor = await javaRequest<SectionCorridor>(
        `/projects/${snapshot.projectId}/analysis/section-boreholes`,
        { method: 'POST', signal, body: JSON.stringify(sectionBody(snapshot)) },
    )
    if (!corridor || !Array.isArray(corridor.holes) || !snapshotMatchesResult(snapshot, corridor)) {
        throw new Error('走廊响应与当前端点或版本不一致，已丢弃')
    }
    return corridor
}

/** 为新线创建冻结快照（只解析版本，不发分析请求）。 */
export async function freezeSectionSnapshot(request: SectionRequest, signal?: AbortSignal): Promise<SectionSnapshot> {
    const snapshot = await javaSnapshot(request, signal)
    const invalid = validateSectionSnapshot(snapshot)
    if (invalid) throw new Error(invalid)
    return snapshot
}

/**
 * 本次数据源的关键信息，供工具箱/远程桥与取证脚本展示。
 * 与首版不同：项目/版本从当前上下文读取，版本解析后会反映在面板上。
 */
export function getSectionSourceInfo() {
    const context = getWorkContext()
    const java = context.source === 'java'
    return {
        source: context.source,
        label: sectionSourceLabel(context.source),
        projectId: java ? context.projectId : null,
        versionId: java ? context.versionId : null,
        routeProjectId: context.routeProjectId,
        local: context.local,
        endpoint: java
            ? `POST ${JAVA_API_BASE}/projects/${context.projectId || '{p}'}/analysis/section`
            : (import.meta.env.DEV ? SECTION_FIXTURE_URL : '（交付构建不支持本地夹具）'),
    }
}

/**
 * 拉取剖面结果（fixture 或 java，DTO 相同）。
 * 端点为任意 A/B 时：fixture 模式会明确拒绝，避免拿 B—B′ 的环冒充新剖面。
 * 夹具 fetch 也合并上下文信号，切项目/切版本时在途请求会被取消。
 * P7a：交付静态构建不包含夹具路径，任何非 Java 数据源直接报错，不隐式回退。
 */
export async function fetchSectionResult(
    request: SectionRequest = DEFAULT_SECTION_REQUEST,
    options: SectionFetchOptions = {},
): Promise<SectionResult> {
    if (providerOverride) {
        return providerOverride(request, options)
    }
    if (getSectionDataSource() === 'java') {
        return fetchJavaSectionResult(request, options.signal)
    }
    if (!import.meta.env.DEV) {
        throw new Error('交付构建只接受 Java 数据源，本地夹具仅在开发环境可用')
    }
    if (!isDefaultSectionLine(request.a, request.b)) {
        throw new SectionLineUnsupportedError()
    }
    const response = await fetch(SECTION_FIXTURE_URL, {
        signal: combineSignals(options.signal, getContextSignal()),
    })
    if (!response.ok) {
        throw new Error(`剖面数据加载失败: HTTP ${response.status}`)
    }
    return (await response.json()) as SectionResult
}

/** 首版兼容：便于旧代码继续读环境变量（新代码不要使用） */
export const SECTION_ENV_SOURCE = readEnv('VITE_SECTION_SOURCE')
