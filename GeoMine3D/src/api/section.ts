import type { SectionResult } from '@/types'

/**
 * 剖面环数据获取 —— 全应用唯一的数据源切换点。
 *
 * 两种数据源由 Vite 环境变量 `VITE_SECTION_SOURCE` 选择：
 * - `fixture`（默认）：B—B′ 论文口径开发夹具
 *   `public/fixtures/section-bb-prime.json`（12-04 包，8 对象 / 27 环），
 *   用于没有 Java 后端的本地演示；
 * - `java`：W4-01 正式分析接口
 *   `POST /api/v1/projects/{p}/analysis/section`（BREAKDOWN §2.2 P0-3 /
 *   W4-ACCEPTANCE §3.1），返回项目 CRS 真实坐标，消费方无感切换。
 *
 * 两种模式返回同一个 `SectionResult` DTO，三维填充面（SectionFillManager）
 * 与二维剖面图（SectionProfileChart）继续共用 sectionStore 里的这一份数据。
 *
 * 鉴权：Java 接口使用 `Authorization: Bearer <JWT>`。开发环境优先读取
 * `VITE_JAVA_TOKEN`（已有令牌）；没有时用 `VITE_JAVA_USERNAME` /
 * `VITE_JAVA_PASSWORD` 调 `POST /auth/login` 现取令牌并按需重登一次。
 * 注意：Vite 环境变量会打进前端产物，本机制只用于本机联调/闸门取证；
 * 生产部署应改由服务端网关或登录态注入令牌（见 W4-05 证据文档 OPEN QUESTIONS）。
 */

export type SectionDataSource = 'fixture' | 'java'

/** 读取 Vite 环境变量并去空白（Vite 只暴露 VITE_ 前缀变量） */
function readEnv(key: string): string {
    const value = (import.meta.env as Record<string, unknown>)[key]
    return typeof value === 'string' ? value.trim() : ''
}

export const SECTION_DATA_SOURCE: SectionDataSource =
    readEnv('VITE_SECTION_SOURCE').toLowerCase() === 'java' ? 'java' : 'fixture'

/** 数据源展示名（面板与取证脚本读取） */
export const SECTION_DATA_SOURCE_LABEL =
    SECTION_DATA_SOURCE === 'java' ? 'Java W4 分析接口' : '冻结夹具'

const SECTION_FIXTURE_URL = '/fixtures/section-bb-prime.json'

/**
 * B—B′ 论文精确端点与走廊半宽。
 *
 * 数值与 W4-ACCEPTANCE §3.1、冻结 Golden 及夹具逐位一致：
 * A(37421672.485, 4300144.085) → B(37434472.485, 4300144.085)，
 * 长度 12800.00 m，走廊 ±300 m。闸门 G6 要求浏览器送达 Java 的就是这组端点。
 */
const BB_PRIME_ENDPOINTS = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    corridorHalfWidthM: 300,
} as const

/** Java 接口根路径：开发环境走 Vite 代理 `/java-api` → `http://127.0.0.1:18080/api` */
const JAVA_API_BASE = (readEnv('VITE_JAVA_API_BASE') || '/java-api/v1').replace(/\/+$/, '')
const JAVA_PROJECT_ID = readEnv('VITE_JAVA_PROJECT_ID')
const JAVA_VERSION_ID = readEnv('VITE_JAVA_VERSION_ID')
const JAVA_USERNAME = readEnv('VITE_JAVA_USERNAME') || 'admin'
const JAVA_PASSWORD = readEnv('VITE_JAVA_PASSWORD')
const JAVA_STATIC_TOKEN = readEnv('VITE_JAVA_TOKEN')

/** Java 版本读取结果中本文件用到的字段（BREAKDOWN §2.2 P0-1） */
interface JavaVersionInfo {
    id: string
    state: string
    originM?: { x: number; y: number; z: number } | null
    displayZScale?: number | null
}

let accessToken: string | null = JAVA_STATIC_TOKEN || null
let loginPromise: Promise<string> | null = null

