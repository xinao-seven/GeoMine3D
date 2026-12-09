/**
 * Java 版本资产接口（W5/W6 资产面板与三维模型加载的数据源）。
 *
 * 契约（Java 后端 `AssetController`，不修改其代码）：
 * - `GET /api/v1/projects/{p}/versions/{v}/assets` → `{data: AssetView[]}`
 * - `GET /api/v1/projects/{p}/versions/{v}/assets/{id}/file?variant=render|shell|vtu`
 *
 * 资产元数据只有 code / layerIndex / name / kind / colorHex 与文件哈希；
 * 坐标系约定来自导入包 catalog（局部米制、Z-up、真实竖向比例），
 * 显示倍率取版本 `displayZScale`（12-04 包为 20）。本模块把这些契约
 * 归一化成资源面板可直接消费的记录，三维加载只额外依赖 `render` 轨。
 */
import {
    JAVA_API_BASE,
    JAVA_PROJECT_ID,
    javaFetchBinary,
    javaRequest,
    resolveJavaVersion,
    type JavaVersionInfo,
} from './javaClient'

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
 * 读取当前目标版本的资产清单。
 * 版本解析复用 Java 数据源开关的既有逻辑：`VITE_JAVA_VERSION_ID` 优先，
 * 否则取项目 `activeVersionId`；结果在会话内缓存，避免面板反复请求。
 */
export async function listJavaAssets(signal?: AbortSignal): Promise<JavaAssetList> {
    if (!JAVA_PROJECT_ID) {
        throw new Error('Java 数据源缺少 VITE_JAVA_PROJECT_ID，无法读取资产清单')
    }
    const version = await resolveJavaVersion(signal)
    const assets = await javaRequest<JavaAssetView[]>(
        `/projects/${JAVA_PROJECT_ID}/versions/${version.id}/assets`,
        { signal },
    )
    if (!Array.isArray(assets)) {
        throw new Error('Java 资产接口响应不是数组')
    }
    return { version, assets }
}

/** 资产文件在浏览器侧的地址（用于展示/取证；实际下载走 javaFetchBinary 带令牌） */
export function javaAssetFileUrl(assetId: string, versionId: string, variant: JavaAssetVariant = 'render') {
    return `${JAVA_API_BASE}/projects/${JAVA_PROJECT_ID}/versions/${versionId}/assets/${assetId}/file?variant=${variant}`
}

/**
 * 下载资产文件并返回 ArrayBuffer。
 * 三维加载用 `fetch + GLTFLoader.parse`，避开 GLTFLoader 无法携带 Bearer 的限制。
 */
export async function fetchJavaAssetFile(
    assetId: string,
    versionId: string,
    variant: JavaAssetVariant = 'render',
    signal?: AbortSignal,
): Promise<ArrayBuffer> {
    if (!JAVA_PROJECT_ID) {
        throw new Error('Java 数据源缺少 VITE_JAVA_PROJECT_ID，无法下载资产文件')
    }
    return javaFetchBinary(
        `/projects/${JAVA_PROJECT_ID}/versions/${versionId}/assets/${assetId}/file?variant=${variant}`,
        { signal },
    )
}
