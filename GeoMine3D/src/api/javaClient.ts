/**
 * Java 后端通用客户端（BREAKDOWN §2.1 共通约定）。
 *
 * 二期 U02 起，项目与版本不再只来自 Vite 环境变量，而是由
 * `api/workContext.ts` 的“路由上下文”驱动：
 * - 请求路径里的 `{projectId}` 来自 `getWorkContext().projectId`；
 * - 版本优先使用上下文里的 `versionId`，缺省时解析项目 `activeVersionId`；
 * - 所有下载/请求都合并上下文取消信号，切项目/切版本时旧请求立即 abort。
 *
 * 首版兼容：
 * - `JAVA_PROJECT_ID` / `JAVA_VERSION_ID` 仍导出为环境变量默认值，
 *   旧组件/脚本可以继续 import；
 */
import {
    ENV_JAVA_PROJECT_ID,
    ENV_JAVA_VERSION_ID,
    JAVA_API_BASE,
    readEnv,
} from './env'
import { ApiError, describeApiError, isAbortError, toApiError } from './errors'
import { combineSignals, getContextSignal, getWorkContext } from './workContext'
import { recordJavaRequest } from '@/capture/requestLog'

// 兼容首版导出：常量只是环境变量默认值，运行期请使用 workContext
export { JAVA_API_BASE, readEnv }
export const JAVA_PROJECT_ID = ENV_JAVA_PROJECT_ID
export const JAVA_VERSION_ID = ENV_JAVA_VERSION_ID


import { computed, shallowRef } from 'vue'
import { ElMessage } from 'element-plus'

interface Account { username: string; role: 'ADMIN' | 'EDITOR' | 'VIEWER'; mustChangePassword: boolean }
export const changing = shallowRef(false)
export const account = shallowRef<Account | null>(null)
export const canEdit = computed(() => ['ADMIN', 'EDITOR'].includes(account.value?.role ?? ''))
export const isAdmin = computed(() => account.value?.role === 'ADMIN')
let accessToken = ''
let expiry: number | undefined

function clearLogin() {
    window.clearTimeout(expiry)
    changing.value = false
    account.value = null
    accessToken = ''
}

// 身份请求不进入业务请求记录，避免捕获密码。
async function auth(path: string, payload?: object) {
    const response = await fetch(JAVA_API_BASE + '/auth/' + path, {
        method: payload ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
        cache: 'no-store',
    })
    if (!response.ok) {
        if (response.status === 401 && path !== 'login') clearLogin()
        throw new Error(path === 'password' ? '改密失败，请检查原密码和新密码' : '登录失败，请检查账号密码或稍后重试')
    }
    return (await response.json()).data
}

export async function signIn(username: string, password: string) {
    clearLogin()
    try {
        const session = await auth('login', { username, password })
        accessToken = session.accessToken
        account.value = await auth('me')
        expiry = window.setTimeout(() => location.reload(), session.expiresInSeconds * 1000)
    } catch (error) {
        clearLogin()
        throw error
    }
}

export async function signOut() {
    const pending = auth('logout', {})
    clearLogin()
    try { await pending } catch { ElMessage.warning('服务器未确认撤销') }
    finally { location.reload() }
}

export async function changePassword(currentPassword: string, newPassword: string) {
    await auth('password', { currentPassword, newPassword })
    clearLogin()
    location.reload()
}

/**
 * 带 JWT 的 Java 原始 fetch：只负责鉴权、401 退出与上下文取消，不解析响应体。
 *
 * 抽出来的原因：剖面/书签读 JSON，而资产 GLB 是二进制（`variant=render`），
 * 两条路径共用同一份登录态与重登逻辑。`init.signal` 与上下文信号合并后透传，
 * 资产加载离开页面或切换版本时可以用它取消下载。
 */
