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

export const kindLabels = { stratum: '地层', borehole: '钻孔', roadway: '巷道', workingFace: '工作面' }
export type Kind = keyof typeof kindLabels
export type QuickKind = Kind | 'combined'
export const modes = ['Surface', 'Surface With Edges', 'Wireframe', 'Points', 'Feature Edges', 'Outline'] as const
export interface VisualStyle {
    mode: typeof modes[number]
    visible: boolean
    opacity: number
    color?: string
    wireframe: boolean
    edges: boolean
    clip: boolean
    edgeColor: string
    lineWidth: number
    pointSize: number
    featureAngle: number
}
export const defaultStyle: VisualStyle = {
    mode: 'Surface', visible: true, opacity: 1, wireframe: false, edges: false, clip: true,
    edgeColor: '#71e5ff', lineWidth: 1, pointSize: 3, featureAngle: 30,
}
export interface Representation {
    categories?: Partial<Record<Kind, Partial<VisualStyle>>>
    objects?: Record<string, Partial<VisualStyle>>
    quickLoad?: QuickKind[]
}
export function resolveStyle(config: Representation, kind: Kind, key?: string): VisualStyle {
    const group = { ...defaultStyle, ...config.categories?.[kind] }
    const own = key ? config.objects?.[key] : undefined
    return { ...group, ...own, visible: group.visible && own?.visible !== false,
        opacity: group.opacity * (own?.opacity ?? 1) }
}

// ==================== P5-3a：标量着色 / 透明度映射 / 三维标签 / 色带图例 ====================

/** 标量属性：纯色（关闭）、高程、层厚、沉陷 |dz|、埋深 */
export const scalarAttributes = ['off', 'elevation', 'thickness', 'settlementDz', 'burialDepth'] as const
export type ScalarAttribute = typeof scalarAttributes[number]
export const scalarAttributeLabels: Record<ScalarAttribute, string> = {
    off: '纯色（不按属性着色）',
    elevation: '高程 Z',
    thickness: '层厚',
    settlementDz: '|dz|（沉陷场）',
    burialDepth: '埋深',
}
/** 标量属性的物理单位；off 无单位。 */
export const scalarAttributeUnits: Record<ScalarAttribute, string> = {
    off: '',
    elevation: 'm',
    thickness: 'm',
    settlementDz: 'm',
    burialDepth: 'm',
}
/** 可用于透明度映射的属性（纯色不参与映射）。 */
export const opacityAttributes = scalarAttributes.filter(item => item !== 'off') as Exclude<ScalarAttribute, 'off'>[]

export const scalarRamps = ['turbo', 'viridis', 'plasma', 'grayscale'] as const
export type ScalarRamp = typeof scalarRamps[number]
export const scalarRampLabels: Record<ScalarRamp, string> = {
    turbo: 'Turbo（蓝→绿→黄→红）',
    viridis: 'Viridis（紫→蓝→绿→黄）',
    plasma: 'Plasma（深紫→橙→黄）',
    grayscale: '灰度',
}

export interface ScalarRule {
    attribute: ScalarAttribute
    ramp: ScalarRamp
    /** auto：按当前已加载地层数据实时求范围；locked：使用 min/max。 */
    rangeMode: 'auto' | 'locked'
    min: number
    max: number
    /** 0 = 连续色带；2..16 = 离散分级档数。 */
    bins: number
    unit: string
}

export interface ScalarColoring {
    /** 地层类别默认；对象未覆盖时继承。 */
    category: ScalarRule
    /** 对象覆盖，键与 representation 相同：stratum:L01 / stratum:@combined。 */
    objects: Record<string, Partial<ScalarRule>>
}

export interface OpacityRule {
    enabled: boolean
    attribute: Exclude<ScalarAttribute, 'off'>
    /** 映射区间（工程单位，米）。 */
    min: number
    max: number
    /** 区间低端/高端透明度；与逐对象透明度相乘。 */
    lowOpacity: number
    highOpacity: number
    /** linear：低值→lowOpacity；inverse：低值→highOpacity。 */
    mode: 'linear' | 'inverse'
}

export interface OpacityMapping {
    category: OpacityRule
    objects: Record<string, Partial<OpacityRule>>
}

/** 三维标签：钻孔名 / 地层名，按距离裁剪并限制数量。 */
export interface SceneLabelsSettings {
    enabled: boolean
    showStratum: boolean
    showBorehole: boolean
    maxCount: number
    distanceM: number
}

export interface ScalarLegendSettings {
    enabled: boolean
    position: 'bottom-right' | 'bottom-left' | 'top-right'
    decimals: number
}

export const DEFAULT_SCALAR_RULE: ScalarRule = {
    attribute: 'off',
    ramp: 'turbo',
    rangeMode: 'auto',
    min: 0,
    max: 0,
    bins: 0,
    unit: '',
}

