import { defineStore } from 'pinia'
import { ref, reactive } from 'vue'
import type {
    SceneObject,
    LayerState,
    ModelItem,
    BoreholeItem,
    StratumLayerControl,
    ToolState,
    MeasurementRecord,
    AnnotationRecord,
} from '@/types'

interface LoadStatus { loaded: boolean; loading: boolean; queued?: boolean; error?: string }

type ModelType = 'stratum' | 'borehole' | 'workingface' | 'roadway'

/** 可按类型整体调整透明度的图层 */
export type LayerType = ModelType

export type ModelLoadPayload = {
    type: 'stratum' | 'workingface' | 'roadway'
    id: string
    name: string
    model: ModelItem
} | {
    type: 'borehole'
    id: string
    name: string
    hole: BoreholeItem
}

export type ModelLoadRequest = ModelLoadPayload & { signal: AbortSignal }

export type ModelUnloadRequest = { type: ModelType; id: string }

/** 可序列化的场景快照（视角/图层/剖切/炸开/竖向比例），用于场景保存与恢复 */
export interface SceneSnapshot {
    camera: { position: number[]; target: number[] }
    layers: Array<{ type: 'stratum' | 'borehole' | 'workingface' | 'roadway'; visible: boolean; opacity?: number }>
    showEdges?: boolean
    verticalScale?: number
    clip?: { enabled: boolean; axis: 'x' | 'y' | 'z'; height: number; keepLower: boolean }
    explode?: { gap: number; active: boolean }
    sceneBackground?: string
}

/** 柱状图等面板请求三维场景聚焦某个地层（SceneCanvas 监听消费） */
export type FocusRequest = { layerName: string; requestId: number }

/** 悬停标签内容：仅名称 / 名称+类型 / 名称+类型+高程 */
export type HoverLabelContent = 'name' | 'nameType' | 'nameTypeElevation'

/** 场景相机位姿（模型模块底栏可视化信息显示，SceneCanvas 回填） */
export interface CameraInfo {
    position: [number, number, number]
    target: [number, number, number]
    fov: number
    /** P5-3b：当前投影模式。 */
    projection?: 'perspective' | 'orthographic'
}

/** 工程坐标原点（catalog version originM） */
export interface ClipOrigin {
    x: number
    y: number
    z: number
}

/**
 * 场景世界坐标 → 工程坐标（三轴剖切口径）。
 * 场景轴 x = 工程 X（东向）、场景轴 z = 工程 −Y（北向）、场景轴 y = 工程 Z（高程，含竖向倍率）。
 * P6e 轴切采样点的工程位置必须与 ClipPanel / 封口构建使用同一换算。
 */
export function clipWorldToEngineering(
    axis: 'x' | 'y' | 'z',
    world: number,
    origin: ClipOrigin | null,
    verticalScale: number,
) {
    if (!origin) return world
    if (axis === 'x') return origin.x + world
    if (axis === 'z') return origin.y - world
    return origin.z + world / (verticalScale || 1)
}

/** 工程坐标 → 场景世界坐标（clipWorldToEngineering 的逆） */
export function clipEngineeringToWorld(
    axis: 'x' | 'y' | 'z',
    eng: number,
    origin: ClipOrigin | null,
    verticalScale: number,
) {
    if (!origin) return eng
    if (axis === 'x') return eng - origin.x
    if (axis === 'z') return origin.y - eng
    return (eng - origin.z) * (verticalScale || 1)
}

/** 三轴剖切采样点：工程位置（m）→ 相交层数/封口统计（仅在 AxialCapManager 完成本次构建后落实） */
export interface ClipSample {
    engPosition: number
    worldPosition: number
    layerCount: number
    loopCount: number
    triangleCount: number
    buildId: number
    axis: 'x' | 'y' | 'z'
    keepLower: boolean
    at: number
}

