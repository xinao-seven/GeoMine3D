/**
 * 论文截图图号预设（二期 U02 路由骨架 / U03 出图实现共用）。
 *
 * 依据：U01 设计稿 §6.4。业主已确认“论文截图模式不再包含图 5-3”，
 * 因此这里只保留 fig5-4 ~ fig5-8；fig5-3 不进入预设表，避免误出架构图。
 *
 * 本文件只描述“应是什么构图/输出”，不执行 Three.js 渲染；
 * 真正的相机、图层、导出由 U03 接入 `RendererManager.capturePng` 与 provenance。
 */

export type FigureId = 'fig5-4' | 'fig5-5' | 'fig5-6' | 'fig5-7' | 'fig5-8'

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
    kind: '3d' | '2d' | 'pair'
    /** 渲染叠加类型：决定正文用三维、二维还是取样/沉陷叠加 */
    overlay: 'section3d' | 'measure' | 'profile2d' | 'virtual' | 'settlement'
    /** 一句话说明图中应出现什么 */
    description: string
    /** 3D 图号固定相机；2D 图为 null */
    camera: CaptureCameraPreset | null
    /** 竖向显示倍率（正式包 20×） */
    displayZScale: number
    /** 需要保留的叠加内容（实现时映射到 SceneCanvas 开关） */
    overlays: string[]
    output: {
        width: number
        height: number
        /** 一次导出几张（fig5-8 为 t0/t1 两张） */
        count: number
        format: 'PNG'
        background: '#FFFFFF'
    }
    /** 实现备注 / 论文口径提醒 */
    notes: string
}

/** B—B′ 剖切机位：fig5-4 / fig5-5 / fig5-8 共用 */
const SECTION_VIEW_CAMERA: CaptureCameraPreset = {
    position: [0, 4200, 10800],
    target: [0, 350, 0],
    fov: 45,
    near: 1,
    far: 500000,
}

export const CAPTURE_PRESETS: readonly CapturePreset[] = [
    {
        id: 'fig5-4',
        shortLabel: '图5-4',
        title: '三维剖切（B—B′ 填充面）',
        kind: '3d',
        overlay: 'section3d',
        description: '8 对象 + B—B′ 剖面填充面；保留侧为北半部。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['8 对象分层模型', 'B—B′ 剖面填充', '极简图例'],
        output: { width: 1920, height: 1080, count: 1, format: 'PNG', background: '#FFFFFF' },
        notes: '与 fig5-5 共用机位；白底、无界面元素。',
    },
    {
        id: 'fig5-5',
        shortLabel: '图5-5',
        title: '三维测距（工程坐标读数）',
        kind: '3d',
        overlay: 'measure',
        description: '8 对象 + 剖面；固定取证点 P1/P2 与工程距离（本组点 D = 8,242.045 m）。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['8 对象分层模型', 'B—B′ 剖面', 'P1/P2 与工程距离', '极简图例'],
        output: { width: 1920, height: 1080, count: 1, format: 'PNG', background: '#FFFFFF' },
        notes: '距离随点击点变化；本预设固定取证点，显示距离约 8,247.702 m（含 20× 竖向）不入图；标注使用印刷可辨色 --anno。',
    },
    {
        id: 'fig5-6',
        shortLabel: '图5-6',
        title: '二维剖面（B—B′）',
        kind: '2d',
        overlay: 'profile2d',
        description: '8 对象 27 环 + 12 孔 268 段投影；横轴沿线距离、纵轴真实标高。',
        camera: null,
        displayZScale: 20,
        overlays: ['27 环剖面', '12 孔 268 段投影', '横轴 0–12,800 m', '极简图例'],
        output: { width: 1920, height: 1080, count: 1, format: 'PNG', background: '#FFFFFF' },
        notes: '与 3D 填充面同源；导出前等待 ECharts finished。',
    },
    {
        id: 'fig5-7',
        shortLabel: '图5-7',
        title: '取样点与预测层段柱状图',
        kind: '3d',
        overlay: 'virtual',
        description: '剖面中点取样、8 邻孔与 20 层柱状图 inset。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['8 对象分层模型', '取样点', '8 邻孔读数', '20 层柱状图 inset', '极简图例'],
        output: { width: 1920, height: 1080, count: 1, format: 'PNG', background: '#FFFFFF' },
        notes: '煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m；柱状层色取虚拟孔 segment colorHex。',
    },
    {
        id: 'fig5-8',
        shortLabel: '图5-8',
        title: '沉陷前后对比',
        kind: 'pair',
        overlay: 'settlement',
        description: '模拟数据：旧 14 层基线包 t=0 与 t=1 两张同机位 PNG；色带 0→3.20 m。',
        camera: SECTION_VIEW_CAMERA,
        displayZScale: 20,
        overlays: ['旧 14 层包（模拟数据）', 't=0 / t=1', '沉陷色带 0→3.20 m'],
        output: { width: 1920, height: 1080, count: 2, format: 'PNG', background: '#FFFFFF' },
        notes: '文件名分别带 _t0 / _t1；图注标注“模拟数据（旧 14 层基线包）”。',
    },
] as const

/** 默认图号：业主确认不再包含图 5-3，因此以 fig5-4 作为默认三维剖切 */
export const DEFAULT_FIGURE_ID: FigureId = 'fig5-4'

export const FIGURE_IDS: FigureId[] = CAPTURE_PRESETS.map(item => item.id)

export function isFigureId(value: unknown): value is FigureId {
    return typeof value === 'string' && (FIGURE_IDS as string[]).includes(value)
}

/** 从路由参数 / ?fig= 解析合法图号；非法或缺省时回退默认值 */
export function resolveFigureId(value: unknown): FigureId {
    const text = String(value ?? '').trim()
    return isFigureId(text) ? text : DEFAULT_FIGURE_ID
}

export function findCapturePreset(figureId: FigureId): CapturePreset {
    return CAPTURE_PRESETS.find(item => item.id === figureId) ?? CAPTURE_PRESETS[0]
}
