/**
 * 虚拟钻孔查询 —— Java W4-03 正式分析接口的前端唯一入口。
 *
 * 契约（不修改 Java 后端代码）：
 *   POST /api/v1/projects/{p}/analysis/virtual-borehole
 *   body: { modelVersionId, point: { x, y } }
 *   resp: { data: VirtualBoreholeResult }
 *
 * 版本取值优先级（U02 起由工作上下文统一）：
 * 1. 剖面结果已加载时，沿用同一 `modelVersionId`（保证图 5-7 与图 5-4 同版本）；
 * 2. 书签固定了历史版本时用 `pinnedModelVersionId`；
 * 3. 否则用上下文版本 / 项目当前 READY 版本。
 *
 * fixture / python 模式没有虚拟孔数据源：明确抛 `VirtualBoreholeUnavailableError`，
 * 面板据此显示说明，不用冻结剖面环冒充 Java 插值结果。
 */
import {
    JAVA_API_BASE,
    getJavaVersion,
    javaRequest,
    resolveJavaVersion,
} from './javaClient'
import { getWorkContext } from './workContext'
import { sectionSourceLabel } from './section'
import type { VirtualBoreholePoint, VirtualBoreholeResult } from '@/types'

/** 一次虚拟孔请求 */
export interface VirtualBoreholeRequest {
    point: VirtualBoreholePoint
    /** 缺省时按剖面结果 / 书签固定版本 / 上下文版本依次解析 */
    modelVersionId?: string
}

export interface VirtualBoreholeFetchOptions {
    signal?: AbortSignal
}

export type VirtualBoreholeProvider = (
    request: VirtualBoreholeRequest,
    options?: VirtualBoreholeFetchOptions,
) => Promise<VirtualBoreholeResult>

/** fixture 模式没有虚拟孔数据源时的明确错误 */
export class VirtualBoreholeUnavailableError extends Error {
    readonly code = 'VIRTUAL_BOREHOLE_UNAVAILABLE'

    constructor(message = '当前数据源不支持虚拟钻孔：请从正式项目与已发布版本进入') {
        super(message)
        this.name = 'VirtualBoreholeUnavailableError'
    }
}

let providerOverride: VirtualBoreholeProvider | null = null

/** 注入测试/联调 provider（仅自动化验证使用；传 null 恢复正式接口） */
export function setVirtualBoreholeProviderOverride(provider: VirtualBoreholeProvider | null) {
    providerOverride = provider
}

export function hasVirtualBoreholeProviderOverride() {
    return providerOverride !== null
}

/** 面板与取证脚本展示的数据源信息（随上下文变化） */
export function getVirtualBoreholeSourceInfo() {
    const context = getWorkContext()
    const java = context.source === 'java'
    return {
        source: context.source,
        label: java ? '版本虚拟孔接口' : '本地冻结数据（无虚拟孔数据源）',
        projectId: java ? context.projectId : null,
        versionId: java ? context.versionId : null,
        routeProjectId: context.routeProjectId,
        local: context.local,
        endpoint: java
            ? `POST ${JAVA_API_BASE}/projects/${context.projectId || '{p}'}/analysis/virtual-borehole`
            : null,
    }
}

/** 剖面线中点：B—B′ 默认取样点与论文图 5-7 的 point 完全一致 */
export function sectionMidpoint(
    a: VirtualBoreholePoint,
    b: VirtualBoreholePoint,
): VirtualBoreholePoint {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/**
 * 请求虚拟钻孔。
 * - java：真实 HTTP + JWT，版本解析与剖面同源；
 * - fixture/python：抛 `VirtualBoreholeUnavailableError`；
 * - 注入 provider：直接返回（自动化验证可离线复跑 UI）。
 */
export async function fetchVirtualBorehole(
    request: VirtualBoreholeRequest,
    options: VirtualBoreholeFetchOptions = {},
): Promise<VirtualBoreholeResult> {
    if (providerOverride) return providerOverride(request, options)
    const context = getWorkContext()
    if (context.source !== 'java') throw new VirtualBoreholeUnavailableError()

    const version = request.modelVersionId
        ? await getJavaVersion(request.modelVersionId, options.signal, context.projectId)
        : await resolveJavaVersion(options.signal)
    const result = await javaRequest<VirtualBoreholeResult>(
        `/projects/${context.projectId}/analysis/virtual-borehole`,
        {
            method: 'POST',
            signal: options.signal,
            body: JSON.stringify({
                modelVersionId: String(version.id),
                point: request.point,
                // 与工作台资源树一致：用 182 孔全量实测层段，而不是版本原生 12 孔快照。
                useResourceBoreholes: true,
            }),
        },
    )
    if (!result || !Array.isArray(result.neighbors) || !Array.isArray(result.layers)) {
        throw new Error('虚拟孔响应缺少 neighbors/layers')
    }
    return result
}