export async function javaFetch(path: string, init: RequestInit = {}): Promise<Response> {
    // 上下文信号保证“切项目/切版本”能取消所有在途请求
    const signal = combineSignals(init.signal, getContextSignal())
    // FormData 必须让浏览器自己写 multipart boundary；手写 Content-Type 会丢 boundary
    const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData
    const send = (bearer: string) => {
        recordJavaRequest({
            method: init.method || 'GET', path, body: init.body ?? null, clientBase: JAVA_API_BASE,
        })
        return fetch(`${JAVA_API_BASE}${path}`, {
            ...init,
            signal,
            headers: {
                Accept: 'application/json',
                ...(init.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
                Authorization: `Bearer ${bearer}`,
                ...init.headers,
            },
        })
    }

    try {
        const token = accessToken
        if (!token) throw new Error('请先登录')
        const response = await send(token)
        if (response.status === 401 && token === accessToken) {
            clearLogin()
            location.reload()
        }
        if (response.status === 403) ElMessage.error('权限不足，请联系管理员')
        return response
    } catch (error) {
        // 取消请求保持 AbortError 语义，避免界面把“切上下文”显示成失败
        if (isAbortError(error)) throw error
        throw toApiError(error, path)
    }
}

/** 统一格式的 Java 错误信息（JSON 与二进制接口共用） */
async function javaResponseError(path: string, response: Response): Promise<ApiError> {
    const body = await response.json().catch(() => null)
    return new ApiError({
        status: response.status,
        code: body?.code ?? null,
        traceId: body?.traceId ?? null,
        detail: body?.message ?? body?.code ?? response.statusText,
        details: body?.details ?? null,
        path,
    })
}

/**
 * 带 JWT 的 Java 请求，统一解包 `{data}` 信封并保留 traceId。
 *
 * `init.signal` 会与上下文信号合并，剖面联动用它来取消已经过期的请求。
 * 401 返回登录界面。
 */
export async function javaRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await javaFetch(path, init)
    const body = await response.json().catch(() => null)
    if (!response.ok) {
        throw new ApiError({
            status: response.status,
            code: body?.code ?? null,
            traceId: body?.traceId ?? null,
            detail: body?.message ?? body?.code ?? response.statusText,
            details: body?.details ?? null,
            path,
        })
    }
    // DELETE 等 204 无响应体：契约允许，按 void 返回
    if (response.status === 204) return undefined as T
    if (!body || !('data' in body)) {
        throw new ApiError({
            status: response.status,
            detail: '响应不是 {data} 信封',
            path,
        })
    }
    return body.data as T
}

/**
 * 分页列表请求：Java 列表接口返回 `{data, meta}`，与 `{data}` 信封分开放。
 * 建模任务列表与项目列表共用，避免各自复制一份响应解析。
 */
export interface JavaPageMeta {
    page: number
    pageSize: number
    total: number
}

