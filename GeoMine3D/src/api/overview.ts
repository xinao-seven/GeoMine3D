/**
 * 版本快照数据聚合（P6：工作台统计 / 白底出图共用）。
 *
 * 统计模块与白底舞台只读取当前 `source + projectId + versionId` 的 Java 正式接口：
 * - `GET /projects/{p}/versions/{v}/assets`      地层资产（调用方按地质口径过滤）
 * - `GET /projects/{p}/versions/{v}/boreholes`   实测孔与层段（可选 scope=RESOURCE）
 *
 * 不再读取版本发布动态/储量/工况等旧总览数据；每次读取都带 AbortSignal，
 * 页面切换版本/项目时旧请求被取消，调用方再用序号丢弃迟到响应。
 */
import {
    getJavaVersion,
    javaRequest,
    requireJavaProjectId,
    resolveJavaVersion,
    type JavaVersionInfo,
} from './javaClient'
import { listJavaAssets, type JavaAssetView } from './javaAssets'

/** 钻孔层段视图（BoreholeSegmentView，深度为自孔口向下的正米） */
export interface JavaBoreholeSegment {
    id: string
    boreholeId: string
    sequenceNo: number
    layerName: string
    /** catalog 单元编码（实测日志为 8 单元之一；快照可能为空） */
    assetCode?: string | null
    topDepthM: number
    bottomDepthM: number
    thicknessM: number
    topElevationM: number
    bottomElevationM: number
    colorHex: string | null
    sourceRef: string
}

/** 钻孔视图（BoreholeView，坐标是真实工程坐标） */
export interface JavaBorehole {
    id: string
    modelVersionId: string
    code: string
    name: string
    xM: number
    yM: number
    collarZM: number
    /** 该孔 XY 处 GLB 顶面高程；仅用于三维显示，孔口/层段分析仍用 collarZM */
    surfaceZM?: number | null
    totalDepthM: number
    sourceRef: string
    segments: JavaBoreholeSegment[]
}

/** 读取指定版本的钻孔与层段快照（默认版本原生快照；RESOURCE 为工作台全量实测） */
export async function listJavaBoreholes(
    versionId: string,
    signal?: AbortSignal,
    projectId: string = requireJavaProjectId(),
    scope: 'SNAPSHOT' | 'RESOURCE' = 'SNAPSHOT',
): Promise<JavaBorehole[]> {
    const holes = await javaRequest<JavaBorehole[]>(
        `/projects/${projectId}/versions/${versionId}/boreholes${scope === 'RESOURCE' ? '?scope=RESOURCE' : ''}`,
        { signal },
    )
    return Array.isArray(holes) ? holes : []
}

export interface OverviewSnapshot {
    version: JavaVersionInfo
    assets: JavaAssetView[]
    boreholes: JavaBorehole[]
}

/**
 * 读取当前版本的总览快照（白底出图等固定版本深链使用）。
 * 版本解析顺序与工作台一致：上下文固定版本 → 项目 activeVersionId。
 */
export async function loadOverviewSnapshot(signal?: AbortSignal): Promise<OverviewSnapshot> {
    const projectId = requireJavaProjectId()
    const version = await resolveJavaVersion(signal)
    const [assetList, boreholes] = await Promise.all([
        listJavaAssets(signal),
        listJavaBoreholes(version.id, signal, projectId),
    ])
    return {
        version: assetList.version ?? version,
        assets: assetList.assets,
        boreholes,
    }
}

/** 读取指定版本的快照（论文出图 / 固定版本深链使用） */
export async function loadOverviewSnapshotForVersion(
    versionId: string,
    signal?: AbortSignal,
): Promise<OverviewSnapshot> {
    const projectId = requireJavaProjectId()
    const version = await getJavaVersion(versionId, signal, projectId)
    const [assets, boreholes] = await Promise.all([
        javaRequest<JavaAssetView[]>(`/projects/${projectId}/versions/${version.id}/assets`, { signal }),
        listJavaBoreholes(version.id, signal, projectId),
    ])
    return {
        version,
        assets: Array.isArray(assets) ? assets : [],
        boreholes,
    }
}