/** 最近一次完成的封口构建信息（构建中不写入 0；封口关闭时 layer/loop/triangle 为 null，仅报位置） */
export interface ClipAppliedInfo {
    buildId: number
    built: boolean
    axis: 'x' | 'y' | 'z'
    keepLower: boolean
    worldPosition: number
    engPosition: number
    layerCount: number | null
    loopCount: number | null
    triangleCount: number | null
    capEnabled: boolean
    visibilitySignature: string
    originSignature: string
    verticalScale: number
    at: number
}

/** 采样作用域：轴、可见集合、倍率/原点任一变化都会使旧采样失效 */
export interface ClipSampleScope {
    axis: 'x' | 'y' | 'z'
    visibilitySignature: string
    originSignature: string
    verticalScale: number
    capEnabled: boolean
}

/** 当前待构建目标（UI 显示「构建中」，不提前写 0） */
export interface ClipBuildTarget {
    axis: 'x' | 'y' | 'z'
    keepLower: boolean
    worldPosition: number
    engPosition: number
    visibilitySignature: string
    at: number
}

/** 场景背景默认色,与 three/constants 的 SCENE_BACKGROUND_COLOR 保持一致 */
export const SCENE_BACKGROUND_DEFAULT = '#101512'

/** 剖面工具状态：两点定义剖面线（投影坐标，米） */
export interface SectionState {
    active: boolean
    pointA: { x: number; y: number } | null
    pointB: { x: number; y: number } | null
}

