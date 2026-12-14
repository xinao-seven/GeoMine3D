/**
 * 个人视觉参数 API（P5-1）。
 *
 * 唯一数据源是 Java `/projects/{p}/versions/{v}/visual-preferences/me`：
 * 账号由服务端认证主体决定，前端不传 userId。GET 返回 `revision` 与 ETag；
 * PUT 用 `If-Match: "<revision>"` 做乐观并发，冲突返回 409 REVISION_CONFLICT。
 */
import { javaRequest } from '@/api/javaClient'
import { getWorkContext } from '@/api/workContext'

export type HoverLabelContent = 'name' | 'nameType' | 'nameTypeElevation'

/** 第一版设置项 + P5-2 预留分组（按 JSON 对象原样保存）。 */
export interface VisualPreferences {
    displayZScale: number
    hoverLabel: { enabled: boolean; content: HoverLabelContent }
    background: { enabled: boolean; color: string }
    grid: { enabled: boolean }
    representation?: Record<string, unknown>
    scalarColoring?: Record<string, unknown>
    opacityMapping?: Record<string, unknown>
    featureAngle?: Record<string, unknown>
}

export interface VisualPreferenceEnvelope {
    projectId: string
    versionId: string
    userId: string
    revision: number
    updatedAt: string | null
    preferences: VisualPreferences
}

export const DEFAULT_VISUAL_PREFERENCES: VisualPreferences = {
    displayZScale: 20,
    hoverLabel: { enabled: true, content: 'name' },
    background: { enabled: true, color: '#101512' },
    grid: { enabled: true },
    representation: {},
    scalarColoring: {},
    opacityMapping: {},
    featureAngle: {},
}

function preferencePath(): string {
    const context = getWorkContext()
    if (context.source !== 'java' || !context.projectId || !context.versionId) {
        throw new Error('当前不是 Java 项目/版本上下文，个人设置无法读取')
    }
    return `/projects/${context.projectId}/versions/${context.versionId}/visual-preferences/me`
}

/** 读取当前账号在当前版本的设置；未保存过时后端返回默认值（revision 0）。 */
export function getMyVisualPreferences(signal?: AbortSignal): Promise<VisualPreferenceEnvelope> {
    return javaRequest<VisualPreferenceEnvelope>(preferencePath(), { signal })
}

/**
 * 全量保存当前账号设置。
 *
 * @param revision 上一次 GET/PUT 返回的 revision；首次保存传 0
 */
export function saveMyVisualPreferences(
    preferences: VisualPreferences,
    revision: number,
    signal?: AbortSignal,
): Promise<VisualPreferenceEnvelope> {
    return javaRequest<VisualPreferenceEnvelope>(preferencePath(), {
        method: 'PUT',
        body: JSON.stringify(preferences),
        headers: { 'If-Match': `"${revision}"` },
        signal,
    })
}

/** 深拷贝并补齐默认值，避免直接把响应对象绑定到界面草稿。 */
export function normalizeVisualPreferences(input?: Partial<VisualPreferences> | null): VisualPreferences {
    const value = input ?? {}
    const content = value.hoverLabel?.content
    return {
        displayZScale: Number.isFinite(value.displayZScale)
            ? Math.min(200, Math.max(1, Number(value.displayZScale)))
            : DEFAULT_VISUAL_PREFERENCES.displayZScale,
        hoverLabel: {
            enabled: value.hoverLabel?.enabled ?? true,
            content: content === 'nameType' || content === 'nameTypeElevation' ? content : 'name',
        },
        background: {
            enabled: value.background?.enabled ?? true,
            color: /^#[0-9a-fA-F]{6}$/.test(String(value.background?.color ?? ''))
                ? String(value.background?.color).toLowerCase()
                : DEFAULT_VISUAL_PREFERENCES.background.color,
        },
        grid: { enabled: value.grid?.enabled ?? true },
        representation: value.representation ?? {},
        scalarColoring: value.scalarColoring ?? {},
        opacityMapping: value.opacityMapping ?? {},
        featureAngle: value.featureAngle ?? {},
    }
}