/** 登录取 JWT；并发调用共享同一次请求 */
async function javaLogin(): Promise<string> {
    if (accessToken) return accessToken
    if (loginPromise) return loginPromise
    if (!JAVA_PASSWORD) {
        throw new Error(
            'Java 数据源缺少凭据：请设置 VITE_JAVA_TOKEN，或 VITE_JAVA_USERNAME / VITE_JAVA_PASSWORD',
        )
    }
    loginPromise = (async () => {
        const response = await fetch(`${JAVA_API_BASE}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ username: JAVA_USERNAME, password: JAVA_PASSWORD }),
        })
        const body = await response.json().catch(() => null)
        if (!response.ok) {
            throw new Error(
                `Java 登录失败: HTTP ${response.status} ${body?.message ?? response.statusText}`,
            )
        }
        const token = body?.data?.accessToken
        if (typeof token !== 'string' || !token) {
            throw new Error('Java 登录响应缺少 accessToken')
        }
        accessToken = token
        return token
    })()
    try {
        return await loginPromise
    } finally {
        loginPromise = null
    }
}

/** 带 JWT 的 Java 请求，统一解包 `{data}` 信封并保留 traceId */
async function javaRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const send = (bearer: string) =>
        fetch(`${JAVA_API_BASE}${path}`, {
            ...init,
            headers: {
                Accept: 'application/json',
                ...(init.body ? { 'Content-Type': 'application/json' } : {}),
                Authorization: `Bearer ${bearer}`,
                ...init.headers,
            },
        })

    let response = await send(await javaLogin())
    // 用户名/密码模式可以自动重登一次；静态令牌过期需人工更换
    if (response.status === 401 && !JAVA_STATIC_TOKEN) {
        accessToken = null
        response = await send(await javaLogin())
    }
    const body = await response.json().catch(() => null)
    if (!response.ok) {
        const message = body?.message || body?.code || response.statusText
        const trace = body?.traceId ? `（traceId ${body.traceId}）` : ''
        throw new Error(`Java 分析接口 ${path} 失败: HTTP ${response.status} ${message}${trace}`)
    }
    if (!body || !('data' in body)) {
        throw new Error(`Java 分析接口 ${path} 响应不是 {data} 信封`)
    }
    return body.data as T
}

/**
 * 解析本次分析固定的版本：优先 `VITE_JAVA_VERSION_ID`，否则取项目当前版本。
 * 分析接口要求显式 modelVersionId，草稿版本会被后端以 409 拒绝，
 * 这里先读版本状态，给出比 HTTP 错误更直接的中文提示。
 */
async function resolveJavaVersion(): Promise<JavaVersionInfo> {
    if (!JAVA_PROJECT_ID) {
        throw new Error('Java 数据源缺少 VITE_JAVA_PROJECT_ID')
    }
    let versionId = JAVA_VERSION_ID
    if (!versionId) {
        const project = await javaRequest<{ activeVersionId?: string | null }>(
            `/projects/${JAVA_PROJECT_ID}`,
        )
        versionId = project?.activeVersionId ? String(project.activeVersionId) : ''
        if (!versionId) {
            throw new Error(`Java 项目 ${JAVA_PROJECT_ID} 没有已发布版本（activeVersionId 为空）`)
        }
    }
    const version = await javaRequest<JavaVersionInfo>(
        `/projects/${JAVA_PROJECT_ID}/versions/${versionId}`,
    )
    if (version.state !== 'READY') {
        throw new Error(`Java 版本 ${version.id} 状态为 ${version.state}，分析接口只接受 READY 版本`)
    }
    return version
}

/** java 模式：调用正式剖面接口，并把版本原点补进 provenance 供 local 演示定位 */
async function fetchJavaSectionResult(): Promise<SectionResult> {
    const version = await resolveJavaVersion()
    const result = await javaRequest<SectionResult>(
        `/projects/${JAVA_PROJECT_ID}/analysis/section`,
        {
            method: 'POST',
            body: JSON.stringify({
                modelVersionId: String(version.id),
                a: BB_PRIME_ENDPOINTS.a,
                b: BB_PRIME_ENDPOINTS.b,
                corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
            }),
        },
    )
    if (!result || !Array.isArray(result.objects)) {
        throw new Error('Java 剖面响应缺少 objects')
    }
    // Java 契约没有夹具的 provenance 字段。这里用版本 originM/displayZScale
    // 补一份“原点回退信息”，只服务于没有项目上下文的 /workspace/local；
    // 真实项目仍由 SceneCanvas 优先使用项目 coordinateOrigin（§3.2.7）。
    if (version.originM) {
        result.provenance = {
            note: `Java W4-01 正式剖面接口：project ${JAVA_PROJECT_ID} / version ${version.id}`,
            frozenService: result.algorithmVersion,
            originRestore: {
                x: version.originM.x,
                y: version.originM.y,
                z: version.originM.z,
                displayZScale: version.displayZScale ?? 20,
            },
        }
    }
    return result
}

/** 本次数据源的关键信息，供工具箱/远程桥与取证脚本展示 */
export function getSectionSourceInfo() {
    return {
        source: SECTION_DATA_SOURCE,
        label: SECTION_DATA_SOURCE_LABEL,
        projectId: SECTION_DATA_SOURCE === 'java' ? JAVA_PROJECT_ID : null,
        versionId: SECTION_DATA_SOURCE === 'java' ? JAVA_VERSION_ID || null : null,
        endpoint:
            SECTION_DATA_SOURCE === 'java'
                ? `POST ${JAVA_API_BASE}/projects/${JAVA_PROJECT_ID || '{p}'}/analysis/section`
                : SECTION_FIXTURE_URL,
    }
}

/** 拉取剖面结果（fixture 或 java，DTO 相同） */
export async function fetchSectionResult(): Promise<SectionResult> {
    if (SECTION_DATA_SOURCE === 'java') {
        return fetchJavaSectionResult()
    }
    const response = await fetch(SECTION_FIXTURE_URL)
    if (!response.ok) {
        throw new Error(`剖面数据加载失败: HTTP ${response.status}`)
    }
    return (await response.json()) as SectionResult
}
