/**
 * Java W4/W6 后端通用客户端（BREAKDOWN §2.1 共通约定）。
 *
 * 为什么单独抽出来：剖面分析（F1/F3）和书签 CRUD（W6-01）都走同一套
 * `/api/v1` 信封、JWT 鉴权与 401 重登逻辑。放在这里可以让 api/section.ts
 * 与 api/bookmarks.ts 共用一份令牌，不必各自维护登录态。
 *
 * 配置来自 Vite 环境变量（只暴露 VITE_ 前缀）：
 * - `VITE_JAVA_API_BASE`：默认 `/java-api/v1`，由 vite.config.ts 代理到 18080；
 * - `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`：目标项目与固定版本；
 * - `VITE_JAVA_TOKEN`，或 `VITE_JAVA_USERNAME` / `VITE_JAVA_PASSWORD`。
 *
 * 安全说明：Vite 环境变量会打进前端产物，本机制只用于本机联调/论文取证；
 * 生产部署应改由服务端网关或登录态注入令牌（见 W4-05 证据文档 OPEN QUESTIONS）。
 */

/** 读取 Vite 环境变量并去空白 */
export function readEnv(key: string): string {
    const value = (import.meta.env as Record<string, unknown>)[key]
    return typeof value === 'string' ? value.trim() : ''
}

/** Java 接口根路径：开发环境走 Vite 代理 `/java-api` → `http://127.0.0.1:18080/api` */
export const JAVA_API_BASE = (readEnv('VITE_JAVA_API_BASE') || '/java-api/v1').replace(/\/+$/, '')

/** 业务项目 ID（Java 侧）；空字符串表示未配置 */
export const JAVA_PROJECT_ID = readEnv('VITE_JAVA_PROJECT_ID')

/** 固定版本 ID（可选）；留空时由调用方解析项目 activeVersionId */
export const JAVA_VERSION_ID = readEnv('VITE_JAVA_VERSION_ID')

const JAVA_USERNAME = readEnv('VITE_JAVA_USERNAME') || 'admin'
const JAVA_PASSWORD = readEnv('VITE_JAVA_PASSWORD')
const JAVA_STATIC_TOKEN = readEnv('VITE_JAVA_TOKEN')

let accessToken: string | null = JAVA_STATIC_TOKEN || null
let loginPromise: Promise<string> | null = null

/** 登录取 JWT；并发调用共享同一次请求 */
export async function javaLogin(): Promise<string> {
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

/**
 * 带 JWT 的 Java 原始 fetch：只负责鉴权与 401 重登，不解析响应体。
 *
 * 抽出来的原因：剖面/书签读 JSON，而资产 GLB 是二进制（`variant=render`），
 * 两条路径共用同一份登录态与重登逻辑。`init.signal` 透传给 fetch，
 * 资产加载离开页面时可以用它取消下载。
 */
export async function javaFetch(path: string, init: RequestInit = {}): Promise<Response> {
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
    if (response.status === 401 && !JAVA_STATIC_TOKEN) {
        accessToken = null
        response = await send(await javaLogin())
    }
    return response
}

/** 统一格式的 Java 错误信息（JSON 与二进制接口共用） */
async function javaResponseError(path: string, response: Response): Promise<Error> {
    const body = await response.json().catch(() => null)
    const message = body?.message || body?.code || response.statusText
    const trace = body?.traceId ? `（traceId ${body.traceId}）` : ''
    return new Error(`Java 接口 ${path} 失败: HTTP ${response.status} ${message}${trace}`)
}

/**
 * 带 JWT 的 Java 请求，统一解包 `{data}` 信封并保留 traceId。
 *
 * `init.signal` 会透传给 fetch，剖面联动用它来取消已经过期的请求。
 * 401 只在“用户名/密码模式”自动重登一次；静态令牌过期需人工更换。
 */
export async function javaRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await javaFetch(path, init)
    const body = await response.json().catch(() => null)
    if (!response.ok) {
        const message = body?.message || body?.code || response.statusText
        const trace = body?.traceId ? `（traceId ${body.traceId}）` : ''
        throw new Error(`Java 接口 ${path} 失败: HTTP ${response.status} ${message}${trace}`)
    }
    // DELETE 等 204 无响应体：契约允许，按 void 返回
    if (response.status === 204) return undefined as T
    if (!body || !('data' in body)) {
        throw new Error(`Java 接口 ${path} 响应不是 {data} 信封`)
    }
    return body.data as T
}

