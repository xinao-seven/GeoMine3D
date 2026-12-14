/**
 * 模拟沉陷场 Java 接口（P4）。
 *
 * 浏览器只读 Java：`/projects/{p}/versions/{v}/settlement-fields` 列表、
 * `/{fieldId}/manifest` 原文、`/{fieldId}/data` float32 字节、`/{fieldId}/profile`
 * 沿线采样。数据与 manifest 都是内容寻址（ETag=sha256），不再有 `/static` 回退。
 */
import {
    javaFetch,
    javaFetchBinary,
    javaRequest,
    requireJavaProjectId,
    resolveJavaVersion,
} from './javaClient'
import { getWorkContext } from './workContext'

export interface SettlementStageInfo {
    index: number
    months: number
    label: string
    progress: number
    maxSubsidenceM: number
    meanSubsidenceM: number
    affectedVertices: number
    influenceRadiusM: number
    radiusScale: number
}

export interface SettlementFieldSummary {
    id: string
    projectId: string
    modelVersionId: string
    fieldName: string
    dataKind: string
    declaration: string
    generatedUtc: string | null
    maxSubsidenceM: number
    stageCount: number
    layerCount: number
    vertexCount: number
    dataSha256: string
    manifestSha256: string
    npzSha256: string | null
    stages: SettlementStageInfo[]
    createdBy: string
    createdAt: string | null
}

export interface SettlementManifestLayer {
    code: string
    nameCn?: string | null
    index?: number
    kind?: string
    colorHex?: string
    glb?: string
    glbSha256: string
    positionSha256: string
    vertexCount: number
    byteOffset: number
    byteLength: number
    stageStrideBytes: number
    stageStats: Array<{ stageIndex: number; maxDzM: number; meanAbsDzM: number }>
}

export interface SettlementManifest {
    schemaVersion: string
    fieldName: string
    dataKind: string
    unit: string
    coordinateSpace?: string
    declaration: string
    generatedUtc: string
    maxSubsidenceM: number
    maxHorizontalM?: number
    stages: SettlementStageInfo[]
    layers: SettlementManifestLayer[]
    data: {
        file: string
        dtype: string
        components: number
        layout: string
        byteLength: number
        sha256: string
        layers: Array<{
            code: string
            vertexCount: number
            byteOffset: number
            byteLength: number
            stageStrideBytes: number
        }>
    }
    modelPackage: {
        variant?: string
        catalogSha256?: string
        displayZScale?: number
        codes?: string[]
        totalVertices: number
        [key: string]: unknown
    }
    algorithm?: Record<string, unknown>
    defaultProfile?: Record<string, unknown>
    statistics?: Record<string, unknown>
    [key: string]: unknown
}

export interface SettlementProfile {
    fieldId: string
    fieldName: string
    layer: string
    stageIndex: number
    stageMonths: number
    stageLabel: string
    a: { x: number; y: number }
    b: { x: number; y: number }
    lengthM: number
    direction: 'downward' | 'upward' | 'none'
    directionLabel: string
    source: string
    dataKind: string
    unit: string
    sampleCount: number
    minDzM: number
    maxAbsDzM: number
    points: Array<{ s: number; dz: number }>
}

/** 解析当前上下文的项目 + 活跃版本；非 Java 上下文直接拒绝。 */
export interface SettlementFieldContext {
    projectId: string
    versionId: string
}

export async function resolveSettlementContext(signal?: AbortSignal): Promise<SettlementFieldContext> {
    if (getWorkContext().source !== 'java') {
        throw new Error('沉陷场数据源为 Java；当前上下文不是 Java 项目')
    }
    const projectId = requireJavaProjectId()
    const version = await resolveJavaVersion(signal)
    return { projectId, versionId: String(version.id) }
}

function basePath(context: SettlementFieldContext) {
    return `/projects/${context.projectId}/versions/${context.versionId}/settlement-fields`
}

export async function listSettlementFields(
    context: SettlementFieldContext,
    signal?: AbortSignal,
): Promise<SettlementFieldSummary[]> {
    const rows = await javaRequest<SettlementFieldSummary[]>(basePath(context), { signal })
    if (!Array.isArray(rows)) throw new Error('沉陷场列表响应不是数组')
    return rows
}

export async function fetchSettlementManifest(
    context: SettlementFieldContext,
    fieldId: string,
    signal?: AbortSignal,
): Promise<SettlementManifest> {
    const path = `${basePath(context)}/${fieldId}/manifest`
    const response = await javaFetch(path, { signal, headers: { Accept: 'application/json' } })
    if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.message || `读取沉陷场 manifest 失败（HTTP ${response.status}）`)
    }
    return await response.json() as SettlementManifest
}

export async function fetchSettlementFieldData(
    context: SettlementFieldContext,
    fieldId: string,
    signal?: AbortSignal,
): Promise<ArrayBuffer> {
    return javaFetchBinary(`${basePath(context)}/${fieldId}/data`, { signal })
}

export interface SettlementProfileRequest {
    ax: number
    ay: number
    bx: number
    by: number
    stage?: number
    layer?: string
    samples?: number
}

export async function fetchSettlementProfile(
    context: SettlementFieldContext,
    fieldId: string,
    request: SettlementProfileRequest,
    signal?: AbortSignal,
): Promise<SettlementProfile> {
    const params = new URLSearchParams({
        ax: String(request.ax),
        ay: String(request.ay),
        bx: String(request.bx),
        by: String(request.by),
    })
    if (request.stage !== undefined) params.set('stage', String(request.stage))
    if (request.layer) params.set('layer', request.layer)
    if (request.samples !== undefined) params.set('samples', String(request.samples))
    return javaRequest<SettlementProfile>(
        `${basePath(context)}/${fieldId}/profile?${params.toString()}`,
        { signal },
    )
}
