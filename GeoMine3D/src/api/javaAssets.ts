/**
 * Java 版本资产接口（W5/W6 资产面板与三维模型加载的数据源）。
 *
 * 契约（Java 后端 `AssetController`，不修改其代码）：
 * - `GET /api/v1/projects/{p}/versions/{v}/assets` → `{data: AssetView[]}`
 * - `GET /api/v1/projects/{p}/versions/{v}/assets/{id}/file?variant=render|shell|vtu`
 *
 * U02 起项目与版本由 `api/workContext` 驱动：资产面板、三维下载不再读
 * `VITE_JAVA_PROJECT_ID` 常量，而是读当前上下文，切版本时自动指向新版本。
 */
import {
    JAVA_API_BASE,
    getJavaVersion,
    javaFetchBinary,
    javaRequest,
    requireJavaProjectId,
    resolveJavaVersion,
    type JavaVersionInfo,
} from './javaClient'
import { getWorkContext, getContextSignal } from './workContext'

/** Java `AssetView`（字段名与后端 record 序列化一致，camelCase） */
export interface JavaAssetView {
    id: string
    modelVersionId: string
    code: string
    layerIndex: number
    name: string
    kind: string
    colorHex: string | null
    renderSha256: string
    shellSha256: string
    vtuSha256: string | null
    sharedGeometry: boolean
}

/** 资产文件轨道；12-04 包 render 与 shell 逐字节相同，但语义上仍分开 */
export type JavaAssetVariant = 'render' | 'shell' | 'vtu'

export interface JavaAssetList {
    /** 本次读取的 READY 版本（含 originM / displayZScale） */
    version: JavaVersionInfo
    assets: JavaAssetView[]
}

/**
 * 读取当前上下文的资产清单。
 * 版本解析顺序：上下文固定版本 → 项目 activeVersionId；
 * 结果在会话内缓存，避免面板反复请求。
 */
export async function listJavaAssets(signal?: AbortSignal): Promise<JavaAssetList> {
    const projectId = requireJavaProjectId()
    const version = await resolveJavaVersion(signal)
    const assets = await javaRequest<JavaAssetView[]>(
        `/projects/${projectId}/versions/${version.id}/assets`,
        { signal },
    )
    if (!Array.isArray(assets)) {
        throw new Error('Java 资产接口响应不是数组')
    }
    return { version, assets }
}

/**
 * 资产文件在浏览器侧的地址（用于展示/取证；实际下载走 javaFetchBinary 带令牌）。
 * 项目 ID 在调用时从上下文读取，保证切项目后拼出的 URL 也是新项目。
 */
export function javaAssetFileUrl(assetId: string, versionId: string, variant: JavaAssetVariant = 'render') {
    const projectId = getWorkContext().projectId
    return `${JAVA_API_BASE}/projects/${projectId}/versions/${versionId}/assets/${assetId}/file?variant=${variant}`
}

/**
 * 下载资产文件并返回 ArrayBuffer。
 * 三维加载用 `fetch + GLTFLoader.parse`，避开 GLTFLoader 无法携带 Bearer 的限制。
 * 上下文切换时 `javaFetch` 会 abort 旧下载，防止旧版本 GLB 回填新场景。
 */
export async function fetchJavaAssetFile(
    assetId: string,
    versionId: string,
    variant: JavaAssetVariant = 'render',
    signal?: AbortSignal,
): Promise<ArrayBuffer> {
    const projectId = requireJavaProjectId()
    return javaFetchBinary(
        `/projects/${projectId}/versions/${versionId}/assets/${assetId}/file?variant=${variant}`,
        { signal },
    )
}

/**
 * 读取指定版本的资产清单（总览/论文截图按固定版本取数时使用）。
 * 与 `listJavaAssets` 的区别：不解析活动版本，版本必须显式给出。
 */
export async function listJavaAssetsForVersion(
    versionId: string,
    signal?: AbortSignal,
): Promise<JavaAssetList> {
    const projectId = requireJavaProjectId()
    const version = await getJavaVersion(versionId, signal, projectId)
    const assets = await javaRequest<JavaAssetView[]>(
        `/projects/${projectId}/versions/${version.id}/assets`,
        { signal },
    )
    if (!Array.isArray(assets)) {
        throw new Error('Java 资产接口响应不是数组')
    }
    return { version, assets }
}

/** 当前上下文是否具备 Java 资产能力（fixture/python 不显示 Java 资产面板） */
export function hasJavaAssets() {
    return getWorkContext().source === 'java' && Boolean(getWorkContext().projectId)
}

/** 当前上下文取消信号（供组件在自定义 fetch 中复用，如 GLB 预取） */
export function javaAssetContextSignal() {
    return getContextSignal()
}

export interface Auxiliary {
    id: string
    modelVersionId: string
    code: string
    kind: 'roadway' | 'workingFace'
    shiftApplied: boolean
    shiftM: number
}

export function listAuxiliary(versionId: string, signal?: AbortSignal, projectId?: string) {
    const project = projectId || requireJavaProjectId()
    return javaRequest<Auxiliary[]>(`/projects/${project}/versions/${versionId}/auxiliary-models`, { signal })
}

export function fetchAuxiliary(versionId: string, id: string, signal: AbortSignal) {
    return javaFetchBinary(`/projects/${requireJavaProjectId()}/versions/${versionId}/auxiliary-models/${id}/file`, { signal })
}