export const useSceneStore = defineStore('scene', () => {
    // 当前在三维场景中被选中的对象（用于属性面板展示）
    const selectedObject = ref<SceneObject | null>(null)
    // 三类图层的显示开关状态
    const layerVisible = reactive<LayerState>({
        stratum: true,
        borehole: true,
        workingface: true,
        roadway: true,
    })

    // 地层边缘线显示开关
    const lodEnabled = ref(false)
    const showEdges = ref(false)
    // 各一级图层的整体不透明度系数(0.05~1);1 表示保持模型自身材质不透明度
    const groupOpacity = reactive<Record<LayerType, number>>({
        stratum: 1,
        borehole: 1,
        workingface: 1,
        roadway: 1,
    })
    // 单模型显隐（key 为模型 id）。资源面板「辅助模型」的三个开关用它做独立显隐：
    // 合并地层与分层地层同属 stratum 类型，只靠 layerVisible.stratum 无法单独开关。
    const modelVisibility = reactive<Record<string, boolean>>({})
    // 工具运行状态（剖切/测量/标注/炸开）
    const toolState = reactive<ToolState>({
        clipEnabled: false,
        clipHeight: 0,
        clipAxis: 'y',
        clipKeepLower: true,
        measureEnabled: false,
        annotationEnabled: false,
        // 地层炸开间距,单位为世界显示单位
        explodeGap: 1000,
    })
    /** 当前活动剖切轴在场景里的可滑动范围（世界坐标，由 ClipTool 回填） */
    const clipRange = reactive<{ min: number; max: number; axis: 'x' | 'y' | 'z' }>({
        min: -1000,
        max: 1000,
        axis: 'y',
    })
    /** V2 剖切面板的封口显示开关（默认开；关闭后释放 AxialCapManager 生成的封口面） */
    const clipCapEnabled = ref(true)
    /** 最近一次封口面统计（周期/三角形数，供面板显示与验收读取） */
    const clipCapStats = ref<{ built: boolean; layerCount: number; loopCount: number; triangleCount: number } | null>(null)
    /** P6e：三轴剖切「工程位置 m → 相交层数」阶梯采样点（只累计已完成构建） */
    const clipSamples = ref<ClipSample[]>([])
    /** P6e：最近一次完成的构建（封口关闭时 counts 为 null，仅报位置） */
    const clipApplied = ref<ClipAppliedInfo | null>(null)
    /** P6e：当前待构建目标（与 applied 不一致时界面标「构建中」，不写 0） */
    const clipPending = ref<ClipBuildTarget | null>(null)
    /** P6e：当前采样作用域；作用域变更时旧采样失效 */
    const clipSampleScope = ref<ClipSampleScope | null>(null)
    /** P6e：模型对象编码 → 已加载模型 id 列表（场景与剖面按版本内 objectCode=A.code 对齐） */
    const stratumObjectModels = reactive<Record<string, string[]>>({})
    /** P6e：测距记录高亮 id（底栏/右栏点记录 → 三维线段高亮） */
    const measurementHighlightedId = ref<string | null>(null)
    // 测量结果列表（历史记录）
    const measurements = ref<MeasurementRecord[]>([])
    // 最近一次测量距离（用于快捷展示）
    const lastMeasurementDistance = ref<number | null>(null)
    // 标注镜像（SceneCanvas 从 AnnotationTool 同步），供管理面板展示
    const annotations = ref<AnnotationRecord[]>([])
    // 单条删除请求（由管理面板发起，SceneCanvas 监听消费）
    const measurementRemoveRequest = ref<{ id: string; requestId: number } | null>(null)
    /** 清空全部测距的请求序号（V2 面板发起，SceneCanvas 消费并释放图元） */
    const measurementClearRequest = ref(0)
    const annotationRemoveRequest = ref<{ id: string; requestId: number } | null>(null)

    // 模型加载状态表，key 为 type:id
    const modelLoadStatus = reactive<Record<string, LoadStatus>>({})
    // 画布消费串行队列。取消会中断下载，parse 迟到时仍须检查 signal 并释放几何。
    const queue = new Map<string, ModelLoadPayload>()
    // 数据型对象（182 孔）整组加载：一次交给画布批量构建，避免逐孔触发全场景重排。
    const batchQueue = new Map<string, ModelLoadPayload>()
    let active: { key: string; controller: AbortController } | null = null
    let consume: ((item: ModelLoadRequest) => Promise<void>) | undefined
    let consumeBatch: ((items: ModelLoadRequest[]) => Promise<void>) | undefined
    let remove: ((item: ModelUnloadRequest) => void) | undefined

    // 面板请求聚焦某个地层（由 SceneCanvas 监听并消费）
    const focusRequest = ref<FocusRequest | null>(null)
    // 剖面工具状态（SceneCanvas 拾取两点写入；剖面图对话框读取）
    const sectionState = ref<SectionState>({ active: false, pointA: null, pointB: null })
    // 体积统计（SceneCanvas 按请求计算写入）
    const stratumVolumes = ref<Array<{ layerName: string; volumeM3: number; triangles: number }>>([])
    const volumeComputing = ref(false)
    const volumeRequest = ref(0)
    // 地层单元控制项（显隐/颜色/透明度）
    const stratumLayers = ref<StratumLayerControl[]>([])
    // 数据库项目的投影坐标原点；用于让真实坐标模型与钻孔使用同一局部坐标系。
    const coordinateOrigin = ref<{ x: number; y: number; z: number; verticalScale: number } | null>(null)
    /**
     * 全场景竖向夸张倍数(显示层)。
     * 基准值来自项目/catalog 的 vertical_scale(通常 20),这里存的是**当前生效值**;
     * 实际只作为乘在 geoRoot 上的倍率 = verticalScale / 基准值。
     * 沉陷位移作用在几何空间,会被同一倍率一起放大。
     */
    const verticalScale = ref(20)

    /** 三维场景背景色(#rrggbb);默认与 SceneManager 的深墨绿一致,跨会话记忆在 localStorage */
    const sceneBackground = ref(readStoredBackground())

    // ==================== 统一设置（P5-1，按用户+版本持久化） ====================
    /** 悬停标签开关与内容 */
    const hoverLabelEnabled = ref(true)
    const hoverLabelContent = ref<HoverLabelContent>('name')
    /** 背景绘制开关与地面网格开关（背景色关闭时保留，便于再次开启） */
    const backgroundEnabled = ref(true)
    const gridVisible = ref(true)
    /** 模型模块底栏的相机读数（SceneCanvas 在控制结束/初始化时回填） */
    const cameraInfo = ref<CameraInfo | null>(null)
    /** 测距取消未完成拾取的请求序号（V2 工具开关关闭时由 SceneCanvas 消费） */
    const measureCancelRequest = ref(0)

    function readStoredBackground(): string {
        try {
            const stored = localStorage.getItem('geomine.sceneBackground')
            if (stored && /^#[0-9a-fA-F]{6}$/.test(stored)) return stored
        } catch { /* 隐私模式等 localStorage 不可用时走默认色 */ }
        return SCENE_BACKGROUND_DEFAULT
    }

    /** 设置场景背景色;非法输入回退默认色并同步 localStorage */
    function setSceneBackground(hex: string) {
        sceneBackground.value = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : SCENE_BACKGROUND_DEFAULT
        try {
            localStorage.setItem('geomine.sceneBackground', sceneBackground.value)
        } catch { /* 写失败不影响本次会话 */ }
    }

    /** 统一设置：悬停标签开关（关闭时立即隐藏当前标签） */
    function setHoverLabelEnabled(value: boolean) {
        hoverLabelEnabled.value = Boolean(value)
    }

    function setHoverLabelContent(value: HoverLabelContent) {
        if (value === 'name' || value === 'nameType' || value === 'nameTypeElevation') {
            hoverLabelContent.value = value
        }
    }

    function setBackgroundEnabled(value: boolean) {
        backgroundEnabled.value = Boolean(value)
    }

    function setGridVisible(value: boolean) {
        gridVisible.value = Boolean(value)
    }

    function setCameraInfo(value: CameraInfo | null) {
        cameraInfo.value = value
    }

    /** 请求取消尚未完成的测距拾取（工具开关关闭时） */
    function requestCancelMeasurePending() {
        measureCancelRequest.value += 1
    }

    function selectObject(obj: SceneObject | null) {
        selectedObject.value = obj
    }

    function setLayerVisible(type: keyof LayerState, visible: boolean) {
        layerVisible[type] = visible
    }

    function setShowEdges(visible: boolean) {
        showEdges.value = visible
    }

    /** 设置某个一级图层的整体透明度(入参为 0.05~1 的系数) */
    function setGroupOpacity(type: LayerType, value: number) {
        const factor = Number.isFinite(value) ? value : 1
        groupOpacity[type] = Math.min(1, Math.max(0.05, factor))
    }

    /** 将全部图层整体透明度还原为 1(不改变各模型自身的材质值) */
    function resetGroupOpacity() {
        for (const type of Object.keys(groupOpacity) as LayerType[]) groupOpacity[type] = 1
    }

    function activateTool(tool: 'clip' | 'measure' | 'annotation' | null) {
        toolState.clipEnabled = tool === 'clip'
        toolState.measureEnabled = tool === 'measure'
        toolState.annotationEnabled = tool === 'annotation'
    }

    function setClipHeight(height: number) {
        toolState.clipHeight = height
    }

    function setClipAxis(axis: 'x' | 'y' | 'z') {
        toolState.clipAxis = axis
    }

    function setClipKeepLower(keepLower: boolean) {
        toolState.clipKeepLower = keepLower
    }

    function setExplodeGap(gap: number) {
        toolState.explodeGap = gap
    }

    function addMeasurement(record: MeasurementRecord) {
        measurements.value.push(record)
        lastMeasurementDistance.value = record.distance
    }

    function clearMeasurements() {
        measurements.value = []
        lastMeasurementDistance.value = null
        measurementHighlightedId.value = null
    }

    /** 删除单条测量记录（本地列表；场景图元由 SceneCanvas 按删除请求移除） */
    function removeMeasurement(id: string) {
        measurements.value = measurements.value.filter(item => item.id !== id)
        if (measurementHighlightedId.value === id) measurementHighlightedId.value = null
        const remaining = measurements.value
        lastMeasurementDistance.value = remaining.length ? remaining[remaining.length - 1].distance : null
    }

    /** 请求移除场景中的单条测量（图元 + 记录） */
    function requestRemoveMeasurement(id: string) {
        measurementRemoveRequest.value = { id, requestId: Date.now() }
    }

    /** 请求清空全部测量（图元 + 记录）；SceneCanvas 监听后调用 MeasureTool.clear */
    function requestClearMeasurements() {
        measurementClearRequest.value += 1
    }

    /** 请求移除场景中的单条标注（图元 + 镜像 + 服务端持久化记录） */
    function requestRemoveAnnotation(id: string) {
        annotationRemoveRequest.value = { id, requestId: Date.now() }
    }

    /** SceneCanvas 将工具内标注快照同步到镜像 */
    function setAnnotations(records: AnnotationRecord[]) {
        annotations.value = records
    }

    function getModelKey(type: ModelType, id: string) {
        return `${type}:${id}`
    }

    function getModelLoadStatus(type: ModelType, id: string) {
        const key = getModelKey(type, id)
        return modelLoadStatus[key] || { loaded: false, loading: false }
    }

    function setModelLoadStatus(type: ModelType, id: string, status: Partial<LoadStatus>) {
        const key = getModelKey(type, id)
        const current = modelLoadStatus[key] || { loaded: false, loading: false }
        modelLoadStatus[key] = { ...current, ...status }
    }

    async function drain() {
        if (active || !consume) return
        // 优先清空批量队列：整组钻孔只触发一次全局样式/拾取同步。
        if (batchQueue.size && consumeBatch) {
            const payloads = [...batchQueue.values()]
            batchQueue.clear()
            const controller = new AbortController()
            active = { key: '__batch__', controller }
            const items = payloads.map(payload => ({ ...payload, signal: controller.signal }))
            for (const item of items) {
                modelLoadStatus[getModelKey(item.type, item.id)] = { loading: true, loaded: false }
            }
            try {
                await consumeBatch(items)
            } finally {
                if (active?.controller === controller) active = null
                void drain()
            }
            return
        }
        for (const [key, payload] of queue) {
            queue.delete(key)
            const controller = new AbortController()
            active = { key, controller }
            modelLoadStatus[key] = { loading: true, loaded: false }
            try {
                await consume({ ...payload, signal: controller.signal })
            } finally {
                if (active?.controller === controller) active = null
                void drain()
            }
            break
        }
    }

    function connectLoader(
        load: typeof consume,
        unload: typeof remove,
        loadBatch?: typeof consumeBatch,
    ) {
        consume = load
        remove = unload
        consumeBatch = loadBatch
        void drain()
        return () => {
            if (consume !== load) return
            consume = remove = consumeBatch = undefined
            queue.clear()
            batchQueue.clear()
            active?.controller.abort()
            active = null
        }
    }

    function requestLoadModel(payload: ModelLoadPayload) {
        const key = getModelKey(payload.type, payload.id)
        const status = modelLoadStatus[key]
        if (status?.loaded || status?.loading || queue.has(key) || batchQueue.has(key)) return
        modelLoadStatus[key] = { loaded: false, loading: false, queued: true }
        queue.set(key, payload)
        void drain()
    }

    /** 整组加载：按对象保留 id/状态，但把构建工作合并成一次画布批处理。 */
    function requestLoadModels(payloads: ModelLoadPayload[]) {
        let queued = false
        for (const payload of payloads) {
            const key = getModelKey(payload.type, payload.id)
            const status = modelLoadStatus[key]
            if (status?.loaded || status?.loading || queue.has(key) || batchQueue.has(key)) continue
            modelLoadStatus[key] = { loaded: false, loading: false, queued: true }
            batchQueue.set(key, payload)
            queued = true
        }
        if (queued) void drain()
    }

    function requestUnloadModel(payload: { type: ModelType; id: string }) {
        const key = getModelKey(payload.type, payload.id)
        queue.delete(key)
        batchQueue.delete(key)
        if (active?.key === key) active.controller.abort()
        remove?.(payload)
        delete modelLoadStatus[key]
    }

    /** 单模型显隐：默认可见；SceneCanvas 加载模型时读取一次，之后监听变化同步 */
    function setModelVisible(id: string, visible: boolean) {
        modelVisibility[id] = Boolean(visible)
    }

    function isModelVisible(id: string) {
        return modelVisibility[id] !== false
    }

    // 清除加载状态；不传参时清空全部（离开工作区时使用）
    function clearLoadStatus(type?: 'stratum' | 'borehole' | 'workingface' | 'roadway', id?: string) {
        if (!type) {
            for (const key of Object.keys(modelLoadStatus)) delete modelLoadStatus[key]
            return
        }
        if (id) delete modelLoadStatus[getModelKey(type, id)]
    }

    // 移除模型时同步清掉该模型登记的地层单元控制项
    function removeStratumLayersByModel(modelId: string) {
        stratumLayers.value = stratumLayers.value.filter(item => item.modelId !== modelId)
    }

    // 离开工作区时重置场景会话：模型对象已随画布销毁，相关状态一并清空，
    // 避免重进后列表残留"已加载"导致无法再次加载。
    function resetSceneSession() {
        clearLoadStatus()
        stratumLayers.value = []
        for (const key of Object.keys(modelVisibility)) delete modelVisibility[key]
        selectObject(null)
        measurements.value = []
        lastMeasurementDistance.value = null
        measurementHighlightedId.value = null
        annotations.value = []
        measurementRemoveRequest.value = null
        measurementClearRequest.value = 0
        measureCancelRequest.value = 0
        annotationRemoveRequest.value = null
        cameraInfo.value = null
        queue.clear()
        batchQueue.clear()
        active?.controller.abort()
        for (const key of Object.keys(layerVisible) as ModelType[]) layerVisible[key] = true
        resetGroupOpacity()
        // 工具/剖切状态属于旧会话：切项目或版本后不得带进新场景。
        toolState.clipEnabled = false
        toolState.measureEnabled = false
        toolState.annotationEnabled = false
        toolState.clipHeight = 0
        toolState.clipAxis = 'y'
        toolState.clipKeepLower = true
        clipRange.min = -1000
        clipRange.max = 1000
        clipRange.axis = 'y'
        clipCapEnabled.value = true
        clipCapStats.value = null
        clipSamples.value = []
        clipApplied.value = null
        clipPending.value = null
        clipSampleScope.value = null
        for (const code of Object.keys(stratumObjectModels)) delete stratumObjectModels[code]
        lodEnabled.value = false
        showEdges.value = false
    }

    /** 回填当前剖切轴的可滑动范围（由 SceneCanvas 的 ClipTool 回调触发） */
    function setClipRange(min: number, max: number, axis: 'x' | 'y' | 'z') {
        clipRange.min = Number.isFinite(min) ? min : -1000
        clipRange.max = Number.isFinite(max) ? max : 1000
        clipRange.axis = axis
    }

    function setClipCapEnabled(enabled: boolean) {
        clipCapEnabled.value = Boolean(enabled)
    }

    function setClipCapStats(stats: { built: boolean; layerCount: number; loopCount: number; triangleCount: number } | null) {
        clipCapStats.value = stats
    }

    // ==================== P6e 三轴剖切采样 ====================

    function clipScopeKey(scope: ClipSampleScope) {
        return `${scope.axis}|${scope.visibilitySignature}|${scope.originSignature}|${scope.verticalScale}|${scope.capEnabled ? 1 : 0}`
    }

    /**
     * 设定/校验采样作用域。轴、可见集合、原点或竖向倍率/封口开关变化时清空旧采样与旧 applied，
     * 返回 true 表示发生了切换（旧采样已失效）。
     */
    function ensureClipSampleScope(next: ClipSampleScope): boolean {
        const previous = clipSampleScope.value
        if (previous && clipScopeKey(previous) === clipScopeKey(next)) return false
        clipSampleScope.value = { ...next }
        clipSamples.value = []
        clipApplied.value = null
        clipPending.value = null
        clipCapStats.value = null
        return true
    }

    function setClipPending(target: ClipBuildTarget | null) {
        clipPending.value = target ? { ...target } : null
    }

    /** 仅记录位置（封口关闭时）：不写层数/三角数 0，也不追加阶梯采样点 */
    function recordClipPositionOnly(info: ClipAppliedInfo) {
        clipApplied.value = { ...info, layerCount: null, loopCount: null, triangleCount: null, built: false }
        clipPending.value = null
    }

    /** AxialCapManager 完成本次构建后落实采样点（同一工程位置覆盖，最多 256 点，按位置排序） */
    function recordClipSample(info: ClipAppliedInfo): ClipSample | null {
        const applied: ClipAppliedInfo = { ...info }
        clipApplied.value = applied
        clipPending.value = null
        if (!info.capEnabled || info.layerCount == null || info.triangleCount == null) return null
        const sample: ClipSample = {
            engPosition: info.engPosition,
            worldPosition: info.worldPosition,
            layerCount: info.layerCount,
            loopCount: info.loopCount ?? 0,
            triangleCount: info.triangleCount,
            buildId: info.buildId,
            axis: info.axis,
            keepLower: info.keepLower,
            at: info.at,
        }
        const next = clipSamples.value.filter(item => Math.abs(item.engPosition - sample.engPosition) > 1e-6)
        next.push(sample)
        next.sort((a, b) => a.engPosition - b.engPosition)
        if (next.length > 256) next.splice(0, next.length - 256)
        clipSamples.value = next
        return sample
    }

    function clearClipSamples() {
        clipSamples.value = []
        clipApplied.value = null
        clipPending.value = null
        clipSampleScope.value = null
    }

    // ==================== P6e 场景 objectCode 对齐 ====================

    function registerStratumObjectModels(modelId: string, codes: string[]) {
        const unique = [...new Set(codes.map(code => String(code || '').trim().toUpperCase()).filter(Boolean))]
        for (const code of unique) {
            const list = stratumObjectModels[code] ?? []
            if (!list.includes(modelId)) stratumObjectModels[code] = [...list, modelId]
        }
    }

    function unregisterStratumObjectModel(modelId: string) {
        for (const code of Object.keys(stratumObjectModels)) {
            const next = (stratumObjectModels[code] ?? []).filter(id => id !== modelId)
            if (next.length) stratumObjectModels[code] = next
            else delete stratumObjectModels[code]
        }
    }

    function setMeasurementHighlighted(id: string | null) {
        measurementHighlightedId.value = id ? String(id) : null
    }

    /** 请求三维场景定位并高亮某个地层（按层名） */
    function requestFocusStratum(layerName: string) {
        focusRequest.value = { layerName, requestId: Date.now() }
    }

    function setSectionActive(active: boolean) {
        sectionState.value = { active, pointA: null, pointB: null }
    }

    function setSectionPoint(which: 'a' | 'b', point: { x: number; y: number }) {
        if (which === 'a') sectionState.value = { ...sectionState.value, pointA: point }
        else sectionState.value = { ...sectionState.value, pointB: point }
    }

    function resetSectionPoints() {
        sectionState.value = { ...sectionState.value, pointA: null, pointB: null }
    }

    /** 请求重新计算各分层模型体积（SceneCanvas 监听 volumeRequest） */
    function requestVolumeStats() {
        volumeRequest.value += 1
    }

    function registerStratumLayers(layers: StratumLayerControl[]) {        for (const layer of layers) {
            const index = stratumLayers.value.findIndex((item) => item.key === layer.key)
            if (index >= 0) {
                Object.assign(stratumLayers.value[index], layer)
            } else {
                stratumLayers.value.push(layer)
            }
        }
    }

    function updateStratumLayer(key: string, patch: Partial<StratumLayerControl>) {
        const index = stratumLayers.value.findIndex((item) => item.key === key)
        if (index < 0) return
        Object.assign(stratumLayers.value[index], patch)
    }

    function setCoordinateOrigin(origin: { x: number; y: number; z: number; verticalScale: number } | null) {
        coordinateOrigin.value = origin
        // 项目自带建议值:用户尚未手动调过时,跟随项目基准
        if (origin && !verticalScaleTouched.value) verticalScale.value = origin.verticalScale
    }

    /** 是否已手动调整过(避免项目加载后覆盖用户刚才的设置) */
    const verticalScaleTouched = ref(false)

    function setVerticalScale(value: number) {
        const v = Number.isFinite(value) ? Math.min(200, Math.max(1, value)) : 20
        verticalScale.value = v
        verticalScaleTouched.value = true
    }

    function resetVerticalScale() {
        verticalScale.value = coordinateOrigin.value?.verticalScale ?? 20
        verticalScaleTouched.value = false
    }

    return {
        selectedObject,
        layerVisible,
        lodEnabled,
        showEdges,
        groupOpacity,
        toolState,
        clipRange,
        clipCapEnabled,
        clipCapStats,
        clipSamples,
        clipApplied,
        clipPending,
        clipSampleScope,
        stratumObjectModels,
        measurementHighlightedId,
        measurements,
        lastMeasurementDistance,
        annotations,
        measurementRemoveRequest,
        measurementClearRequest,
        annotationRemoveRequest,
        modelLoadStatus,
        modelVisibility,
        connectLoader,
        focusRequest,
        sectionState,
        stratumVolumes,
        volumeComputing,
        volumeRequest,
        stratumLayers,
        coordinateOrigin,
        verticalScale,
        sceneBackground,
        setSceneBackground,
        hoverLabelEnabled,
        hoverLabelContent,
        backgroundEnabled,
        gridVisible,
        cameraInfo,
        measureCancelRequest,
        setHoverLabelEnabled,
        setHoverLabelContent,
        setBackgroundEnabled,
        setGridVisible,
        setCameraInfo,
        requestCancelMeasurePending,
        setVerticalScale,
        resetVerticalScale,
        selectObject,
        setLayerVisible,
        setShowEdges,
        setGroupOpacity,
        resetGroupOpacity,
        activateTool,
        setClipHeight,
        requestUnloadModel,
        clearLoadStatus,
        setModelVisible,
        isModelVisible,
        removeStratumLayersByModel,
        resetSceneSession,
        setClipAxis,
        setClipKeepLower,
        setClipRange,
        setClipCapEnabled,
        setClipCapStats,
        ensureClipSampleScope,
        setClipPending,
        recordClipPositionOnly,
        recordClipSample,
        clearClipSamples,
        registerStratumObjectModels,
        unregisterStratumObjectModel,
        setMeasurementHighlighted,
        setExplodeGap,
        addMeasurement,
        clearMeasurements,
        removeMeasurement,
        requestRemoveMeasurement,
        requestClearMeasurements,
        requestRemoveAnnotation,
        setAnnotations,
        getModelKey,
        getModelLoadStatus,
        setModelLoadStatus,
        requestLoadModel,
        requestLoadModels,
        requestFocusStratum,
        setSectionActive,
        setSectionPoint,
        resetSectionPoints,
        requestVolumeStats,
        registerStratumLayers,
        updateStratumLayer,
        setCoordinateOrigin,
    }
})
