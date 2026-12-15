/**
 * 论文截图图号预设（P6）。
 *
 * 交付预设限 fig5-4 ~ fig5-7（业主确认不再包含图 5-3 与旧 fig5-8 14 层沉陷；
 * fig5-8 旧链接由路由转同版本工作台沉陷对比）。预览基准 1920×1080，
 * 2× PNG 输出 3840×2160（先超采样再下采样）。
 */

export type FigureId = 'fig5-4' | 'fig5-5' | 'fig5-6' | 'fig5-7'

export interface CaptureCameraPreset {
    position: [number, number, number]
    target: [number, number, number]
    fov: number
    near: number
    far: number
}

export interface CapturePreset {
    id: FigureId
    /** 控制条 chip 上的短名：图5-6 */
    shortLabel: string
    /** 图注标题 */
    title: string
    kind: '3d' | '2d'
    /** 渲染叠加类型：决定正文用三维还是二维剖面 */
    overlay: 'section3d' | 'measure' | 'profile2d' | 'virtual'
    /** 一句话说明图中应出现什么 */
    description: string
    /** 3D 图号固定相机；2D 图为 null */
    camera: CaptureCameraPreset | null
    /** 竖向显示倍率（正式包 20×；只影响显示，工程计算用真实米） */
    displayZScale: number
    /** 需要保留的叠加内容（实现时映射到 SceneCanvas 开关） */
    overlays: string[]
    /** 预览尺寸（1920×1080）与 2× 输出尺寸（3840×2160） */
    preview: { width: number; height: number }
    output: {
        width: number
        height: number
        /** 一次导出几张 */
        count: number
        /** 输出倍率与超采样因子 */
        dpr: number
        supersample: number
        format: 'PNG'
        background: '#FFFFFF'
    }
    /** 实现备注 / 论文口径提醒 */
    notes: string
}

/** B—B′ 剖切机位：fig5-4 / fig5-5 / fig5-7 共用 */
const SECTION_VIEW_CAMERA: CaptureCameraPreset = {
    position: [0, 4200, 10800],
    target: [0, 350, 0],
    fov: 45,
    near: 1,
    far: 500000,
}

const PREVIEW = { width: 1920, height: 1080 } as const
const OUTPUT = {
    width: 3840,
    height: 2160,
    count: 1,
    dpr: 2,
    supersample: 2,
    format: 'PNG' as const,
    background: '#FFFFFF' as const,
}

export const CAPTURE_PRESETS: readonly CapturePreset[] = [
    {
        id: 'fig5-4',
        shortLabel: '图5-4',
        title: '三维剖切（B—B′ 填充面）',
        kind: '3d',
        overlay: 'section3d',
        description: '同版本地层模型 + B—B′ 剖面填充面；保留侧为北半部。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['地层对象分层模型', 'B—B′ 剖面填充', '极简图例'],
        preview: { ...PREVIEW },
        output: { ...OUTPUT },
        notes: '与 fig5-5 共用机位；白底、无界面元素；输出 3840×2160（1920×1080 预览 2×）。',
    },
    {
        id: 'fig5-5',
        shortLabel: '图5-5',
        title: '三维测距（工程坐标读数）',
        kind: '3d',
        overlay: 'measure',
        description: '同版本地层模型 + 剖面；固定取证点 P1/P2 与工程距离（本轮取证点 D ≈ 8,242.045 m）。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['地层对象分层模型', 'B—B′ 剖面', 'P1/P2 与工程距离', '极简图例'],
        preview: { ...PREVIEW },
        output: { ...OUTPUT },
        notes: '固定取证点来自 measurement.ts；工程距离按三维欧氏距离实时复算（约 8242.045 m），20× 显示距离不入图。',
    },
    {
        id: 'fig5-6',
        shortLabel: '图5-6',
        title: '二维剖面（B—B′）',
        kind: '2d',
        overlay: 'profile2d',
        description: '同版本 B—B′ 环剖面 + 走廊实测钻孔（与工作台同一双请求快照口径）。',
        camera: null,
        displayZScale: 20,
        overlays: ['环剖面', '走廊实测钻孔', '横轴 0–12,800 m', '极简图例'],
        preview: { ...PREVIEW },
        output: { ...OUTPUT },
        notes: '复用 P1 的 /analysis/section 与 /analysis/section-boreholes 两接口，同一冻结快照；横轴沿线距离、纵轴真实标高。',
    },
    {
        id: 'fig5-7',
        shortLabel: '图5-7',
        title: '取样点与预测层段柱状图',
        kind: '3d',
        overlay: 'virtual',
        description: '同版本 B—B′ 剖面中点虚拟孔、邻孔读数与层段柱状图 inset。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['地层对象分层模型', '取样点', '邻孔读数', '层段柱状图 inset', '极简图例'],
        preview: { ...PREVIEW },
        output: { ...OUTPUT },
        notes: '虚拟孔经 POST /analysis/virtual-borehole 取当前版本结果；层段数量/颜色取 Java 响应，煤3-1 读数随同一版本实测口径。',
    },
] as const

/** 默认图号：白底出图必须由地址显式给出图号；缺省不静默回退（路由层报错）。 */
export const DEFAULT_FIGURE_ID: FigureId = 'fig5-4'

/** Esc 返回工作台时允许携带的 mode 白名单；不在白名单内一律回默认模型。 */
export const THESIS_RETURN_MODES = [
    'section', 'clip', 'virtual', 'measure', 'settlement', 'statistics',
] as const

export type ThesisReturnMode = typeof THESIS_RETURN_MODES[number]

export function isThesisReturnMode(value: unknown): value is ThesisReturnMode {
    return typeof value === 'string' && (THESIS_RETURN_MODES as readonly string[]).includes(value)
}

export const FIGURE_IDS: FigureId[] = CAPTURE_PRESETS.map(item => item.id)

export function isFigureId(value: unknown): value is FigureId {
    return typeof value === 'string' && (FIGURE_IDS as string[]).includes(value)
}

/** 从路由参数 / ?fig= 解析合法图号；非法或缺省时回退默认值（路由层另行提示） */
export function resolveFigureId(value: unknown): FigureId {
    const text = String(value ?? '').trim()
    return isFigureId(text) ? text : DEFAULT_FIGURE_ID
}

export function findCapturePreset(figureId: FigureId): CapturePreset {
    return CAPTURE_PRESETS.find(item => item.id === figureId) ?? CAPTURE_PRESETS[0]
}