export async function javaRequestPage<T>(
    path: string,
    init: RequestInit = {},
): Promise<{ items: T[]; meta: JavaPageMeta }> {
    const response = await javaFetch(path, init)
    const body = await response.json().catch(() => null)
    if (!response.ok) {
        throw new ApiError({
            status: response.status,
            code: body?.code ?? null,
            traceId: body?.traceId ?? null,
            detail: body?.message ?? body?.code ?? response.statusText,
            details: body?.details ?? null,
            path,
        })
    }
    if (!body || !('data' in body) || !Array.isArray(body.data)) {
        throw new ApiError({ status: response.status, detail: '响应不是 {data, meta} 分页信封', path })
    }
    return {
        items: body.data as T[],
        meta: {
            page: Number(body.meta?.page ?? 1),
            pageSize: Number(body.meta?.pageSize ?? body.data.length),
            total: Number(body.meta?.total ?? body.data.length),
        },
    }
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

/** Java 版本读取结果中本前端用到的字段（BREAKDOWN §2.2 P0-1 / VersionView） */
export interface JavaVersionInfo {
    id: string
    projectId?: string
    versionNo?: number
    label?: string | null
    state: string
    crsKey?: string
    originM?: { x: number; y: number; z: number } | null
    displayZScale?: number | null
    catalogSha256?: string | null
    packageManifestSha256?: string | null
    boreholeSnapshotSha256?: string | null
    sealedAt?: string | null
}

/** Java 项目视图（ProjectView） */
export interface JavaProjectInfo {
    id: string
    name: string
    description: string | null
    crsKey: string
    activeVersionId: string | null
    revision: number
    updatedAt: string | null
    archivedAt: string | null
}

/** Java 发布/回滚履历视图（PublicationView） */
export interface JavaPublicationView {
    id: string
    projectId: string
    fromVersionId: string | null
    toVersionId: string
    action: 'PUBLISH' | 'ROLLBACK' | string
    actorId: string
    publishedAt: string
    projectRevision: number | null
}

/**
 * 读取 Java 项目列表（项目中心区分 Java/Python 来源，总览页“项目切换”也用）。
 * 支持分页与 AbortSignal；仅 PROJECT_READ 权限，失败交给调用方展示，
 * 不影响 Python 项目区。
 */
export async function listJavaProjects(
    page = 1,
    pageSize = 50,
    signal?: AbortSignal,
): Promise<JavaProjectInfo[]> {
    const result = await javaRequestPage<JavaProjectInfo>(
        `/projects?page=${page}&pageSize=${pageSize}`,
        { signal },
    )
    return result.items
}

/**
 * 读取当前上下文要求的 Java 项目 ID。
 * 上下文不是 Java 或未配置项目时给出明确中文错误，避免请求打到 `/projects//...`。
 */
export function requireJavaProjectId(): string {
    const context = getWorkContext()
    if (context.source !== 'java') {
        throw new ApiError({
            kind: 'validation',
            detail: `当前数据源为 ${context.source}，Java 接口不可用；请用 ?source=java 或 VITE_SECTION_SOURCE=java 进入`,
        })
    }
    if (!context.projectId) {
        throw new ApiError({
            kind: 'validation',
            detail: 'Java 上下文缺少项目 ID：请在路由或 VITE_JAVA_PROJECT_ID 中指定项目',
        })
    }
    return context.projectId
}

// 版本/项目元数据缓存：键包含项目 ID，避免切项目后读到上一个项目的版本
const versionCache = new Map<string, JavaVersionInfo>()
const projectCache = new Map<string, JavaProjectInfo>()

function versionCacheKey(projectId: string, versionId: string) {
    return `${projectId}:${versionId}`
}

function isReady(version: JavaVersionInfo) {
    return version.state === 'READY'
}

/** 读取项目元数据（版本选择器、活动版本解析共用） */
export async function getJavaProject(
    projectId: string = requireJavaProjectId(),
    signal?: AbortSignal,
): Promise<JavaProjectInfo> {
    const cached = projectCache.get(String(projectId))
    if (cached) return cached
    const project = await javaRequest<JavaProjectInfo>(`/projects/${projectId}`, { signal })
    projectCache.set(String(project.id ?? projectId), project)
    return project
}

/**
 * 读取项目的版本列表（版本选择器用）。
 * 列表里的每个版本顺带写入版本缓存，后续 `getJavaVersion` 不再重复请求。
 * 同时清理该项目已不在列表中的缓存版本，避免已删除版本继续命中旧缓存。
 */
export async function listJavaVersions(
    projectId: string = requireJavaProjectId(),
    signal?: AbortSignal,
): Promise<JavaVersionInfo[]> {
    const versions = await javaRequest<JavaVersionInfo[]>(`/projects/${projectId}/versions`, { signal })
    if (!Array.isArray(versions)) {
        throw new ApiError({ detail: 'Java 版本列表响应不是数组', path: `/projects/${projectId}/versions` })
    }
    const seen = new Set<string>()
    for (const version of versions) {
        const key = versionCacheKey(projectId, String(version.id))
        versionCache.set(key, version)
        seen.add(key)
    }
    const prefix = `${projectId}:`
    for (const key of [...versionCache.keys()]) {
        if (key.startsWith(prefix) && !seen.has(key)) versionCache.delete(key)
    }
    return versions
}

/** 清空项目/版本缓存：导入、发布、删除后调用，避免读到过期 revision 或已删版本 */
export function invalidateJavaProjectCache(projectId?: string) {
    if (!projectId) {
        projectCache.clear()
        versionCache.clear()
        return
    }
    projectCache.delete(String(projectId))
    const prefix = `${projectId}:`
    for (const key of [...versionCache.keys()]) {
        if (key.startsWith(prefix)) versionCache.delete(key)
    }
}

/** 绕过项目缓存读取最新项目元数据（发布前需要最新的 revision） */
export async function getJavaProjectFresh(
    projectId: string = requireJavaProjectId(),
    signal?: AbortSignal,
): Promise<JavaProjectInfo> {
    const project = await javaRequest<JavaProjectInfo>(`/projects/${projectId}`, { signal })
    projectCache.set(String(project.id ?? projectId), project)
    return project
}

/** 设为活动版本（发布）：body 必须带项目当前 revision，冲突返回 409 REVISION_CONFLICT */
export async function publishJavaVersion(
    projectId: string,
    versionId: string,
    expectedRevision: number,
    signal?: AbortSignal,
): Promise<JavaPublicationView> {
    return javaRequest<JavaPublicationView>(
        `/projects/${projectId}/versions/${versionId}/publish`,
        {
            method: 'POST',
            body: JSON.stringify({ expectedRevision }),
            signal,
        },
    )
}

/** 删除非活动历史版本：成功返回 204（无响应体） */
export async function deleteJavaVersion(
    projectId: string,
    versionId: string,
    signal?: AbortSignal,
): Promise<void> {
    await javaRequest<void>(`/projects/${projectId}/versions/${versionId}`, {
        method: 'DELETE',
        signal,
    })
}

/**
 * 按版本 ID 读取 READY 版本（书签恢复历史版本时使用）。
 * 结果在会话内缓存；旧书签恢复后固定到它保存时的版本，不随项目新发布漂移。
 */
export async function getJavaVersion(
    versionId: string,
    signal?: AbortSignal,
    projectId: string = requireJavaProjectId(),
): Promise<JavaVersionInfo> {
    const key = versionCacheKey(projectId, String(versionId))
    const cached = versionCache.get(key)
    if (cached) {
        if (!isReady(cached)) {
            throw new ApiError({
                kind: 'conflict',
                detail: `版本 ${cached.id} 状态为 ${cached.state}，分析接口只接受 READY 版本`,
                path: `/projects/${projectId}/versions/${versionId}`,
            })
        }
        return cached
    }
    const version = await javaRequest<JavaVersionInfo>(
        `/projects/${projectId}/versions/${versionId}`,
        { signal },
    )
    if (!isReady(version)) {
        throw new ApiError({
            kind: 'conflict',
            detail: `版本 ${version.id} 状态为 ${version.state}，分析接口只接受 READY 版本`,
            path: `/projects/${projectId}/versions/${versionId}`,
        })
    }
    versionCache.set(key, version)
    return version
}

/**
 * 解析本次操作固定的版本：上下文已有 `versionId` 时用它，否则取项目当前版本。
 *
 * 分析接口要求显式 modelVersionId，草稿版本会被后端以 409 拒绝，
 * 这里先读版本状态，给出比 HTTP 错误更直接的中文提示。
 */
export async function resolveJavaVersion(signal?: AbortSignal): Promise<JavaVersionInfo> {
    const context = getWorkContext()
    const projectId = requireJavaProjectId()
    let versionId = context.versionId
    if (!versionId) {
        const project = await getJavaProject(projectId, signal)
        versionId = project?.activeVersionId ? String(project.activeVersionId) : ''
        if (!versionId) {
            throw new ApiError({
                kind: 'not-found',
                detail: `Java 项目 ${projectId} 没有已发布版本（activeVersionId 为空）`,
                path: `/projects/${projectId}`,
            })
        }
    }
    return getJavaVersion(versionId, signal, projectId)
}

/** 仅测试/联调：清空版本/项目缓存（远程控制桥使用） */
export function resetJavaVersionCache() {
    versionCache.clear()
    projectCache.clear()
}

/** 供 UI 直接展示的错误说明（避免各面板重复写 401/403/404 文案） */
export function explainJavaError(error: unknown, path?: string) {
    return describeApiError(error, path)
}