/**
 * 带 JWT 的 Java 二进制下载（资产 GLB 等）。
 *
 * 为什么不用 GLTFLoader.load(url)：资产接口要求 Bearer 令牌，而 GLTFLoader
 * 内部用 FileLoader 直接请求 URL，拿不到登录态。这里先 fetch 成 ArrayBuffer，
 * 再交给 GLTFLoader.parse 解析（见 StratumModelLoader.loadFromArrayBuffer）。
 */
export async function javaFetchBinary(path: string, init: RequestInit = {}): Promise<ArrayBuffer> {
    const response = await javaFetch(path, {
        ...init,
        headers: { Accept: 'model/gltf-binary, application/octet-stream, */*', ...init.headers },
    })
    if (!response.ok) throw await javaResponseError(path, response)
    return response.arrayBuffer()
}

/** Java 版本读取结果中本前端用到的字段（BREAKDOWN §2.2 P0-1） */
export interface JavaVersionInfo {
    id: string
    state: string
    originM?: { x: number; y: number; z: number } | null
    displayZScale?: number | null
}

let cachedVersion: JavaVersionInfo | null = null
const versionCache = new Map<string, JavaVersionInfo>()

/**
 * 按版本 ID 读取 READY 版本（书签恢复历史版本时使用）。
 * 结果在会话内缓存；旧书签恢复后固定到它保存时的版本，不随项目新发布漂移。
 */
export async function getJavaVersion(versionId: string, signal?: AbortSignal): Promise<JavaVersionInfo> {
    if (cachedVersion?.id === String(versionId)) return cachedVersion
    const cached = versionCache.get(String(versionId))
    if (cached) return cached
    if (!JAVA_PROJECT_ID) {
        throw new Error('Java 数据源缺少 VITE_JAVA_PROJECT_ID')
    }
    const version = await javaRequest<JavaVersionInfo>(
        `/projects/${JAVA_PROJECT_ID}/versions/${versionId}`,
        { signal },
    )
    if (version.state !== 'READY') {
        throw new Error(`Java 版本 ${version.id} 状态为 ${version.state}，分析接口只接受 READY 版本`)
    }
    versionCache.set(String(version.id), version)
    return version
}

/**
 * 解析本次操作固定的版本：优先 `VITE_JAVA_VERSION_ID`，否则取项目当前版本。
 * 分析接口要求显式 modelVersionId，草稿版本会被后端以 409 拒绝，
 * 这里先读版本状态，给出比 HTTP 错误更直接的中文提示。
 *
 * 结果在会话内缓存：拖动剖面线会连续发分析请求，不必每次都多打两次元数据接口。
 */
export async function resolveJavaVersion(signal?: AbortSignal): Promise<JavaVersionInfo> {
    if (cachedVersion) return cachedVersion
    if (!JAVA_PROJECT_ID) {
        throw new Error('Java 数据源缺少 VITE_JAVA_PROJECT_ID')
    }
    let versionId = JAVA_VERSION_ID
    if (!versionId) {
        const project = await javaRequest<{ activeVersionId?: string | null }>(
            `/projects/${JAVA_PROJECT_ID}`,
            { signal },
        )
        versionId = project?.activeVersionId ? String(project.activeVersionId) : ''
        if (!versionId) {
            throw new Error(`Java 项目 ${JAVA_PROJECT_ID} 没有已发布版本（activeVersionId 为空）`)
        }
    }
    const version = await getJavaVersion(versionId, signal)
    cachedVersion = version
    return version
}

/** 仅测试/联调：清空版本缓存（远程控制桥使用） */
export function resetJavaVersionCache() {
    cachedVersion = null
    versionCache.clear()
}