export const DEFAULT_OPACITY_RULE: OpacityRule = {
    enabled: false,
    attribute: 'burialDepth',
    min: 0,
    max: 0,
    lowOpacity: 0.15,
    highOpacity: 1,
    mode: 'linear',
}

export const DEFAULT_SCENE_LABELS: SceneLabelsSettings = {
    enabled: false,
    showStratum: true,
    showBorehole: false,
    maxCount: 24,
    distanceM: 8000,
}

export const DEFAULT_SCALAR_LEGEND: ScalarLegendSettings = {
    enabled: true,
    position: 'bottom-right',
    decimals: 2,
}

/** 视图/投影/叠加开关（P5-3b）；投影与叠加开关都随个人配置保存。 */
export const projectionModes = ['perspective', 'orthographic'] as const
export type ProjectionMode = typeof projectionModes[number]
export interface ViewportSettings {
    projection: ProjectionMode
    scaleBar: boolean
    compass: boolean
    axes: boolean
}
export const DEFAULT_VIEWPORT: ViewportSettings = {
    projection: 'perspective',
    scaleBar: true,
    compass: true,
    axes: true,
}

/** 动画速度与预设视图过渡开关（P5-3b）；沉陷阶段播放与扫掠共用速度。 */
export interface AnimationSettings {
    /** 播放/扫掠速度倍率：0.25..4，1 = 基准速度。 */
    speed: number
    /** 预设视图切换是否使用平滑动画；false 为瞬时切换。 */
    viewTransition: boolean
}
export const DEFAULT_ANIMATION: AnimationSettings = {
    speed: 1,
    viewTransition: true,
}

export interface VisualPreferences {
    displayZScale: number
    hoverLabel: { enabled: boolean; content: HoverLabelContent }
    background: { enabled: boolean; color: string }
    grid: { enabled: boolean }
    representation: Representation
    scalarColoring?: ScalarColoring
    opacityMapping?: OpacityMapping
    featureAngle?: Record<string, unknown>
    labels?: SceneLabelsSettings
    scalarLegend?: ScalarLegendSettings
    viewport?: ViewportSettings
    animation?: AnimationSettings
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
    scalarColoring: { category: { ...DEFAULT_SCALAR_RULE }, objects: {} },
    opacityMapping: { category: { ...DEFAULT_OPACITY_RULE }, objects: {} },
    featureAngle: {},
    labels: { ...DEFAULT_SCENE_LABELS },
    scalarLegend: { ...DEFAULT_SCALAR_LEGEND },
    viewport: { ...DEFAULT_VIEWPORT },
    animation: { ...DEFAULT_ANIMATION },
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

function finite(value: unknown, fallback: number): number {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value))
}

function normalizeScalarRule(input: Partial<ScalarRule> | null | undefined): ScalarRule {
    const value = input ?? {}
    const attribute = scalarAttributes.includes(value.attribute as ScalarAttribute)
        ? value.attribute as ScalarAttribute : DEFAULT_SCALAR_RULE.attribute
    const ramp = scalarRamps.includes(value.ramp as ScalarRamp)
        ? value.ramp as ScalarRamp : DEFAULT_SCALAR_RULE.ramp
    const rangeMode = value.rangeMode === 'locked' ? 'locked' : 'auto'
    let min = finite(value.min, 0)
    let max = finite(value.max, 0)
    if (max < min) [min, max] = [max, min]
    // 0 表示连续；其余只接受 2..16 档。
    const rawBins = Math.round(finite(value.bins, 0))
    const bins = rawBins >= 2 ? clamp(rawBins, 2, 16) : 0
    const unit = typeof value.unit === 'string' && value.unit.trim()
        ? value.unit.trim().slice(0, 8)
        : scalarAttributeUnits[attribute]
    return { attribute, ramp, rangeMode, min, max, bins, unit }
}

function normalizeOpacityRule(input: Partial<OpacityRule> | null | undefined): OpacityRule {
    const value = input ?? {}
    const attribute = opacityAttributes.includes(value.attribute as Exclude<ScalarAttribute, 'off'>)
        ? value.attribute as Exclude<ScalarAttribute, 'off'> : DEFAULT_OPACITY_RULE.attribute
    let min = finite(value.min, 0)
    let max = finite(value.max, 0)
    if (max < min) [min, max] = [max, min]
    return {
        enabled: value.enabled ?? DEFAULT_OPACITY_RULE.enabled,
        attribute,
        min,
        max,
        lowOpacity: clamp(finite(value.lowOpacity, DEFAULT_OPACITY_RULE.lowOpacity), 0, 1),
        highOpacity: clamp(finite(value.highOpacity, DEFAULT_OPACITY_RULE.highOpacity), 0, 1),
        mode: value.mode === 'inverse' ? 'inverse' : 'linear',
    }
}

