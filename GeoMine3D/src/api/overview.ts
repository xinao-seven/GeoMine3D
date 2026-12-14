/**
 * 总览大屏数据聚合（二期 U03）。
 *
 * 全部指标都来自当前 `source + projectId + versionId` 的 Java 正式接口，
 * 不在前端写死 8/27/12/268：
 * - `GET /projects/{p}/versions/{v}/assets`      对象/地层颜色
 * - `GET /projects/{p}/versions/{v}/boreholes`   实测孔与层段
 * - `GET /projects/{p}/version-publications`     版本发布动态
 * - `GET /projects/{p}/versions`                 READY 版本数与发布时间
 *
 * 每次读取都带 AbortSignal；页面切换版本/项目时旧请求会被上下文信号取消，
 * 调用方还需要用序号判断丢弃迟到响应，避免旧版本指标回填新版本。
 */
import {
    getJavaVersion,
    listJavaVersions,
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

/** 发布/回滚履历（PublicationView） */
export interface JavaPublication {
    id: string
    projectId: string
    fromVersionId: string | null
    toVersionId: string
    action: 'PUBLISH' | 'ROLLBACK' | string
    actorId: string
    publishedAt: string
    projectRevision: number | null
}

/** 读取指定版本的钻孔与层段快照 */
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

/** 读取项目发布履历（总览底部版本动态） */
export async function listVersionPublications(
    signal?: AbortSignal,
    projectId: string = requireJavaProjectId(),
): Promise<JavaPublication[]> {
    const list = await javaRequest<JavaPublication[]>(
        `/projects/${projectId}/version-publications`,
        { signal },
    )
    return Array.isArray(list) ? list : []
}

export interface OverviewSnapshot {
    version: JavaVersionInfo
    assets: JavaAssetView[]
    boreholes: JavaBorehole[]
    publications: JavaPublication[]
    versions: JavaVersionInfo[]
}

/**
 * 读取当前版本的总览快照。
 *
 * 版本解析顺序与工作台一致：上下文固定版本 → 项目 activeVersionId。
 * 发布履历与版本列表按项目读取，失败时不影响资产/钻孔指标（部分失败原则）。
 */
export async function loadOverviewSnapshot(signal?: AbortSignal): Promise<OverviewSnapshot> {
    const projectId = requireJavaProjectId()
    const version = await resolveJavaVersion(signal)
    const [assetList, boreholes, publications, versions] = await Promise.all([
        listJavaAssets(signal),
        listJavaBoreholes(version.id, signal, projectId),
        listVersionPublications(signal, projectId).catch(() => [] as JavaPublication[]),
        listJavaVersions(projectId, signal).catch(() => [] as JavaVersionInfo[]),
    ])
    return {
        // listJavaAssets 内部也会解析版本；这里以显式解析结果为准，保证同一次快照同版本
        version: assetList.version ?? version,
        assets: assetList.assets,
        boreholes,
        publications,
        versions,
    }
}

/** 读取指定版本的快照（论文出图 / 固定版本深链使用） */
export async function loadOverviewSnapshotForVersion(
    versionId: string,
    signal?: AbortSignal,
): Promise<OverviewSnapshot> {
    const projectId = requireJavaProjectId()
    const version = await getJavaVersion(versionId, signal, projectId)
    const [assets, boreholes, publications, versions] = await Promise.all([
        javaRequest<JavaAssetView[]>(`/projects/${projectId}/versions/${version.id}/assets`, { signal }),
        listJavaBoreholes(version.id, signal, projectId),
        listVersionPublications(signal, projectId).catch(() => [] as JavaPublication[]),
        listJavaVersions(projectId, signal).catch(() => [] as JavaVersionInfo[]),
    ])
    return {
        version,
        assets: Array.isArray(assets) ? assets : [],
        boreholes,
        publications,
        versions,
    }
}