/** 深拷贝并补齐默认值，避免直接把响应对象绑定到界面草稿。 */
export function normalizeVisualPreferences(input?: Partial<VisualPreferences> | null): VisualPreferences {
    const value = input ?? {}
    const content = value.hoverLabel?.content
    const scalarInput = value.scalarColoring
    const opacityInput = value.opacityMapping
    const labelInput = value.labels
    const legendInput = value.scalarLegend
    const viewportInput = value.viewport
    const animationInput = value.animation
    const scalarObjects: Record<string, Partial<ScalarRule>> = {}
    for (const [key, rule] of Object.entries(scalarInput?.objects ?? {})) {
        if (!rule || typeof rule !== 'object') continue
        scalarObjects[key] = normalizeScalarRule(rule)
    }
    const opacityObjects: Record<string, Partial<OpacityRule>> = {}
    for (const [key, rule] of Object.entries(opacityInput?.objects ?? {})) {
        if (!rule || typeof rule !== 'object') continue
        opacityObjects[key] = normalizeOpacityRule(rule)
    }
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
        representation: JSON.parse(JSON.stringify(value.representation ?? {})),
        scalarColoring: {
            category: normalizeScalarRule(scalarInput?.category),
            objects: scalarObjects,
        },
        opacityMapping: {
            category: normalizeOpacityRule(opacityInput?.category),
            objects: opacityObjects,
        },
        featureAngle: value.featureAngle ?? {},
        labels: {
            enabled: labelInput?.enabled ?? DEFAULT_SCENE_LABELS.enabled,
            showStratum: labelInput?.showStratum ?? DEFAULT_SCENE_LABELS.showStratum,
            showBorehole: labelInput?.showBorehole ?? DEFAULT_SCENE_LABELS.showBorehole,
            maxCount: Math.round(clamp(finite(labelInput?.maxCount, DEFAULT_SCENE_LABELS.maxCount), 1, 200)),
            distanceM: clamp(finite(labelInput?.distanceM, DEFAULT_SCENE_LABELS.distanceM), 100, 100000),
        },
        scalarLegend: {
            enabled: legendInput?.enabled ?? DEFAULT_SCALAR_LEGEND.enabled,
            position: legendInput?.position === 'bottom-left' || legendInput?.position === 'top-right'
                ? legendInput.position : 'bottom-right',
            decimals: Math.round(clamp(finite(legendInput?.decimals, DEFAULT_SCALAR_LEGEND.decimals), 0, 4)),
        },
        viewport: {
            projection: viewportInput?.projection === 'orthographic' ? 'orthographic' : 'perspective',
            scaleBar: viewportInput?.scaleBar ?? DEFAULT_VIEWPORT.scaleBar,
            compass: viewportInput?.compass ?? DEFAULT_VIEWPORT.compass,
            axes: viewportInput?.axes ?? DEFAULT_VIEWPORT.axes,
        },
        animation: {
            speed: clamp(Math.round(finite(animationInput?.speed, DEFAULT_ANIMATION.speed) * 100) / 100, 0.25, 4),
            viewTransition: animationInput?.viewTransition ?? DEFAULT_ANIMATION.viewTransition,
        },
    }
}

/** 合并类别默认与对象覆盖，得到某一对象实际生效的着色规则。 */
export function resolveScalarRule(config: ScalarColoring | undefined, key?: string): ScalarRule {
    const category = normalizeScalarRule(config?.category)
    const own = key ? config?.objects?.[key] : undefined
    return normalizeScalarRule({ ...category, ...(own ?? {}) })
}

/** 合并类别默认与对象覆盖，得到某一对象实际生效的透明度映射。 */
export function resolveOpacityRule(config: OpacityMapping | undefined, key?: string): OpacityRule {
    const category = normalizeOpacityRule(config?.category)
    const own = key ? config?.objects?.[key] : undefined
    return normalizeOpacityRule({ ...category, ...(own ?? {}) })
}

/** 当前配置是否在任一作用域启用了沉陷 |dz| 标量（需要读取沉陷场）。 */
export function usesSettlementScalar(config: ScalarColoring | undefined): boolean {
    if (!config) return false
    if (config.category?.attribute === 'settlementDz') return true
    return Object.values(config.objects ?? {}).some(rule => rule?.attribute === 'settlementDz')
}

/** 当前配置是否启用了透明度映射（用于半透明排序与验收读取）。 */
export function usesOpacityMapping(config: OpacityMapping | undefined): boolean {
    if (!config) return false
    return Boolean(config.category?.enabled)
        || Object.values(config.objects ?? {}).some(rule => rule?.enabled)
}
