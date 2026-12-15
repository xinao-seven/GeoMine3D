<template>
    <div ref="containerRef" class="scene-canvas" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
        <canvas ref="canvasRef" class="canvas" />

        <!-- 工具箱:所有视口操作 + 沉陷对比统一收在此处(见 SceneToolbox.vue) -->
        <SceneToolbox :groups="toolGroups" :initial="initialToolGroup" @tool="onToolEvent" />

        <!-- 测距工程坐标读数：端点工程坐标 + 工程距离（式 5-2 口径） -->
        <div v-if="lastMeasurement" class="measure-readout"
            :class="{ 'with-settlement': settlementStore.enabled }">
            <div class="mr-head">
                <span>ENGINEERING READOUT</span>
                <b>{{ measurementBasisLabel }}</b>
                <button type="button" title="清空测量" @click="clearMeasurements">清空</button>
            </div>
            <div v-if="lastMeasurementEngineering" class="mr-points">
                <div v-for="(point, index) in lastMeasurementEngineering.points" :key="index" class="mr-point">
                    <i>P{{ index + 1 }}</i>
                    <span>X {{ formatEngineeringValue(point.x) }}</span>
                    <span>Y {{ formatEngineeringValue(point.y) }}</span>
                    <span>Z {{ formatEngineeringValue(point.z) }}</span>
                </div>
            </div>
            <div v-else class="mr-unlocated">未解析到工程原点：以下为场景局部坐标读数</div>
            <div class="mr-distance">
                <span>{{ lastMeasurementEngineering ? '工程距离 D' : '场景距离 D' }}</span>
                <strong>{{ lastMeasurement.distance.toFixed(2) }} m</strong>
                <small v-if="lastMeasurement.sceneDistance !== undefined">
                    显示距离 {{ lastMeasurement.sceneDistance.toFixed(2) }} m（含 {{ verticalScale }}× 竖向显示）
                </small>
            </div>
            <div class="mr-note">
                式 (5-2)：端点由 BVH 射线拾取，反算为项目 CRS 工程坐标后取三维欧氏距离；显示倍率不进入距离。
            </div>
        </div>

        <!-- 沉陷对比状态与真实米色标（启用对比时显示） -->
        <div v-if="settlementStore.enabled" class="settlement-legend" data-testid="settlement-legend">
            <div class="sl-head">
                <span>SETTLEMENT OVERLAY · 模拟数据 · 非实测</span>
                <b data-testid="settlement-stage">{{ settlementStore.stageLabel }} · {{ settlementStore.fieldName }}</b>
            </div>
            <div class="sl-stage-row" data-testid="settlement-playback">
                <button type="button" class="sl-play" data-testid="settlement-play-toggle"
                    :title="settlementStore.playing ? '暂停阶段动画' : '播放阶段动画'"
                    @click.stop="settlementStore.togglePlayback()">
                    {{ settlementStore.playing ? '暂停' : '播放' }}
                </button>
                <span>当前阶段 <b>{{ settlementStore.stageLabel || '—' }}</b></span>
                <span class="sl-declare">模拟数据 · 非实测</span>
                <em>{{ animationSpeed.toFixed(2) }}×</em>
            </div>
            <template v-if="settlementStore.colorMode !== 'original' && !settlementStore.baselineCompare">
                <div class="sl-bar"></div>
                <div class="sl-scale">
                    <span>0</span>
                    <span>{{ settlementStore.colorMode === 'dz' ? '|dz|' : '合位移' }} ≤
                        {{ settlementStore.stageMaxSubsidenceM.toFixed(3) }} m</span>
                </div>
            </template>
            <div class="sl-note">
                真实米色带 · 夸大 {{ settlementStore.exaggeration }}× · 显示竖向 {{ verticalScale }}×
            </div>
            <div class="sl-note sl-path">
                {{ settlementStore.baselineCompare
                    ? '基线画面：位移与着色已关闭，机位保持不变'
                    : 'GPU 位移常驻显存；基础网格仍用于拾取/剖切' }}
            </div>
        </div>

        <!-- 悬停信息卡（P5-3a）：Element Plus 卡片，跟随鼠标并自动避让边界 -->
        <el-card v-if="hoverCard.visible && hoverLabelEnabled" class="entity-hover-card" shadow="never"
            :style="{ left: `${hoverCard.x}px`, top: `${hoverCard.y}px` }" data-testid="hover-card">
            <div class="hc-head">
                <span>{{ hoverCard.type || 'OBJECT' }}</span>
                <b>{{ hoverCard.name }}</b>
            </div>
            <div v-if="hoverCard.coordinates" class="hc-coord">
                <span>X {{ hoverCard.coordinates.x.toFixed(2) }}</span>
                <span>Y {{ hoverCard.coordinates.y.toFixed(2) }}</span>
                <span>Z {{ hoverCard.coordinates.z.toFixed(2) }} m</span>
            </div>
            <div v-if="hoverCard.top !== null || hoverCard.bottom !== null" class="hc-rows">
                <div><span>层顶</span><b>{{ formatMeters(hoverCard.top) }}</b></div>
                <div><span>层底</span><b>{{ formatMeters(hoverCard.bottom) }}</b></div>
                <div><span>厚度</span><b>{{ formatMeters(hoverCard.thickness) }}</b></div>
            </div>
            <div v-if="hoverCard.dz !== null" class="hc-dz">
                <span>|dz|</span><b>{{ Math.abs(hoverCard.dz).toFixed(3) }} m</b>
                <small>当前沉陷阶段</small>
            </div>
            <div v-if="hoverCard.note" class="hc-note">{{ hoverCard.note }}</div>
        </el-card>

        <!-- 三维标签：钻孔名 / 层名，按距离裁剪并限制数量 -->
        <div v-for="label in sceneLabels" :key="label.id" class="scene-label"
            :class="label.type" :style="{ left: `${label.x}px`, top: `${label.y}px` }">
            <el-tag size="small" effect="dark" :type="label.type === 'borehole' ? 'info' : 'success'">
                {{ label.name }}
            </el-tag>
        </div>

        <!-- 标量色带图例（P5-3a）：可在设置中开关，右下角避让右侧分析面板 -->
        <ScalarLegend :visible="legendSettings.enabled && !settlementStore.enabled"
            :info="scalarLegendInfo" :settings="legendSettings" />

        <!-- 视口工程参照（P5-3b）：比例尺 / 指北针 / 工程坐标轴刻度，均可在设置中开关 -->
        <ViewportHud :scale="viewportHud.scale" :compass="viewportHud.compass" :axes="viewportHud.axes" />

        <!-- 地层/钻孔颜色图例（与图层树/钻孔 catalog 配色一致） -->
        <div v-if="legendEnabled && (legendItems.length || boreholeLegendItems.length)" class="strata-legend">
            <button class="lg-head" @click="legendCollapsed = !legendCollapsed">
                <span>STRATA LEGEND</span>
                <b>{{ legendCollapsed ? `图例 (${legendItems.length + boreholeLegendItems.length})` : '收起' }}</b>
            </button>
            <div v-if="!legendCollapsed" class="lg-body">
                <div v-for="item in legendItems" :key="item.name" class="lg-row">
                    <i :style="{ background: item.color }"></i><span>{{ item.name }}</span>
                </div>
                <template v-if="boreholeLegendItems.length">
                    <div class="lg-sub">钻孔岩性 · 实测 {{ loadedBoreholeCount }} 孔</div>
                    <div v-for="item in boreholeLegendItems" :key="item.key" class="lg-row">
                        <i :style="{ background: item.color }"></i>
                        <span>{{ item.label }}</span>
                    </div>
                </template>
            </div>
        </div>

        <!-- 拖放加载遮罩 -->
        <div v-if="isDragOver" class="drop-overlay">
            <div class="drop-indicator">
                <span class="drop-icon">⊕</span>
                <span class="drop-text">释放以加载 .glb 模型</span>
            </div>
        </div>
        <div v-if="dropError" class="drop-error">{{ dropError }}</div>

        <!-- 模型加载中遮罩 -->
        <div v-if="isLoading" class="loading-overlay">
            <div class="loading-card">
                <span class="loading-spinner"></span>
                <span class="loading-text">{{ loadingText || '模型加载中...' }}</span>
            </div>
        </div>

        <form v-if="annotationDraft.visible" class="annotation-composer" @submit.prevent="confirmAnnotation">
            <div class="annotation-composer__head"><span>NEW ANNOTATION</span><button type="button"
                    @click="cancelAnnotation">×</button></div>
            <strong>空间标注 {{ annotationDraft.index }}</strong>
            <small>X {{ annotationDraft.x.toFixed(2) }} · Y {{ annotationDraft.y.toFixed(2) }} · Z {{
                annotationDraft.z.toFixed(2) }}</small>
            <el-input ref="annotationInputRef" v-model="annotationDraft.text" maxlength="80" placeholder="输入标注内容" />
            <div class="annotation-composer__actions"><button type="button" @click="cancelAnnotation">取消</button><button
                    class="confirm" type="submit">创建标注</button></div>
        </form>

        <!-- 虚拟钻孔查询结果 -->
        <div v-if="virtualBoreholeResult" class="virtual-card">
            <div class="vc-head"><span>VIRTUAL BOREHOLE</span><button @click="closeVirtualBoreholeResult">×</button></div>
            <strong>虚拟钻孔</strong>
            <small>X {{ virtualBoreholeResult.x.toFixed(1) }} · Y {{ virtualBoreholeResult.y.toFixed(1) }} ·
                邻孔 {{ virtualBoreholeResult.used_neighbors }} · 最近 {{ virtualBoreholeResult.nearest_distance_m === null
                    ? '—' : virtualBoreholeResult.nearest_distance_m.toFixed(0) }} m</small>
            <div class="vc-layers">
                <div v-for="layer in virtualBoreholeResult.layers" :key="layer.layer_name" class="vc-layer">
                    <i :style="{ background: layer.color }"></i>
                    <span class="vc-name">{{ layer.layer_name }}</span>
                    <span class="vc-depth">{{ layer.top_depth }}~{{ layer.bottom_depth }} m</span>
                </div>
                <div v-if="!virtualBoreholeResult.layers.length" class="vc-empty">该位置附近没有可用钻孔</div>
            </div>
            <div class="vc-actions">
                <button :disabled="!virtualBoreholeResult.layers.length" @click="openVirtualChart">查看柱状图</button>
                <button @click="closeVirtualBoreholeResult">关闭</button>
            </div>
        </div>

    </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, nextTick, onMounted, onUnmounted, onActivated, onDeactivated, watch } from 'vue'
import { useRoute } from 'vue-router'
import * as THREE from 'three'
import { storeToRefs } from 'pinia'
import { DropLoader } from '@/three/loaders/DropLoader'
import { fetchAuxiliary, fetchJavaAssetFile } from '@/api/javaAssets'
import { SceneManager } from '@/three/core/SceneManager'
import { CameraManager } from '@/three/core/CameraManager'
import { RendererManager } from '@/three/core/RendererManager'
import { ControlsManager } from '@/three/core/ControlsManager'
import { installRemoteControl } from '@/three/core/remoteControl'
import { getBvhStats } from '@/three/core/bvh'
import { LightManager } from '@/three/core/LightManager'
import { ModelManager } from '@/three/managers/ModelManager'
import { LayerManager } from '@/three/managers/LayerManager'
import { HighlightManager } from '@/three/managers/HighlightManager'
import { SelectionManager } from '@/three/managers/SelectionManager'
import type { HoverPick } from '@/three/managers/SelectionManager'
import { SettlementFieldManager } from '@/three/managers/SettlementFieldManager'
import { ScalarColoringManager, type ScalarLegendInfo } from '@/three/managers/ScalarColoringManager'
import { SceneLabelManager, type SceneLabel } from '@/three/managers/SceneLabelManager'
import ScalarLegend from '@/components/workspace/ScalarLegend.vue'
import ViewportHud from '@/components/three/ViewportHud.vue'
import { useAnimationStore } from '@/stores/animationStore'
import { useStatisticsStore } from '@/stores/statisticsStore'
import {
    buildFrameSequenceManifest,
    buildSequencePrefix,
    type FrameSequenceFrame,
    type FrameSequenceOptions,
} from '@/capture/frameSequence'
import { downloadDataUrl, downloadJson, sha256Hex } from '@/capture/provenance'
import {
    fetchSettlementFieldData,
    fetchSettlementManifest,
    resolveSettlementContext,
} from '@/api/settlement'
import { BoundaryOverlay } from '@/three/managers/BoundaryOverlay'
import { ContourOverlay, contourColor } from '@/three/managers/ContourOverlay'
import { StratumLodController } from '@/three/managers/StratumLodController'
import { BasemapOverlay } from '@/three/managers/BasemapOverlay'
import { SectionFillManager, type SectionFillOrigin, type SectionOriginSource } from '@/three/managers/SectionFillManager'
import { SectionLineManager } from '@/three/managers/SectionLineManager'
import { AxialCapManager } from '@/three/managers/AxialCapManager'
import {
    engineeringDirectionToWorld,
    engineeringToWorld,
    worldDirectionToEngineering,
    worldToEngineering,
} from '@/three/core/coordinateTransform'
import SceneToolbox from '@/components/three/SceneToolbox.vue'
import type { ToolGroup } from '@/components/three/SceneToolbox.vue'
import { StratumModelLoader } from '@/three/loaders/StratumModelLoader'
import { BoreholeModelLoader } from '@/three/loaders/BoreholeModelLoader'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { ResourceTracker } from '@/three/core/ResourceTracker'
import { useResourceStore } from '@/stores/resourceStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import {
    DEFAULT_ANIMATION,
    DEFAULT_SCALAR_LEGEND,
    DEFAULT_SCENE_LABELS,
    DEFAULT_VIEWPORT,
    resolveStyle,
    usesOpacityMapping,
    usesSettlementScalar,
    type Kind,
} from '@/api/visualPreferences'
import { ClipTool } from '@/three/tools/ClipTool'
import { MeasureTool, type EngineeringBasis } from '@/three/tools/MeasureTool'
import { AnnotationTool } from '@/three/tools/AnnotationTool'
import type { AnnotationResult } from '@/three/tools/AnnotationTool'
import { StratumExplodeTool } from '@/three/tools/StratumExplodeTool'
import { AxisGizmoTool } from '@/three/tools/AxisGizmoTool'
import { BoundingBoxTool } from '@/three/tools/BoundingBoxTool'
import { workspaceApi, fetchBasemapMeta, type BasemapMeta, type BoundariesPayload, type VirtualBoreholeResult, type ContoursResponse } from '@/api/workspace'
import { useSceneStore, useBoreholeStore, useWorkspaceStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useBookmarkStore, type BookmarkCapture } from '@/stores/bookmarkStore'
import { useWorkContextStore } from '@/stores/workContextStore'
import { SCENE_BACKGROUND_DEFAULT, clipWorldToEngineering, type SceneSnapshot } from '@/stores/sceneStore'
import { useSettlementStore } from '@/stores/settlementStore'
import { useAnalysisToolStore } from '@/stores/analysisToolStore'
import { useAnalysisLinkStore } from '@/stores/analysisLinkStore'
import { projectPointToSection } from '@/analysis/sectionSamples'
import { cancelFrameTask, scheduleFrameTask } from '@/analysis/frameTasks'
import type { ModelItem, BoreholeItem, StratumLayerControl, SectionResult, MeasurementRecord } from '@/types'
import type { Bookmark, BookmarkViewState } from '@/api/bookmarks'
import type { ModelLoadRequest } from '@/stores/sceneStore'

// ==================== Store & State ====================

const sceneStore = useSceneStore()
const boreholeStore = useBoreholeStore()
const workspaceStore = useWorkspaceStore()
/** 统计模块占满中央区时隐藏并暂停后方场景绘制/拾取（保留 Canvas、相机与图层） */
const statsVisible = computed(() => workspaceStore.activeModule === 'stats')
const settlementStore = useSettlementStore()
const animationStore = useAnimationStore()
const statisticsStore = useStatisticsStore()
const sectionStore = useSectionStore()
const linkStore = useAnalysisLinkStore()
const virtualBoreholeStore = useVirtualBoreholeStore()
const analysisToolStore = useAnalysisToolStore()
const bookmarkStore = useBookmarkStore()
const workContextStore = useWorkContextStore()
// 本画布实例绑定的上下文：异步模型加载完成时若已切换上下文，结果必须丢弃
const mountedContextKey = workContextStore.contextKey
function isContextCurrent() {
    return workContextStore.contextKey === mountedContextKey
}
const route = useRoute()
const isProjectMode = computed(() => String(route.params.projectId) !== 'local')

const {
    layerVisible,

    showEdges,
    groupOpacity,
    stratumLayers,
    coordinateOrigin,
    verticalScale,
    toolState,
    measurements,
    lastMeasurementDistance,
    hoverLabelEnabled,
    hoverLabelContent,
    backgroundEnabled,
    gridVisible,
} = storeToRefs(sceneStore)
const { enabled: sectionEnabled, objectStates: sectionObjectStates, highlightedObjectCode: sectionHighlighted } = storeToRefs(sectionStore)
const { lineEditing: sectionLineEditing, line: sectionLine, picking: sectionPicking } = storeToRefs(sectionStore)

const containerRef = ref<HTMLDivElement>()
const canvasRef = ref<HTMLCanvasElement>()
const fileInputRef = ref<HTMLInputElement>()
const clipRange = ref({ min: -1000, max: 1000 })
const clipStep = ref(1)

/** 最近一条测距记录：视口左上角“工程坐标读数”面板直接消费 */
const lastMeasurement = computed<MeasurementRecord | null>(() =>
    measurements.value[measurements.value.length - 1] ?? null)

/** 端点工程坐标（只有解析到项目/版本/夹具原点时才显示） */
const lastMeasurementEngineering = computed(() => {
    const record = lastMeasurement.value
    if (!record?.startEngineering || !record.endEngineering) return null
    return { points: [record.startEngineering, record.endEngineering] }
})

/** 读数基准标签：论文截图据此说明坐标来自哪一份原点（正式界面不出现数据源名称） */
const measurementBasisLabel = computed(() => {
    switch (lastMeasurement.value?.basisSource) {
        case 'project': return '项目原点'
        case 'java': return '版本原点'
        case 'fixture': return '本地基准'
        default: return '场景局部坐标'
    }
})

/** 工程坐标读数统一保留两位小数（与式 5-2 的米制口径一致） */
function formatEngineeringValue(value: number) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// 剖切滑块操作的是场景局部坐标，标签换算回原始投影坐标显示：
// 世界X=东向偏移、世界Y=20倍夸张高程偏移、世界Z=负的北向偏移
const formatClipPosition = computed(() => {
    const value = toolState.value.clipHeight
    const origin = coordinateOrigin.value
    if (!origin) return value.toFixed(2)
    if (toolState.value.clipAxis === 'x') return (origin.x + value).toFixed(2)
    // 世界坐标 y 已是夸张后的高程,除回**当前生效**的竖向倍数才是真实高程
    if (toolState.value.clipAxis === 'y') return (origin.z + value / verticalScale.value).toFixed(2)
    return (origin.y - value).toFixed(2)
})

const rotateXAxisEnabled = ref(true)
const stratumExploded = ref(false)
const outlineEnabled = ref(false)
const boundingBoxEnabled = ref(false)
// 矿区边界/地层图例叠加层开关（图例默认展开，边界默认关，避免首屏遮挡）
const boundaryEnabled = ref(false)
const legendEnabled = ref(true)
const legendCollapsed = ref(false)
// 矿区边界数据缓存（项目模式从后端拉取一次）
const boundariesData = ref<BoundariesPayload | null>(null)
let boundaryOverlay: BoundaryOverlay | null = null
// 虚拟钻孔查询
const virtualBoreholeActive = ref(false)
const virtualBoreholeLoading = ref(false)
const virtualBoreholeResult = ref<VirtualBoreholeResult | null>(null)
let virtualMarker: THREE.Group | null = null
let virtualMarkerResources: Array<THREE.BufferGeometry | THREE.Material> = []
// 剖面工具（世界坐标拾取，投影坐标写入 store 供剖面图使用）
const sectionWorldA = ref<THREE.Vector3 | null>(null)
const sectionWorldB = ref<THREE.Vector3 | null>(null)
let sectionOverlay: THREE.Group | null = null
let sectionOverlayResources: Array<THREE.BufferGeometry | THREE.Material> = []
// 地层埋深等值线
const contourEnabled = ref(false)
const contourLoading = ref(false)
const contourLayerIndex = ref(0)
const contourData = ref<ContoursResponse | null>(null)
let contourOverlay: ContourOverlay | null = null
// 地层 LOD 动态切换
const lodEnabled = computed({ get: () => sceneStore.lodEnabled, set: value => { sceneStore.lodEnabled = value } })
let lodController: StratumLodController | null = null
// GeoTIFF 预处理底图
const basemapEnabled = ref(false)
const basemapOpacity = ref(0.8)
const basemapMeta = ref<BasemapMeta | null>(null)
let basemapOverlay: BasemapOverlay | null = null
const hoverLabel = ref({ visible: false, name: '', detail: '', x: 0, y: 0 })
/** P5-3a 悬停信息卡：结构化字段 + 跟随鼠标的避让坐标。 */
const hoverCard = ref<{
    visible: boolean
    name: string
    type: string
    coordinates: { x: number; y: number; z: number } | null
    /** 命中点场景世界坐标（P5-3b 正交/透视抽验用）。 */
    world: { x: number; y: number; z: number } | null
    top: number | null
    bottom: number | null
    thickness: number | null
    dz: number | null
    note: string
    x: number
    y: number
}>({
    visible: false, name: '', type: '', coordinates: null, world: null, top: null, bottom: null,
    thickness: null, dz: null, note: '', x: 0, y: 0,
})
/** 标量色带图例：由 ScalarColoringManager 在 applyStyles 后回填。 */
const scalarLegendInfo = ref<ScalarLegendInfo | null>(null)
/** 三维标签（钻孔名/层名），约 7 Hz 更新，受设置开关、距离与数量限制。 */
const sceneLabels = ref<SceneLabel[]>([])
const labelsSettings = computed(() => styles.preferences.labels ?? DEFAULT_SCENE_LABELS)
const legendSettings = computed(() => styles.preferences.scalarLegend ?? DEFAULT_SCALAR_LEGEND)
const viewportSettings = computed(() => styles.preferences.viewport ?? DEFAULT_VIEWPORT)
const animationSettings = computed(() => styles.preferences.animation ?? DEFAULT_ANIMATION)
const animationSpeed = computed(() => animationSettings.value.speed || 1)
const isOrthographicNow = computed(() => viewportSettings.value.projection === 'orthographic')
/** 视口 HUD 实时状态（比例尺/指北针/工程坐标轴），由 animate 节流更新。 */
const viewportHud = reactive({
    scale: {
        visible: true, barPx: 80, barMeters: 1000, label: '1000 m',
        metersPerPixel: 10, projection: 'perspective' as 'perspective' | 'orthographic', viewportHeight: 1,
    },
    compass: { visible: true, angleDeg: 0 },
    axes: {
        visible: true,
        gridCellM: 1000,
        items: [] as Array<{ key: 'X' | 'Y' | 'Z'; color: string; x: number; y: number; z: number }>,
        coords: null as { x: number; y: number; z: number } | null,
    },
})
const isDragOver = ref(false)
const dropError = ref('')
const isLoading = ref(false)
const loadingText = ref('')
const annotationInputRef = ref()
const annotationDraft = ref({ visible: false, index: 1, text: '', x: 0, y: 0, z: 0 })

const BOREHOLE_VERTICAL_SCALE = 20
const dropLoader = new DropLoader()

let sceneManager: SceneManager
let cameraManager: CameraManager
let rendererManager: RendererManager
let controlsManager: ControlsManager
let lightManager: LightManager
let modelManager: ModelManager
let layerManager: LayerManager
let highlightManager: HighlightManager
let selectionManager: SelectionManager
let settlementManager: SettlementFieldManager | null = null
let scalarColoringManager: ScalarColoringManager | null = null
const sceneLabelManager = new SceneLabelManager()
let labelUpdateAt = 0
let transparencyUpdateAt = 0
/** 最近一次标量着色作用的对象键（图例优先显示选中对象规则）。 */
let scalarLegendKey: string | null = null
/** 为 |dz| 标量按需加载沉陷场时防止重复请求。 */
let scalarSettlementLoading: Promise<boolean> | null = null
let sectionFillManager: SectionFillManager | null = null
let sectionLineManager: SectionLineManager | null = null
let axialCapManager: AxialCapManager | null = null
/** 已经构建进场景的剖面结果，防止同一次 result 被 watcher 重复重建 */
let lastBuiltSectionResult: SectionResult | null = null
let clipTool: ClipTool
let measureTool: MeasureTool
let annotationTool: AnnotationTool
let axisGizmoTool: AxisGizmoTool | null = null
let boundingBoxTool: BoundingBoxTool | null = null
// 远程控制桥(含 WS 中继客户端)的清理函数,随画布卸载
let disposeRemoteBridge: (() => void) | null = null
let stratumExplodeTool: StratumExplodeTool | null = null
let animFrameId: number
let resizeObserver: ResizeObserver
let isAnimating = false
let performanceWindowStarted = performance.now()
let performanceFrameCount = 0
// P5-3b：阶段播放 / 扫掠动画 / 视口 HUD 的 rAF 计时状态（只在此画布会话有效）
let lastAnimateNow = 0
let stagePlaybackAccum = 0
let sweepLastApplyAt = 0
let viewportHudAt = 0
let applyingSectionSweep = false
let viewportHudSignature = ''
let lastSweepAppliedLine = ''
/** 三维悬停当前锁定的剖面图层/里程（P6d/P6e 双向悬停） */
let sceneSectionHoverCode: string | null = null
let sceneSectionHoverS = false

/** P6e：从命中的三维对象反查版本内 objectCode（= A.code），对齐剖面对象 */
function sceneObjectCodeFromPick(obj: any, pick?: HoverPick): string | null {
    if (!obj) return null
    if (obj.userData?.type === 'section-fill') {
        const code = String(obj.userData.objectCode || '').trim().toUpperCase()
        return code || null
    }
    const candidates: any[] = [pick?.object, obj]
    if (obj.traverse) {
        obj.traverse((child: any) => {
            if (!candidates.includes(child)) candidates.push(child)
        })
    }
    for (const candidate of candidates) {
        const code = candidate?.userData?.objectCode
        if (code) return String(code).trim().toUpperCase()
    }
    return null
}

/** 场景对象 → 剖面对象编码（先 objectCode，再退层名/对象名匹配） */
function matchSectionObjectByScene(obj: any, pick?: HoverPick): string | null {
    const result = sectionStore.result
    if (!result || !obj) return null
    const code = sceneObjectCodeFromPick(obj, pick)
    if (code && result.objects.some(object => object.objectCode === code)) return code
    const layerName = String(obj.userData?.layerName || obj.userData?.name || '').trim()
    if (!layerName) return null
    const matched = result.objects.find(object =>
        object.objectCode === layerName || object.name === layerName
        || layerName.includes(object.name) || layerName.includes(object.objectCode))
    return matched ? matched.objectCode : null
}

function updateSceneSectionHover(obj: any, point: THREE.Vector3 | null | undefined, pick?: HoverPick) {
    if (linkStore.tool !== 'section' || !sectionStore.result) {
        if (sceneSectionHoverCode) {
            linkStore.hover(null, 'scene3d')
            sceneSectionHoverCode = null
        }
        if (sceneSectionHoverS) {
            linkStore.hoverSAt(null, 'scene3d')
            sceneSectionHoverS = false
        }
        return
    }
    if (!obj) {
        if (sceneSectionHoverCode) {
            linkStore.hover(null, 'scene3d')
            sceneSectionHoverCode = null
        }
        if (sceneSectionHoverS) {
            linkStore.hoverSAt(null, 'scene3d')
            sceneSectionHoverS = false
        }
        return
    }
    if (obj.userData?.type === 'section-fill') {
        const code = String(obj.userData.objectCode)
        if (code !== sceneSectionHoverCode) {
            linkStore.hover(code, 'scene3d')
            sceneSectionHoverCode = code
        }
        if (point && !sectionStore.stale) {
            const projected = worldPointToProject(point)
            const projection = projectPointToSection(sectionStore.result.a, sectionStore.result.b, {
                x: projected.x, y: projected.y,
            })
            linkStore.hoverSAt(projection.s, 'scene3d')
            sceneSectionHoverS = true
        } else if (sceneSectionHoverS) {
            linkStore.hoverSAt(null, 'scene3d')
            sceneSectionHoverS = false
        }
        return
    }
    // P6e：场景地层模型按 objectCode 与剖面图例/图中同层双向悬停；不伪造里程 s
    const code = matchSectionObjectByScene(obj, pick)
    if (code) {
        if (code !== sceneSectionHoverCode) {
            linkStore.hover(code, 'scene3d')
            sceneSectionHoverCode = code
        }
    } else if (sceneSectionHoverCode) {
        linkStore.hover(null, 'scene3d')
        sceneSectionHoverCode = null
    }
    if (sceneSectionHoverS) {
        linkStore.hoverSAt(null, 'scene3d')
        sceneSectionHoverS = false
    }
}

// ==================== P6e 沉陷共享 s（图表 ↔ 三维） ====================

let settlementCursorGroup: THREE.Group | null = null
let settlementCursorLine: THREE.Line | null = null
let settlementCursorMarker: THREE.Mesh | null = null
let settlementCursorResources: Array<THREE.BufferGeometry | THREE.Material> = []

function ensureSettlementCursor() {
    if (settlementCursorGroup || !sceneManager) return
    const group = new THREE.Group()
    group.name = '__settlement_cursor__'
    group.userData.overlayHelper = true
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
    const material = new THREE.LineBasicMaterial({
        color: 0xf2c46d, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false,
    })
    const line = new THREE.Line(geometry, material)
    line.renderOrder = 997
    line.frustumCulled = false
    line.visible = false
    group.add(line)
    const markerGeometry = new THREE.SphereGeometry(1, 16, 12)
    const markerMaterial = new THREE.MeshBasicMaterial({
        color: 0xf2c46d, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false,
    })
    const marker = new THREE.Mesh(markerGeometry, markerMaterial)
    marker.renderOrder = 1002
    marker.frustumCulled = false
    marker.visible = false
    group.add(marker)
    sceneManager.scene.add(group)
    settlementCursorGroup = group
    settlementCursorLine = line
    settlementCursorMarker = marker
    settlementCursorResources = [geometry, material, markerGeometry, markerMaterial]
}

function clearSettlementCursor() {
    if (settlementCursorGroup && sceneManager) sceneManager.scene.remove(settlementCursorGroup)
    settlementCursorGroup = null
    settlementCursorLine = null
    settlementCursorMarker = null
    for (const resource of settlementCursorResources) resource.dispose()
    settlementCursorResources = []
}

function settlementCursorRangeM() {
    const origin = coordinateOrigin.value
    const result = sectionStore.result
    if (result?.zRangeM?.length === 2) return result.zRangeM as [number, number]
    if (origin) return [origin.z - 80, origin.z + 320] as [number, number]
    return [0, 300] as [number, number]
}

/** 沉陷共享里程 s：图表/三维悬停共用的三维竖线标记（独立于勘探线工具游标） */
function updateSettlementCursor() {
    const s = settlementStore.hoverS
    const basis = resolveEngineeringBasis()
    if (!settlementStore.enabled || s == null || !basis || !sectionStore.line) {
        if (settlementCursorLine) settlementCursorLine.visible = false
        if (settlementCursorMarker) settlementCursorMarker.visible = false
        return
    }
    ensureSettlementCursor()
    if (!settlementCursorLine || !settlementCursorMarker) return
    const line = sectionStore.line
    const dx = line.b.x - line.a.x
    const dy = line.b.y - line.a.y
    const length = Math.hypot(dx, dy)
    if (length < 1e-6) return
    const clamped = Math.min(length, Math.max(0, s))
    const ux = dx / length
    const uy = dy / length
    const engX = line.a.x + ux * clamped
    const engY = line.a.y + uy * clamped
    const [zMin, zMax] = settlementCursorRangeM()
    const bottom = engineeringToWorld(
        { x: engX, y: engY, z: zMin },
        basis.origin,
        basis.rotationXEnabled,
    )
    const top = engineeringToWorld(
        { x: engX, y: engY, z: zMax },
        basis.origin,
        basis.rotationXEnabled,
    )
    const pos = settlementCursorLine.geometry.getAttribute('position') as THREE.BufferAttribute
    pos.setXYZ(0, bottom.x, bottom.y, bottom.z)
    pos.setXYZ(1, top.x, top.y, top.z)
    pos.needsUpdate = true
    settlementCursorLine.geometry.computeBoundingSphere()
    settlementCursorLine.visible = true
    settlementCursorMarker.position.set(
        (bottom.x + top.x) / 2, (bottom.y + top.y) / 2, (bottom.z + top.z) / 2,
    )
    const height = bottom.distanceTo(top)
    settlementCursorMarker.scale.setScalar(Math.max(8, height * 0.035))
    settlementCursorMarker.visible = true
}

/** 三维悬停地层时，把命中点投影到当前勘探线得到共享里程 s */
function updateSettlementHover(obj: any, point: THREE.Vector3 | null | undefined) {
    if (!settlementStore.enabled) {
        if (settlementStore.hoverOrigin === 'scene3d') settlementStore.setHoverS(null, 'scene3d')
        return
    }
    if (!obj || !point) {
        if (settlementStore.hoverOrigin === 'scene3d') settlementStore.setHoverS(null, 'scene3d')
        return
    }
    const type = String(obj.userData?.type || '')
    if (type !== 'stratum' && type !== 'section-fill') {
        if (settlementStore.hoverOrigin === 'scene3d') settlementStore.setHoverS(null, 'scene3d')
        return
    }
    const line = sectionStore.line
    const length = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y)
    if (length < 1e-6) return
    const projected = worldPointToProject(point)
    const projection = projectPointToSection(line.a, line.b, { x: projected.x, y: projected.y })
    settlementStore.setHoverS(Math.min(length, Math.max(0, projection.s)), 'scene3d')
}

// ==================== Animation ====================

/** 下一帧强制刷新三维标签（设置/加载变化时调用）。 */
function scheduleSceneLabels() {
    labelUpdateAt = 0
}

function updateSceneLabels(now: number) {
    if (!containerRef.value || !cameraManager || !modelManager) return
    if (!labelsSettings.value.enabled) {
        if (sceneLabels.value.length) sceneLabels.value = []
        return
    }
    // 标签不是每帧数据：约 7 Hz 足够跟手，也避免 182 孔时反复投影。
    if (now - labelUpdateAt < 140) return
    labelUpdateAt = now
    const rect = containerRef.value.getBoundingClientRect()
    sceneLabels.value = sceneLabelManager.collect(
        modelManager, cameraManager.camera, rect.width, rect.height, labelsSettings.value,
    )
}

// ==================== P5-3b：视图/投影/动画/叠加参照 ====================

/** 工程坐标轴到 Three 世界的方向（随 geoRoot 旋转开关切换）。 */
function engineeringWorldAxes() {
    const rotation = !sceneManager || sceneManager.isGeoRootRotationXEnabled()
    return {
        rotation,
        east: new THREE.Vector3(1, 0, 0),
        north: rotation ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0),
        up: rotation ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1),
    }
}

function formatScaleMeters(meters: number) {
    if (meters >= 1) return `${Math.round(meters)} m`
    return `${Number(meters.toFixed(3))} m`
}

/** 视口 HUD：比例尺（正交精确 / 透视目标平面）、指北针（工程 Y 为北）、工程坐标轴刻度。 */
function updateViewportHud(now: number) {
    if (!cameraManager || !controlsManager || !containerRef.value) return
    // 约 10 Hz 更新：视觉上跟手，同时避免每帧写 Vue 响应式对象。
    if (now - viewportHudAt < 80) return
    viewportHudAt = now
    const rect = containerRef.value.getBoundingClientRect()
    const height = Math.max(rect.height, 1)
    const camera = cameraManager.camera
    const target = controlsManager.controls.target
    const projection: 'perspective' | 'orthographic' = cameraManager.isOrthographic ? 'orthographic' : 'perspective'

    const forward = new THREE.Vector3()
    camera.getWorldDirection(forward)
    const depth = Math.max(1e-3, target.clone().sub(camera.position).dot(forward))
    const visibleHeight = cameraManager.getVisibleHeightAt(depth)
    const metersPerPixel = Math.max(1e-9, visibleHeight / height)
    const maxBarPx = Math.min(140, Math.max(64, rect.width * 0.16))
    const rawMeters = metersPerPixel * maxBarPx
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(rawMeters, 1e-9))))
    const ratio = rawMeters / pow
    const nice = ratio >= 5 ? 5 : ratio >= 2 ? 2 : 1
    let barMeters = nice * pow
    // 取整避免浮点尾巴（如 0.30000000000000004）
    barMeters = Number(barMeters.toPrecision(6))
    const barPx = Math.max(18, barMeters / metersPerPixel)

    const axesWorld = engineeringWorldAxes()
    const invQuat = camera.quaternion.clone().invert()
    const northCam = axesWorld.north.clone().applyQuaternion(invQuat)
    const angleDeg = Math.hypot(northCam.x, northCam.y) < 1e-4
        ? 0 : THREE.MathUtils.radToDeg(Math.atan2(northCam.x, northCam.y))
    const directionLabel = (dir: THREE.Vector3) => {
        const cam = dir.clone().applyQuaternion(invQuat)
        const planar = Math.hypot(cam.x, cam.y)
        if (planar < 0.08) return { x: 0, y: 0, z: cam.z }
        return { x: cam.x / planar, y: cam.y / planar, z: cam.z }
    }
    const xDir = directionLabel(axesWorld.east)
    const yDir = directionLabel(axesWorld.north)
    const zDir = directionLabel(axesWorld.up)
    const coords = target ? worldPointToProject(target) : null
    const settings = viewportSettings.value

    const next = {
        scale: {
            visible: settings.scaleBar,
            barPx: Math.round(barPx * 10) / 10,
            barMeters,
            label: formatScaleMeters(barMeters),
            metersPerPixel: Number(metersPerPixel.toPrecision(6)),
            projection,
            viewportHeight: height,
        },
        compass: {
            visible: settings.compass,
            angleDeg: Math.round(((angleDeg % 360) + 360) % 360 * 10) / 10,
        },
        axes: {
            visible: settings.axes,
            gridCellM: 1000,
            items: [
                { key: 'X' as const, color: '#ff6b6b', ...xDir },
                { key: 'Y' as const, color: '#6de08a', ...yDir },
                { key: 'Z' as const, color: '#66a3ff', ...zDir },
            ],
            coords: coords
                ? { x: coords.x, y: coords.y, z: coords.z }
                : null,
        },
    }
    const signature = JSON.stringify(next)
    if (signature === viewportHudSignature) return
    viewportHudSignature = signature
    viewportHud.scale = next.scale
    viewportHud.compass = next.compass
    viewportHud.axes = next.axes
}

/** 把当前投影模式同步到全部相机消费者（拾取/测距/标注/包围盒/LOD/视图立方体/剖面线）。 */
function applyProjectionMode(mode: 'perspective' | 'orthographic') {
    if (!cameraManager || !controlsManager || !sceneManager) return
    cameraManager.cancelAnimation()
    const target = controlsManager.controls.target.clone()
    const changed = cameraManager.setProjection(mode, target)
    if (!changed) return
    if (containerRef.value) {
        const { width, height } = containerRef.value.getBoundingClientRect()
        cameraManager.updateAspect(width, height)
    }
    controlsManager.setCamera(cameraManager.camera)
    controlsManager.controls.target.copy(target)
    selectionManager?.setCamera(cameraManager.camera)
    measureTool?.setCamera(cameraManager.camera)
    annotationTool?.setCamera(cameraManager.camera)
    boundingBoxTool?.setCamera(cameraManager.camera)
    lodController?.setCamera(cameraManager.camera)
    axisGizmoTool?.setMainCamera(cameraManager.camera)
    sectionLineManager?.setCamera(cameraManager.camera)
    controlsManager.controls.update()
    syncCameraInfo()
    scheduleSceneLabels()
    viewportHudAt = 0
}

type ViewPreset = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right'

/** 预设轴向视图：保留目标点与当前距离，可按设置启用平滑过渡。 */
function applyViewPreset(preset: ViewPreset) {
    if (!cameraManager || !controlsManager || !sceneManager) return
    const target = controlsManager.controls.target.clone()
    const current = cameraManager.camera.position.clone()
    const distance = Math.max(current.distanceTo(target), 10)
    const axes = engineeringWorldAxes()
    let dir: THREE.Vector3
    let up: THREE.Vector3
    switch (preset) {
        case 'top': dir = axes.up.clone(); up = axes.north.clone(); break
        case 'bottom': dir = axes.up.clone().negate(); up = axes.north.clone(); break
        case 'front': dir = axes.north.clone().negate(); up = axes.up.clone(); break
        case 'back': dir = axes.north.clone(); up = axes.up.clone(); break
        case 'left': dir = axes.east.clone().negate(); up = axes.up.clone(); break
        default: dir = axes.east.clone(); up = axes.up.clone(); break
    }
    const position = target.clone().addScaledVector(dir.normalize(), distance)
    const applyNow = () => {
        const camera = cameraManager.camera
        camera.position.copy(position)
        camera.up.copy(up)
        camera.lookAt(target)
        camera.updateMatrixWorld(true)
        controlsManager.controls.target.copy(target)
        controlsManager.controls.update()
        syncCameraInfo()
        scheduleSceneLabels()
        viewportHudAt = 0
    }
    const animate = animationSettings.value.viewTransition
    if (!animate) {
        cameraManager.cancelAnimation()
        applyNow()
        return
    }
    controlsManager.controls.enabled = false
    cameraManager.animateViewTo(position, target, up, 420, () => {
        controlsManager.controls.enabled = true
        applyNow()
    })
    viewportHudAt = 0
}

/** 沉陷阶段动画：0/3/6/12 月顺序循环；只改 stageIndex（GPU uniform），不重建几何。 */
function updateStagePlayback(dt: number) {
    if (!settlementStore.enabled || !settlementStore.playing || settlementStore.stages.length <= 1) {
        stagePlaybackAccum = 0
        return
    }
    const interval = 950 / animationSpeed.value
    stagePlaybackAccum += Math.min(dt, 120)
    if (stagePlaybackAccum < interval) return
    stagePlaybackAccum = 0
    const count = settlementStore.stages.length
    settlementStore.setStage((settlementStore.stageIndex + 1) % count)
}

/** 把扫掠当前值应用到裁剪平面或剖面线（只改平面/线，不重建几何）。 */
function applySweepValue(value: number) {
    const sweep = animationStore.sweep
    if (sweep.target === 'clip') {
        sceneStore.setClipHeight(value)
        return
    }
    if (sweep.target === 'section') {
        // P6c：扫掠目标线经同屏联动层写入（相对基准线平移 d，合并 150ms 调度）
        if (linkStore.baseLine) {
            applyingSectionSweep = true
            try {
                linkStore.setSweepOffset(value, 'sweep', false)
            } finally {
                applyingSectionSweep = false
            }
            const lineNow = sectionStore.line
            lastSweepAppliedLine = `${lineNow.a.x},${lineNow.a.y},${lineNow.b.x},${lineNow.b.y}`
            return
        }
        if (sweep.originalA && sweep.originalB) {
            const dx = sweep.originalB.x - sweep.originalA.x
            const dy = sweep.originalB.y - sweep.originalA.y
            const length = Math.hypot(dx, dy) || 1
            const nx = -dy / length
            const ny = dx / length
            const a = { x: sweep.originalA.x + nx * value, y: sweep.originalA.y + ny * value }
            const b = { x: sweep.originalB.x + nx * value, y: sweep.originalB.y + ny * value }
            lastSweepAppliedLine = `${a.x},${a.y},${b.x},${b.y}`
            applyingSectionSweep = true
            try {
                sectionStore.updateLine(a, b, false)
            } finally {
                applyingSectionSweep = false
            }
        }
    }
}

/** 剖面/剖切扫掠推进（rAF 内节流；到达终点自动暂停）。 */
function updateSweepAnimation(now: number) {
    const sweep = animationStore.sweep
    if (!sweep.playing || !sweep.target) return
    const active = sweep.target === 'clip'
        ? toolState.value.clipEnabled
        : analysisToolStore.enabledState.section && !toolState.value.clipEnabled
    if (!active) {
        animationStore.setPlaying(false)
        return
    }
    const baseMs = sweep.target === 'clip' ? 70 : 120
    const interval = Math.max(40, baseMs / animationSpeed.value)
    if (now - sweepLastApplyAt < interval) return
    sweepLastApplyAt = now
    const direction = sweep.end >= sweep.start ? 1 : -1
    let next = sweep.current + direction * sweep.step
    const finished = direction > 0 ? next >= sweep.end - 1e-9 : next <= sweep.end + 1e-9
    if (finished) next = sweep.end
    sweep.current = next
    sweep.steps += 1
    sweep.lastStepAt = now
    applySweepValue(next)
    if (finished) animationStore.setPlaying(false)
}

/** 复位扫掠：clip 回到起始位置；section 恢复原始 A—B 剖面线。 */
function resetSweepToOrigin() {
    const sweep = animationStore.sweep
    animationStore.setPlaying(false)
    if (sweep.target === 'clip') {
        sweep.current = sweep.resetValue
        sceneStore.setClipHeight(sweep.resetValue)
    } else if (sweep.target === 'section' && sweep.originalA && sweep.originalB) {
        sweep.current = 0
        applyingSectionSweep = true
        try {
            sectionStore.updateLine({ ...sweep.originalA }, { ...sweep.originalB }, true)
        } finally {
            applyingSectionSweep = false
        }
    }
}

/** 根据模型包围盒与当前剖面线计算垂直剖面线的扫掠默认范围（工程米）。 */
function configureSectionSweepDefaults() {
    const line = sectionStore.line
    const originalA = { x: line.a.x, y: line.a.y }
    const originalB = { x: line.b.x, y: line.b.y }
    const dx = originalB.x - originalA.x
    const dy = originalB.y - originalA.y
    const length = Math.hypot(dx, dy) || 1
    const nx = -dy / length
    const ny = dx / length
    const midX = (originalA.x + originalB.x) / 2
    const midY = (originalA.y + originalB.y) / 2
    let minOffset = -2000
    let maxOffset = 2000
    const origin = coordinateOrigin.value
    if (origin && modelManager) {
        const box = new THREE.Box3()
        for (const model of modelManager.getAllModels()) box.expandByObject(model.object)
        if (!box.isEmpty()) {
            const rotation = sceneManager.isGeoRootRotationXEnabled()
            let mn = Infinity
            let mx = -Infinity
            for (const x of [box.min.x, box.max.x]) {
                for (const y of [box.min.y, box.max.y]) {
                    for (const z of [box.min.z, box.max.z]) {
                        const eng = worldToEngineering(new THREE.Vector3(x, y, z), origin, rotation)
                        const offset = (eng.x - midX) * nx + (eng.y - midY) * ny
                        mn = Math.min(mn, offset)
                        mx = Math.max(mx, offset)
                    }
                }
            }
            if (Number.isFinite(mn) && Number.isFinite(mx)) {
                minOffset = Math.floor((Math.min(mn, 0) - 100) / 100) * 100
                maxOffset = Math.ceil((Math.max(mx, 0) + 100) / 100) * 100
            }
        }
    }
    const span = Math.max(200, maxOffset - minOffset)
    animationStore.configureSection({
        start: minOffset,
        end: maxOffset,
        step: Math.max(1, Number((span / 60).toFixed(2))),
        originalA,
        originalB,
    })
}

/** 把当前帧导出为 PNG（P5-3b 单帧钩子；P6 帧序列逐帧复用）。 */
function captureSweepFrame(): string | null {
    return captureImage()
}

// ==================== P6f 帧导出同步 ====================
// 导出时暂停时钟，按目标逐帧等待“填充/封口/阶段 + 渲染”实际完成再捕获，
// 不再使用固定 sleep；超时标失败且不补旧帧；同会话恢复位置/游标/播放状态，切版本丢弃恢复。

let frameExportActive = false
let frameExportAbort: AbortController | null = null
let frameExportContextKey = ''
let frameCanvasDisposed = false
const FRAME_EXPORT_DEFAULT_TIMEOUT_MS = 15000

function makeFrameExportError(code: string, message: string) {
    const error = new Error(message) as Error & { code: string }
    error.name = 'FrameExportError'
    error.code = code
    return error
}

function waitExportDelay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(makeFrameExportError('CANCELLED', '帧导出已取消'))
            return
        }
        const onAbort = () => {
            clearTimeout(timer)
            reject(makeFrameExportError('CANCELLED', '帧导出已取消'))
        }
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
        }, Math.max(0, ms))
        signal.addEventListener('abort', onAbort, { once: true })
    })
}

async function waitFrameExportCondition(
    condition: () => boolean,
    options: { timeoutMs: number; signal: AbortSignal; label: string },
): Promise<void> {
    const startedAt = performance.now()
    while (true) {
        if (options.signal.aborted) throw makeFrameExportError('CANCELLED', '帧导出已取消')
        let ok = false
        try { ok = Boolean(condition()) } catch { ok = false }
        if (ok) return
        if (performance.now() - startedAt >= options.timeoutMs) {
            throw makeFrameExportError(
                'FRAME_TIMEOUT',
                `${options.label} 等待超时（${Math.round(options.timeoutMs)} ms）`,
            )
        }
        await waitExportDelay(16, options.signal)
    }
}

/** 等待 Vue 状态刷新与浏览器绘制帧，并显式提交一次最新场景渲染。 */
async function waitFramePainted(signal: AbortSignal): Promise<void> {
    await nextTick()
    if (signal.aborted) throw makeFrameExportError('CANCELLED', '帧导出已取消')
    await new Promise<void>((resolve, reject) => {
        let left = 2
        const step = () => {
            if (signal.aborted) {
                reject(makeFrameExportError('CANCELLED', '帧导出已取消'))
                return
            }
            left -= 1
            if (left <= 0) resolve()
            else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    })
    if (rendererManager && sceneManager && cameraManager) {
        rendererManager.render(sceneManager.scene, cameraManager.camera)
    }
    await nextTick()
    if (signal.aborted) throw makeFrameExportError('CANCELLED', '帧导出已取消')
}

/** 等待两帧 rAF，确保状态/uniform 已进入下一次渲染。 */
function waitRenderFrames(count = 2): Promise<void> {
    return new Promise(resolve => {
        let left = Math.max(1, count)
        const step = () => {
            left -= 1
            if (left <= 0) resolve()
            else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    })
}

const sleepMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function nextFrameRecord(
    index: number,
    dataUrl: string,
    file: string,
    hash: string,
    time: number,
    timeUnit: 'months' | 'ms',
    label: string,
    params: Record<string, unknown>,
    capturedAt: string,
    snapshotKey = '',
): FrameSequenceFrame {
    return {
        frameIndex: index,
        time,
        timeUnit,
        label,
        file,
        width: canvasRef.value?.width ?? 0,
        height: canvasRef.value?.height ?? 0,
        sha256: hash,
        params,
        snapshotKey,
        status: 'ok',
        capturedAt,
    }
}

function failedFrameRecord(
    index: number,
    time: number,
    timeUnit: 'months' | 'ms',
    label: string,
    params: Record<string, unknown>,
    error: string,
    snapshotKey = '',
): FrameSequenceFrame {
    return {
        frameIndex: index,
        time,
        timeUnit,
        label,
        file: '',
        width: 0,
        height: 0,
        sha256: '',
        params,
        snapshotKey,
        status: 'failed',
        error,
        capturedAt: new Date().toISOString(),
    }
}

function frameLinesMatch(
    result: { a: { x: number; y: number }; b: { x: number; y: number }; corridorHalfWidthM: number } | null,
    target: { a: { x: number; y: number }; b: { x: number; y: number }; corridorHalfWidthM: number },
) {
    if (!result) return false
    const tol = 1e-4
    return Math.abs(result.a.x - target.a.x) <= tol
        && Math.abs(result.a.y - target.a.y) <= tol
        && Math.abs(result.b.x - target.b.x) <= tol
        && Math.abs(result.b.y - target.b.y) <= tol
        && Math.abs(result.corridorHalfWidthM - target.corridorHalfWidthM) <= 1e-6
}

function clipTargetMatches(value: number) {
    if (!clipTool || !toolState.value.clipEnabled) return false
    if (Math.abs(clipTool.getHeight() - value) > 1e-6) return false
    const scope = currentClipScope()
    const applied = sceneStore.clipApplied
    if (!applied || sceneStore.clipPending) return false
    if (applied.axis !== scope.axis || applied.keepLower !== toolState.value.clipKeepLower) return false
    if (Math.abs(applied.worldPosition - value) > 1e-6) return false
    if (applied.capEnabled !== scope.capEnabled) return false
    if (applied.visibilitySignature !== scope.visibilitySignature) return false
    if (applied.originSignature !== scope.originSignature) return false
    if (Math.abs(applied.verticalScale - scope.verticalScale) > 1e-9) return false
    if (scope.capEnabled) {
        if (!applied.built || !applied.layerCount) return false
        const stats = axialCapManager?.getStats()
        if (!stats || !stats.built || stats.buildId !== applied.buildId) return false
    }
    return true
}

function settlementStageMatches(stageIndex: number) {
    if (!settlementStore.enabled || !settlementManager) return false
    if (settlementStore.stageIndex !== stageIndex) return false
    if (settlementManager.stageIndex !== stageIndex) return false
    if (settlementManager.boundLayers < 1) return false
    return true
}

/**
 * P6f 帧序列导出：只输出当前 SceneCanvas；暂停时钟，逐步等待目标序号对应的
 * 填充/封口/阶段与渲染完成再捕获（替换固定 sleep），并记录每帧实际参数、快照键、
 * 时间与文件哈希。超时标失败、不补旧帧；成功/失败/取消都在同会话恢复导出前的
 * 位置、游标与播放状态；切版本/卸载丢弃恢复动作。
 */
async function exportAnimationFrames(rawOptions: Record<string, unknown> = {}) {
    const options = rawOptions as FrameSequenceOptions
    if (options.dryRun) {
        return { supported: true, modes: ['settlement', 'sweep'], note: 'dryRun：不执行帧导出' }
    }
    if (frameExportActive) {
        return { supported: false, error: '已有帧序列导出在进行中，拒绝并发导出' }
    }
    const sweep = animationStore.sweep
    const requested = options.mode === 'settlement' || options.mode === 'sweep' ? options.mode : 'auto'
    let mode: 'settlement' | 'sweep'
    if (requested === 'settlement') mode = 'settlement'
    else if (requested === 'sweep') mode = 'sweep'
    else if (sweep.target) mode = 'sweep'
    else if (settlementStore.enabled && settlementStore.stages.length > 1) mode = 'settlement'
    else return { supported: false, error: '当前没有可导出的扫掠或沉陷阶段动画（请先开启工具）' }

    if (mode === 'settlement') {
        if (!settlementStore.enabled || settlementStore.stages.length < 2) {
            return { supported: false, error: '沉陷对比未启用或阶段不足，无法导出阶段帧序列' }
        }
    } else {
        if (!sweep.target) return { supported: false, error: '当前未初始化扫掠动画' }
        const active = sweep.target === 'clip'
            ? toolState.value.clipEnabled
            : analysisToolStore.enabledState.section && !toolState.value.clipEnabled
        if (!active) return { supported: false, error: '扫掠对应工具未开启，无法导出帧序列' }
        if (!Number.isFinite(sweep.start) || !Number.isFinite(sweep.end)
            || Math.abs(sweep.end - sweep.start) < 1e-9) {
            return { supported: false, error: '扫掠起止区间为空，无法导出帧序列' }
        }
    }

    const versionId = String(workContextStore.versionId || route.query.version || '')
    const projectId = String(workContextStore.projectId || route.params.projectId || '')
    const prefix = options.prefix && String(options.prefix).trim()
        ? String(options.prefix).trim()
        : buildSequencePrefix(mode, versionId)
    const shouldDownload = options.download !== false
    const rawTimeout = Number(options.frameTimeoutMs)
    const frameTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.max(50, rawTimeout)
        : FRAME_EXPORT_DEFAULT_TIMEOUT_MS
    const frames: FrameSequenceFrame[] = []
    const pendingDownloads: Array<{ dataUrl: string; file: string }> = []
    const controller = new AbortController()
    const signal = controller.signal
    frameExportActive = true
    frameExportAbort = controller
    frameExportContextKey = workContextStore.contextKey
    let status: 'ok' | 'failed' | 'cancelled' = 'ok'
    let failedFrameIndex: number | null = null
    let exportError = ''
    let restored: Record<string, unknown> | null = null
    let restoreAllowed = false
    const resultTarget = mode === 'settlement' ? 'settlement-stage' : String(sweep.target)
    let prevSweepCurrent = sweep.current
    let prevSweepPlaying = sweep.playing
    let prevSweepSteps = sweep.steps
    let prevCursorS = linkStore.cursorS
    let settlementPrev = { stageIndex: 0, playing: false, baseline: false }

    const captureOne = async (
        index: number,
        time: number,
        timeUnit: 'months' | 'ms',
        label: string,
        params: Record<string, unknown>,
        tag: string,
        snapshotKey: string,
    ) => {
        const dataUrl = captureSweepFrame()
        if (!dataUrl) throw makeFrameExportError('FRAME_FAILED', 'captureFrame 返回空帧（画布尚未就绪）')
        const hash = await sha256Hex(dataUrl)
        const file = `${prefix}_f${String(index).padStart(3, '0')}_${tag}.png`
        const record = nextFrameRecord(
            index, dataUrl, file, hash, time, timeUnit, label, params,
            new Date().toISOString(), snapshotKey,
        )
        frames.push(record)
        pendingDownloads.push({ dataUrl, file })
        return record
    }

    const recordFailure = (
        index: number,
        time: number,
        timeUnit: 'months' | 'ms',
        label: string,
        params: Record<string, unknown>,
        snapshotKey: string,
        err: unknown,
    ) => {
        const message = err instanceof Error ? err.message : String(err)
        const cancelled = Boolean(err && (err as { code?: string }).code === 'CANCELLED')
        status = cancelled ? 'cancelled' : 'failed'
        exportError = cancelled ? '帧导出已取消（上下文切换或离开页面）' : message
        failedFrameIndex = index
        frames.push(failedFrameRecord(index, time, timeUnit, label, params, message, snapshotKey))
    }

    try {
        if (mode === 'settlement') {
            const target = settlementStore
            settlementPrev = {
                stageIndex: target.stageIndex,
                playing: target.playing,
                baseline: target.baselineCompare,
            }
            prevCursorS = linkStore.cursorS
            target.setPlaying(false)
            const stages = [...target.stages].sort((a, b) => a.index - b.index)
            for (let i = 0; i < stages.length; i += 1) {
                const stage = stages[i]
                const label = `t=${stage.months}月`
                const snapshotKey = `settlement|${target.activeFieldId ?? ''}|${target.dataSha256 ?? ''}|stage:${stage.index}`
                const baseParams: Record<string, unknown> = {
                    stageIndex: stage.index,
                    months: stage.months,
                    stageLabel: stage.label,
                    maxSubsidenceM: stage.maxSubsidenceM,
                    exaggeration: target.exaggeration,
                    colorMode: target.colorMode,
                    baselineCompare: target.baselineCompare,
                    fieldId: target.activeFieldId,
                    dataSha256: target.dataSha256,
                    boundLayers: target.boundLayers,
                    declaration: target.declaration,
                }
                try {
                    target.setStage(stage.index)
                    await waitFrameExportCondition(
                        () => settlementStageMatches(stage.index),
                        { timeoutMs: frameTimeoutMs, signal, label: `沉陷阶段 ${stage.index}` },
                    )
                    await waitFramePainted(signal)
                    const params = {
                        ...baseParams,
                        appliedStageIndex: settlementManager?.stageIndex ?? null,
                        boundLayers: target.boundLayers,
                        boundVertices: target.boundVertices,
                        snapshotKey,
                    }
                    await captureOne(
                        i, stage.months, 'months', label, params,
                        `t${String(stage.months).padStart(2, '0')}m`, snapshotKey,
                    )
                } catch (err) {
                    recordFailure(
                        i, stage.months, 'months', label,
                        {
                            ...baseParams,
                            appliedStageIndex: settlementManager?.stageIndex ?? null,
                            boundLayers: target.boundLayers,
                            snapshotKey,
                        },
                        snapshotKey, err,
                    )
                    break
                }
            }
        } else {
            const start = sweep.start
            const end = sweep.end
            const span = end - start
            const maxFrames = Math.min(24, Math.max(2, Math.round(Number(options.maxFrames) || 12)))
            const rawSteps = sweep.step > 0 ? Math.floor(Math.abs(span) / sweep.step + 1e-9) + 1 : maxFrames
            const frameCount = Math.min(maxFrames, Math.max(2, rawSteps))
            let values: number[]
            if (frameCount >= rawSteps && rawSteps >= 2) {
                values = Array.from({ length: rawSteps }, (_, i) => start + Math.sign(span) * sweep.step * i)
                values[values.length - 1] = end
            } else {
                values = Array.from({ length: frameCount }, (_, i) =>
                    i === frameCount - 1 ? end : start + span * (i / (frameCount - 1)))
            }
            prevSweepCurrent = sweep.current
            prevSweepPlaying = sweep.playing
            prevSweepSteps = sweep.steps
            prevCursorS = linkStore.cursorS
            animationStore.setPlaying(false)
            const startedAt = performance.now()
            for (let i = 0; i < values.length; i += 1) {
                const value = values[i]
                const axis = toolState.value.clipAxis
                const label = sweep.target === 'clip'
                    ? `clip ${axis.toUpperCase()}=${value.toFixed(2)}`
                    : `section offset=${value.toFixed(2)}m`
                const baseParams: Record<string, unknown> = {
                    target: sweep.target,
                    value,
                    start,
                    end,
                    step: sweep.step,
                    frameValueIndex: i,
                    playing: false,
                }
                let snapshotKey = ''
                try {
                    sweep.current = value
                    applySweepValue(value)
                    let params: Record<string, unknown> = { ...baseParams }
                    if (sweep.target === 'clip') {
                        await waitFrameExportCondition(
                            () => clipTargetMatches(value),
                            { timeoutMs: frameTimeoutMs, signal, label: `剖切封口 ${value.toFixed(2)}` },
                        )
                        await waitFramePainted(signal)
                        const applied = sceneStore.clipApplied
                        const stats = axialCapManager?.getStats() ?? null
                        snapshotKey = `clip|${axis}|${toolState.value.clipKeepLower ? 1 : 0}|${value.toFixed(6)}`
                            + `|build:${applied?.buildId ?? 0}|vis:${applied?.visibilitySignature ?? ''}`
                        params = {
                            ...baseParams,
                            axis,
                            engineeringValue: clipPositionLabelForExport(value, axis),
                            keepLower: toolState.value.clipKeepLower,
                            clipEnabled: toolState.value.clipEnabled,
                            worldPosition: applied?.worldPosition ?? value,
                            engPosition: applied?.engPosition ?? null,
                            buildId: applied?.buildId ?? null,
                            built: applied?.built ?? false,
                            layerCount: applied?.layerCount ?? null,
                            loopCount: applied?.loopCount ?? null,
                            triangleCount: applied?.triangleCount ?? null,
                            capEnabled: applied?.capEnabled ?? null,
                            capBuildId: stats?.buildId ?? null,
                            visibilitySignature: applied?.visibilitySignature ?? '',
                            originSignature: applied?.originSignature ?? '',
                            verticalScale: applied?.verticalScale ?? null,
                            snapshotKey,
                        }
                    } else {
                        const epochAtStart = sectionStore.sessionEpoch
                        const desiredLine = {
                            a: { ...sectionStore.line.a },
                            b: { ...sectionStore.line.b },
                            corridorHalfWidthM: sectionStore.line.corridorHalfWidthM,
                        }
                        const targetSeq = sectionStore.targetSeq
                        const baseLineActive = Boolean(linkStore.baseLine)
                        await waitFrameExportCondition(
                            () => {
                                if (sectionStore.sessionEpoch !== epochAtStart) return false
                                if (!frameLinesMatch(sectionStore.result, desiredLine)) return false
                                if (sectionStore.stale) return false
                                if (baseLineActive && (!linkStore.applied || linkStore.applied.seq < targetSeq)) return false
                                if (sectionEnabled.value) {
                                    if (!sectionFillManager?.built) return false
                                    if (lastBuiltSectionResult !== sectionStore.result) return false
                                }
                                return true
                            },
                            { timeoutMs: frameTimeoutMs, signal, label: `剖面填充 ${value.toFixed(2)}m` },
                        )
                        await waitFramePainted(signal)
                        const result = sectionStore.result
                        const fillStats = sectionFillManager?.getStats() ?? null
                        snapshotKey = sectionStore.ringSnapshotKey || linkStore.applied?.snapshotKey || ''
                        params = {
                            ...baseParams,
                            offsetM: value,
                            originalA: sweep.originalA ? { ...sweep.originalA } : null,
                            originalB: sweep.originalB ? { ...sweep.originalB } : null,
                            line: { a: { ...sectionStore.line.a }, b: { ...sectionStore.line.b } },
                            resultLine: result ? { a: { ...result.a }, b: { ...result.b } } : null,
                            targetSeq,
                            appliedSeq: linkStore.applied?.seq ?? null,
                            ringSnapshotKey: sectionStore.ringSnapshotKey,
                            corridorSnapshotKey: sectionStore.corridorSnapshotKey,
                            pairedSnapshotKey: sectionStore.pairedSnapshotKey,
                            modelVersionId: result?.modelVersionId ?? null,
                            algorithmVersion: result?.algorithmVersion ?? null,
                            objectCount: result?.objectCount ?? result?.objects.length ?? 0,
                            ringCount: result?.ringCount ?? 0,
                            netAreaM2: result?.netAreaM2 ?? null,
                            fillBuilt: Boolean(sectionFillManager?.built),
                            fillTriangles: fillStats?.triangleCount ?? null,
                            sectionStale: sectionStore.stale,
                            sessionEpoch: sectionStore.sessionEpoch,
                            snapshotKey,
                        }
                    }
                    const elapsed = Math.round(performance.now() - startedAt)
                    await captureOne(
                        i, elapsed, 'ms', label, params,
                        `f${String(i).padStart(2, '0')}`, snapshotKey,
                    )
                } catch (err) {
                    const elapsed = Math.round(performance.now() - startedAt)
                    recordFailure(
                        i, elapsed, 'ms', label,
                        {
                            ...baseParams,
                            ...(sweep.target === 'clip' ? { axis } : {}),
                            snapshotKey,
                        },
                        snapshotKey, err,
                    )
                    break
                }
            }
        }
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        status = err && (err as { code?: string }).code === 'CANCELLED' ? 'cancelled' : 'failed'
        exportError = message
    } finally {
        // 先停时钟；位置/游标/播放状态在下载结束后、返回前恢复，保证调用方在 Promise
        // 落定时看到的就是导出前状态（失败/取消同样恢复；切版本/卸载则丢弃）。
        frameExportActive = false
        if (frameExportAbort === controller) frameExportAbort = null
        restoreAllowed = !frameCanvasDisposed
            && frameExportContextKey === workContextStore.contextKey
            && isContextCurrent()
    }

    const okFrames = frames.filter(frame => frame.status === 'ok')
    const downloaded = shouldDownload && status === 'ok'
    if (downloaded) {
        for (const item of pendingDownloads) {
            downloadDataUrl(item.dataUrl, item.file)
            await sleepMs(140)
        }
    }

    if (mode === 'settlement') {
        const target = settlementStore
        if (restoreAllowed) {
            target.setBaselineCompare(settlementPrev.baseline)
            target.setStage(settlementPrev.stageIndex)
            if (settlementPrev.playing && target.canEnable) target.setPlaying(true)
            try { (linkStore as any).cursorS = prevCursorS } catch { /* ignore */ }
            restored = {
                applied: true,
                stageIndex: target.stageIndex,
                playing: target.playing,
                baselineCompare: target.baselineCompare,
                cursorS: linkStore.cursorS,
                reason: 'restored',
            }
        } else {
            restored = { applied: false, discarded: true, reason: 'context-changed-or-unmounted' }
        }
    } else if (restoreAllowed) {
        sweep.current = prevSweepCurrent
        applySweepValue(prevSweepCurrent)
        if (sweep.target === 'section') sweep.current = prevSweepCurrent
        sweep.steps = prevSweepSteps
        try { (linkStore as any).cursorS = prevCursorS } catch { /* ignore */ }
        if (prevSweepPlaying) animationStore.setPlaying(true)
        restored = {
            applied: true,
            position: sweep.current,
            cursorS: linkStore.cursorS,
            playing: sweep.playing,
            reason: 'restored',
        }
    } else {
        restored = { applied: false, discarded: true, reason: 'context-changed-or-unmounted' }
    }

    const manifest = buildFrameSequenceManifest({
        mode,
        target: resultTarget,
        projectId,
        versionId,
        prefix,
        frames,
        status,
        failedFrameIndex,
        error: exportError || undefined,
        frameTimeoutMs,
        restored,
        note: mode === 'settlement'
            ? '沉陷阶段动画 0/3/6/12 月（模拟数据 · 非实测）；逐帧等待 GPU 阶段与渲染完成后捕获，超时标失败不补旧帧。'
            : `扫掠动画帧序列（${resultTarget}）；逐帧等待目标填充/封口与渲染完成后捕获，超时标失败不补旧帧；已恢复导出前状态。`,
    })
    if (downloaded) {
        downloadJson(manifest, `${prefix}_manifest.json`)
    }
    const common = {
        mode,
        manifest,
        frameCount: frames.length,
        okFrameCount: okFrames.length,
        status,
        failedFrameIndex,
        restored,
        files: okFrames.map(frame => frame.file).concat(downloaded ? [`${prefix}_manifest.json`] : []),
        downloaded,
    }
    if (status !== 'ok') {
        return {
            ...common,
            supported: false,
            error: exportError || '帧序列导出失败',
            cancelled: status === 'cancelled',
        }
    }
    return {
        ...common,
        supported: true,
        ...(mode === 'sweep' ? { target: resultTarget } : {}),
    }
}

/** 导出帧 params 用：场景裁剪值换算工程坐标显示（与 ClipPanel 一致）。 */
function clipPositionLabelForExport(world: number, axis: string): number | string {
    const origin = coordinateOrigin.value
    if (!origin) return world
    if (axis === 'x') return origin.x + world
    if (axis === 'y') return origin.z + world / (verticalScale.value || 1)
    return origin.y - world
}

function animate() {
    if (!isAnimating) return
    animFrameId = requestAnimationFrame(animate)
    controlsManager.update()
    annotationTool?.update()
    boundingBoxTool?.update()
    measureTool?.update()
    lightManager.updateFromCamera(cameraManager.camera)
    rendererManager.render(sceneManager.scene, cameraManager.camera)
    axisGizmoTool?.render()
    performanceFrameCount += 1
    const now = performance.now()
    const dt = lastAnimateNow ? now - lastAnimateNow : 16
    lastAnimateNow = now
    if (!frameExportActive) {
        updateStagePlayback(dt)
        updateSweepAnimation(now)
    }
    updateViewportHud(now)
    updateSceneLabels(now)
    // 半透明层序按相机距离重排；250 ms 一次，用户旋转时也跟得上。
    if (now - transparencyUpdateAt >= 250) {
        transparencyUpdateAt = now
        scalarColoringManager?.updateTransparencyOrder(cameraManager.camera)
    }
    const elapsed = now - performanceWindowStarted
    if (elapsed >= 500) {
        workspaceStore.updatePerformance({
            fps: Math.round(performanceFrameCount * 1000 / elapsed),
            calls: rendererManager.renderer.info.render.calls,
            triangles: rendererManager.renderer.info.render.triangles,
            geometries: rendererManager.renderer.info.memory.geometries,
            textures: rendererManager.renderer.info.memory.textures,
        })
        performanceWindowStarted = now
        performanceFrameCount = 0
    }
}

function startAnimate() {
    if (isAnimating) return
    isAnimating = true
    performanceWindowStarted = performance.now()
    performanceFrameCount = 0
    animate()
}

function stopAnimate() {
    if (!isAnimating) return
    isAnimating = false
    cancelAnimationFrame(animFrameId)
}

/** 统计视图占满中央区时暂停 rAF 绘制、控制器与拾取；退出后恢复尺寸与渲染。 */
function applyStatsPause() {
    if (!rendererManager || !controlsManager) return
    if (statsVisible.value) {
        stopAnimate()
        controlsManager.controls.enabled = false
        // 关闭点击与悬停拾取（SceneCanvas 隐藏后也不能残留已选/悬停或响应拾取）；
        // silent=true 保留会话选中层/锁定与读数，切回分析时原样恢复。
        selectionManager?.setEnabled(false, true)
        selectionManager?.setHoverEnabled(false)
        hideHoverLabel()
        workspaceStore.setCursorCoordinate(null)
        return
    }
    controlsManager.controls.enabled = true
    selectionManager?.setEnabled(!(toolState.value.measureEnabled || toolState.value.annotationEnabled || sectionStore.picking))
    if (hoverLabelEnabled.value) selectionManager?.setHoverEnabled(true)
    startAnimate()
    void nextTick(() => {
        if (!containerRef.value || statsVisible.value) return
        const { width, height } = containerRef.value.getBoundingClientRect()
        if (width > 1 && height > 1) {
            rendererManager?.resize(width, height)
            cameraManager?.updateAspect(width, height)
        }
    })
}

// ==================== Model Loading ====================

const resources = useResourceStore()
const styles = useVisualPreferencesStore()
let disconnect: (() => void) | undefined
let axialPlane: THREE.Plane | undefined

/** 只读取受当前版本授权的 GLB。合并浏览使用八个原始表面，不引入额外坐标变换。 */
async function downloadModel(model: ModelItem, signal: AbortSignal): Promise<THREE.Group> {
    signal.throwIfAborted()
    const meta = model.metadata!
    if (meta.combined) {
        const group = new THREE.Group()
        group.userData = { id: model.id, type: model.type, name: model.name, modelData: model }
        try {
            for (const part of meta.parts as ModelItem[]) {
                const child = await downloadModel(part, signal)
                child.traverse(obj => {
                    if (obj instanceof THREE.Mesh) obj.name = part.metadata!.code
                    obj.userData.modelId = model.id
                })
                group.add(child)
            }
            return group
        } catch (error) {
            new ResourceTracker().releaseObject(group)
            throw error
        }
    }
    if (model.javaAsset) {
        const { assetId, versionId, variant } = model.javaAsset
        const bytes = await fetchJavaAssetFile(assetId, versionId, variant, signal)
        return new StratumModelLoader().loadFromArrayBuffer(bytes, model)
    }
    if (!meta.auxiliaryId) throw new Error('当前版本缺少资产引用')
    const bytes = await fetchAuxiliary(model.version, meta.auxiliaryId, signal)
    const { scene } = await new GLTFLoader().parseAsync(bytes, '')
    // P3 配准已在 mesh 节点矩阵，父节点只施加显示倍率。
    scene.scale.z = coordinateOrigin.value?.verticalScale ?? 20
    scene.userData = { id: model.id, type: model.type, name: model.name, modelData: model }
    return scene
}

function scalarContext() {
    const layerDz = settlementManager?.loaded
        ? settlementManager.layerMaxDzAt(settlementStore.stageIndex) : null
    return {
        verticalScale: verticalScale.value,
        origin: coordinateOrigin.value,
        surfaceZ: null,
        settlementLayerDz: layerDz,
        settlementStageMaxDz: settlementManager?.loaded
            ? settlementManager.stageMaxDzAt(settlementStore.stageIndex)
            : settlementStore.maxSubsidenceM,
        settlementActive: settlementStore.enabled,
        opacityActive: usesOpacityMapping(styles.preferences.opacityMapping),
    }
}

function styleModel(object: THREE.Object3D, type: string, id: string) {
    const key = object.userData.resourceKey
    if (!key) return
    const kind = (type === 'workingface' ? 'workingFace' : type) as Kind
    const value = resolveStyle(styles.preferences.representation, kind, key)
    const layer = type as ModelItem['type']
    // 书签原有图层透明度/边缘仍作用于当前表现，不修改保存的个人参数。
    value.opacity *= sceneStore.groupOpacity[layer]
    if (type === 'stratum' && sceneStore.showEdges) value.edges = true
    if (settlementStore.enabled && type === 'stratum') {
        // GPU 位移仅作用于原三角面；退出分析后按原草稿恢复表现方式。
        value.mode = 'Surface'
        value.edges = value.wireframe = false
    }
    // P5-3a：标量顶点色/透明度映射先写入几何，再由表示方式决定如何消费。
    const scalar = type === 'stratum' ? scalarColoringManager?.prepare(object, key) ?? null : null
    const visible = value.visible && sceneStore.layerVisible[layer] && sceneStore.isModelVisible(id)
    object.visible = visible
    layerManager.style(object, value, axialPlane, scalar)
    if (type === 'stratum') {
        for (const item of sceneStore.stratumLayers) {
            if (item.modelId !== id) continue
            item.visible = visible
            item.opacity = value.opacity
            item.color = value.color ?? object.userData.baseColors?.[item.key] ?? item.color
        }
    }
}

function applyStyles() {
    if (!modelManager) return
    scalarColoringManager?.begin(
        styles.preferences.scalarColoring,
        styles.preferences.opacityMapping,
        scalarContext(),
    )
    for (const { object, type, id } of modelManager.getAllModels()) {
        styleModel(object, type, id)
    }
    const selected = sceneStore.selectedObject
    const selectedKey = selected ? modelManager.getModel(selected.id)?.object.userData.resourceKey : null
    scalarLegendKey = selectedKey ? String(selectedKey) : null
    scalarLegendInfo.value = scalarColoringManager?.getLegend(scalarLegendKey ?? undefined) ?? null
    if (cameraManager) scalarColoringManager?.updateTransparencyOrder(cameraManager.camera)
    sectionLineManager?.refreshModels()
    scheduleAxialCap()
    scheduleSceneLabels()
}

watch(() => styles.preferences.representation, applyStyles, { deep: true })

/** P5-3a：标量着色 / 透明度映射变化时重算顶点色；|dz| 会按需读取沉陷场。 */
watch(() => styles.preferences.scalarColoring, (config) => {
    applyStyles()
    if (usesSettlementScalar(config) && !settlementStore.enabled) {
        void ensureScalarSettlementData()
    } else if (!settlementStore.enabled && settlementManager?.loaded
        && settlementManager.boundLayers === 0) {
        // 不再需要 |dz| 且沉陷对比未开启：释放 CPU 端位移数组，避免长期占用。
        settlementManager.detach()
        applyStyles()
    }
}, { deep: true })

watch(() => styles.preferences.opacityMapping, applyStyles, { deep: true })

watch(() => styles.preferences.labels, () => {
    scheduleSceneLabels()
    const settings = styles.preferences.labels
    if (!settings?.enabled) sceneLabels.value = []
}, { deep: true })

watch(() => styles.preferences.scalarLegend, () => {
    // 图例由模板直接读取 settings；这里只触发一次重绘以同步位置/小数位。
    scalarLegendInfo.value = scalarColoringManager?.getLegend(scalarLegendKey ?? undefined) ?? null
}, { deep: true })
watch(() => sceneStore.selectedObject, selected => {
    const object = selected && modelManager?.getModel(selected.id)?.object
    rendererManager?.setOutlineSelectedObjects(object ? [object] : [])
})

function alignProjectedModel(
    object: THREE.Object3D,
    fallbackOrigin?: { x: number; y: number; z: number; verticalScale: number },
) {
    // 真实项目优先项目原点；java 资产在 local 演示下回退到版本 originM
    const origin = coordinateOrigin.value ?? fallbackOrigin
    if (!origin) return
    const center = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3())
    const xProjected = Math.abs(center.x) >= 100000
    const yProjected = Math.abs(center.y) >= 100000
    const zProjected = Math.abs(center.z) >= 100000
    if (!xProjected || (!yProjected && !zProjected)) return

    if (yProjected) {
        // 主数据格式：X/Y 为投影平面，Z 为已夸张高程。
        object.position.x -= origin.x
        object.position.y -= origin.y
        object.position.z -= origin.z * origin.verticalScale
        object.userData.axisMapping = 'XYZ'
    } else {
        // 部分旧模型为 Y-up：X/Z 为投影平面，Y 为已夸张高程，先交换 Y/Z。
        const axisMapping = new THREE.Matrix4().set(
            1, 0, 0, -origin.x,
            0, 0, 1, -origin.y,
            0, 1, 0, -origin.z * origin.verticalScale,
            0, 0, 0, 1,
        )
        object.applyMatrix4(axisMapping)
        object.userData.axisMapping = 'XZY'
    }
    object.updateMatrixWorld(true)
    object.userData.coordinateMode = 'projected'
    object.userData.coordinateOrigin = { ...origin }
}

async function loadResource(req: ModelLoadRequest) {
    if (req.type === 'borehole') {
        const hole = req.hole
        const origin = coordinateOrigin.value
        if (!origin || !hole.location || !hole.layers?.some(l => l.thickness > 0)) throw new Error('缺少孔口、工程原点或分层')
        // 实测孔口与模型地表可能相差数米：三维柱体顶端贴到该孔 XY 的正式 GLB 顶面，
        // 孔口/层段深度仍保留实测值（surfaceZ 仅用于显示）。二者共用同一 20× 竖向倍率。
        const displayZ = hole.surfaceZ ?? hole.location.z
        const object = new BoreholeModelLoader().createBoreholeObject(hole, {
            x: hole.location.x - origin.x, y: hole.location.y - origin.y,
            z: (displayZ - origin.z) * origin.verticalScale,
        }, origin.verticalScale)
        object.userData.resourceKey = req.id
        return object
    }
    const object = await downloadModel(req.model, req.signal)
    const meta = req.model.metadata!
    object.userData.resourceKey = req.type === 'stratum' ? 'stratum:' + (meta.combined ? '@combined' : meta.code) : req.id
    return object
}

// 从场景中移除模型并同步清理状态、图层树与拾取目标。
function unloadModelByRequest(req: { type: 'stratum' | 'borehole' | 'workingface' | 'roadway'; id: string }) {
    const model = modelManager.getModel(req.id)
    if (!model) return
    if (sceneStore.selectedObject?.id === req.id) sceneStore.selectObject(null)
    highlightManager.select(null)
    lodController?.unregister(req.id)
    layerManager.release(model.object)
    modelManager.removeModel(req.id)
    if (req.type === 'stratum') {
        sceneStore.removeStratumLayersByModel(req.id)
        sceneStore.unregisterStratumObjectModel(req.id)
    }
    sectionLineManager?.refreshModels()
    refreshSelectionPickTargets()
    boundingBoxTool?.refresh()
    if (toolState.value.clipEnabled) {
        syncToolRuntimeState()
    }
    syncSettlementBinding()
    // 模型移除后封口面要重建（卸载图层不应留下悬空的切面）
    scheduleAxialCap()
}

/** P6e：收集地层对象上的版本内 objectCode（= A.code），用于场景与剖面选层对齐 */
function collectStratumObjectCodes(object: THREE.Object3D): string[] {
    const codes = new Set<string>()
    const rootCode = (object.userData as any)?.objectCode
    if (rootCode) codes.add(String(rootCode).trim().toUpperCase())
    object.traverse(child => {
        const code = (child as any).userData?.objectCode
        if (code) codes.add(String(code).trim().toUpperCase())
    })
    return [...codes].filter(Boolean)
}

async function loadModelByRequest(req: ModelLoadRequest) {
    const { type, id, name, signal } = req
    try {
        const object = await loadResource(req)
        if (!isContextCurrent() || signal.aborted) {
            new ResourceTracker().releaseObject(object)
            return
        }
        modelManager.addModel({ id, name, type, object })
        if (req.type === 'stratum') {
            registerStratumLayersFromObject(object, id, name)
            sceneStore.registerStratumObjectModels(id, collectStratumObjectCodes(object))
            lodController?.register(req.model, object)
        }
        sceneManager.setGridVisible(sceneStore.gridVisible)
        applyStyles()
        syncSettlementBinding()
        refreshSelectionPickTargets()
        if (toolState.value.clipEnabled) syncToolRuntimeState()
        // 批量下载期间避免逐层相机动画抢占用户拖拽或书签恢复。
        if ((type === 'stratum' || modelManager.getAllModels().length === 1) &&
            !sectionStore.picking && !sectionStore.lineEditing) fitCameraToType(type, true)
        sceneStore.setModelLoadStatus(type, id, { loaded: true, loading: false })
        if (resources.active?.id === id) resources.select(resources.active)
    } catch (err) {
        if (!isContextCurrent() || signal.aborted) return
        unloadModelByRequest(req)
        const error = err instanceof Error ? err.message : String(err)
        sceneStore.setModelLoadStatus(type, id, { loaded: false, loading: false, error })
    }
}

/**
 * 整组钻孔批量构建（P5B）。
 *
 * 旧路径把 182 孔逐个交给串行队列，每孔都跑一次 applyStyles/refreshSelectionPickTargets
 * 等全场景同步，182 次 O(模型数) 叠加把首载拖到 ~9.5 s。这里保持“每孔一个 Group”的
 * 选择/显隐语义不变，但把构建合并成受控分帧（每批 48 孔）并在末尾只做一次全局同步。
 * 几何仍按孔合并为一个 InstancedMesh，加载后对象留在 modelManager 中即缓存；
 * 卸载仍走 unloadModelByRequest → ResourceTracker 按引用计数释放。
 */
const BOREHOLE_BATCH_CHUNK = 48
// 让出主线程但不等整帧（软件渲染/低端机一帧可达 100 ms）；单帧构建量仍受控。
const yieldToUi = () => new Promise<void>(resolve => setTimeout(resolve, 0))

async function loadBatchByRequest(items: ModelLoadRequest[]) {
    if (!items.length) return
    const added: Array<{ type: 'stratum' | 'borehole' | 'workingface' | 'roadway'; id: string }> = []
    try {
        for (let start = 0; start < items.length; start += BOREHOLE_BATCH_CHUNK) {
            const chunk = items.slice(start, start + BOREHOLE_BATCH_CHUNK)
            for (const item of chunk) {
                if (!isContextCurrent() || item.signal.aborted) throw new DOMException('aborted', 'AbortError')
                // 批处理期间用户单独卸载该孔：状态已删除，跳过构建。
                if (!sceneStore.getModelLoadStatus(item.type, item.id).loading) continue
                try {
                    const object = await loadResource(item)
                    if (!isContextCurrent() || item.signal.aborted ||
                        !sceneStore.getModelLoadStatus(item.type, item.id).loading) {
                        new ResourceTracker().releaseObject(object)
                        continue
                    }
                    modelManager.addModel({ id: item.id, name: item.name, type: item.type, object })
                    if (item.type === 'stratum') {
                        sceneStore.registerStratumObjectModels(item.id, collectStratumObjectCodes(object))
                    }
                    // 只给新对象套一次样式，避免整组加载时反复遍历全场景。
                    styleModel(object, item.type, item.id)
                    added.push({ type: item.type, id: item.id })
                } catch (err) {
                    if (!isContextCurrent() || item.signal.aborted) throw err
                    unloadModelByRequest(item)
                    sceneStore.setModelLoadStatus(item.type, item.id, {
                        loaded: false, loading: false, queued: false,
                        error: err instanceof Error ? err.message : String(err),
                    })
                }
            }
            if (start + BOREHOLE_BATCH_CHUNK < items.length) await yieldToUi()
        }
        if (!added.length) return
        // 完成状态一次性写入，Vue 只重绘一次资源树；随后做一次全局同步。
        for (const { type, id } of added) {
            sceneStore.setModelLoadStatus(type, id,
                { loaded: true, loading: false, queued: false })
        }
        sceneManager.setGridVisible(sceneStore.gridVisible)
        applyStyles()
        syncSettlementBinding()
        refreshSelectionPickTargets()
        if (toolState.value.clipEnabled) syncToolRuntimeState()
        if (!modelManager.getModelsByType('stratum').length) fitCameraToType('borehole', true)
        scheduleAxialCap()
    } finally {
        // 中途取消：把已加入的对象摘掉，避免留下没有状态的半组。
        if (!isContextCurrent() || items.some(item => item.signal.aborted)) {
            for (const item of added) unloadModelByRequest(item)
        }
    }
}

// ==================== Drag-and-Drop ====================
function onDragOver(e: DragEvent) {
    e.preventDefault()
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy'
    }
    isDragOver.value = true
}

function onDragLeave(e: DragEvent) {
    const container = containerRef.value
    if (!container || !e.relatedTarget || !container.contains(e.relatedTarget as Node)) {
        isDragOver.value = false
    }
}

function onDrop(e: DragEvent) {
    e.preventDefault()
    isDragOver.value = false
    const files = e.dataTransfer?.files
    if (!files || files.length === 0) return
    const file = files[0]
    if (!file.name.toLowerCase().endsWith('.glb')) {
        dropError.value = '仅支持 .glb 文件格式'
        setTimeout(() => { dropError.value = '' }, 3000)
        return
    }
    loadDroppedGLB(file)
}

function onFileSelected(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.glb')) {
        dropError.value = '仅支持 .glb 文件格式'
        setTimeout(() => { dropError.value = '' }, 3000)
        return
    }
    loadDroppedGLB(file)
    input.value = ''
}

async function loadDroppedGLB(file: File) {
    isLoading.value = true
    loadingText.value = `正在加载 ${file.name}...`
    try {
        const { group, modelId, modelName, controls } = await dropLoader.loadFromFile(file)
        modelManager.addModel({ id: modelId, name: modelName, type: 'stratum', object: group })
        sceneManager.removeGrid()
        refreshSelectionPickTargets()
        if (controls.length) {
            sceneStore.registerStratumLayers(controls)
        }
        layerManager.setLayerEdgesVisible('stratum', showEdges.value)
        fitCameraToType(null, true)
        if (toolState.value.clipEnabled) {
            syncToolRuntimeState()
        }
    } catch (err) {
        console.error('[SceneCanvas] 模型加载失败', err)
        dropError.value = `模型加载失败: ${(err as Error).message}`
        setTimeout(() => { dropError.value = '' }, 5000)
    } finally {
        isLoading.value = false
        loadingText.value = ''
    }
}

// ==================== Camera ====================

function fitCameraToType(type: 'stratum' | 'borehole' | 'workingface' | 'roadway' | null, immediate = false) {
    const models = type !== null
        ? modelManager.getModelsByType(type)
        : modelManager.getAllModels()
    if (!models.length) return

    const box = new THREE.Box3()
    models.forEach((m) => box.expandByObject(m.object))

    const fitResult = cameraManager.fitToBox(box)
    if (!fitResult) return

    cameraManager.camera.near = fitResult.near
    cameraManager.camera.far = fitResult.far
    cameraManager.setOrthoFromFitDistance(fitResult.fitDistance)
    cameraManager.camera.updateProjectionMatrix()
    controlsManager.setDistanceLimits(fitResult.fitDistance * 0.1, fitResult.fitDistance * 8)

    if (immediate) {
        cameraManager.camera.position.copy(fitResult.position)
        controlsManager.controls.target.copy(fitResult.center)
        controlsManager.controls.update()
        syncCameraInfo()
        return
    }

    const startTarget = controlsManager.controls.target.clone()
    cameraManager.animateTo(
        fitResult.position,
        fitResult.center,
        startTarget,
        (lookAt) => {
            controlsManager.controls.target.copy(lookAt)
            controlsManager.controls.update()
        }
    )
}

function resetCamera() {
    fitCameraToType(null, true)
}

function onRotateXAxisToggle(value: boolean | string | number) {
    const enabled = Boolean(value)
    rotateXAxisEnabled.value = enabled
    sceneManager?.setGeoRootRotationXEnabled(enabled)
    stratumExplodeTool?.sync()
    if (modelManager?.getAllModels().length) {
        fitCameraToType(null, true)
    }
    // geoRoot 的旋转改变了“水平面法向”到世界坐标的映射
    sectionLineManager?.refreshPlane()
}

// ==================== Selection & Hover ====================

// ==================== Settlement (沉陷对比, P4) ====================

/**
 * 把 Java 沉陷场挂到当前已加载的地层几何上。
 *
 * GPU 路径只注入顶点位移与片元色带：基线 `position` 永不改写，所以拾取、BVH
 * 与剖切始终以基础网格为几何基准（界面同步标注）。材质被高亮临时替换后，
 * `syncGpuMaterials()` 会把注入补到新材质上。
 */
function syncSettlementBinding() {
    if (!settlementManager || !modelManager) return
    if (!settlementStore.enabled || !settlementManager.loaded) {
        settlementStore.clearBind()
        return
    }
    const count = settlementManager.attach(modelManager)
    settlementStore.setBindStats(count, settlementManager.boundVertices,
        settlementManager.lastIssues.slice(0, 4).map(issue => ({
            label: issue.layerCode === '-' ? issue.mesh : issue.layerCode,
            detail: issue.expected !== undefined && issue.actual !== undefined
                ? `${issue.reason}（位移 ${issue.expected} / 顶点 ${issue.actual}）`
                : issue.reason,
        })))
    settlementStore.setGpuInfo(settlementManager.gpuStats, settlementManager.appliedMaxDz)
}

/** WebGL2 + 顶点纹理单元是 RGBA32F 位移采样的硬前提；不足时明确禁用入口。 */
function detectSettlementGpuSupport(): boolean {
    const renderer = rendererManager?.renderer
    if (!renderer) {
        settlementStore.setGpuSupport(false, '三维渲染器尚未就绪')
        return false
    }
    const capabilities = renderer.capabilities as unknown as {
        isWebGL2?: boolean
        maxVertexTextures?: number
    }
    if (!capabilities.isWebGL2) {
        settlementStore.setGpuSupport(false, '需要 WebGL2 才能对 float32 位移纹理做顶点采样。')
        return false
    }
    if ((capabilities.maxVertexTextures ?? 0) <= 0) {
        settlementStore.setGpuSupport(false, '当前 GPU 没有可用的顶点纹理单元。')
        return false
    }
    settlementStore.setGpuSupport(true)
    return true
}

/** 首次启用时从 Java 读取 manifest 与 float32 数组；不回退任何静态目录。 */
async function ensureSettlementField(): Promise<boolean> {
    if (!settlementManager) settlementManager = new SettlementFieldManager()
    if (settlementManager.loaded) return true
    if (!detectSettlementGpuSupport()) return false
    const fieldId = settlementStore.activeFieldId
    if (!fieldId) {
        settlementStore.loadError = '当前版本没有可用的模拟沉陷场'
        settlementStore.enabled = false
        return false
    }
    settlementStore.fieldLoading = true
    settlementStore.loadError = null
    try {
        const context = settlementStore.context ?? await resolveSettlementContext()
        const manifest = await fetchSettlementManifest(context, fieldId)
        const data = await fetchSettlementFieldData(context, fieldId)
        if (!isContextCurrent()) return false
        settlementManager.load(manifest, data)
        settlementStore.applyManifest(manifest)
        settlementStore.fieldLoaded = true
        settlementManager.setStage(settlementStore.stageIndex)
        settlementManager.setExaggeration(settlementStore.exaggeration)
        settlementManager.setColorMode(settlementStore.colorMode)
        settlementManager.setBaselineCompare(settlementStore.baselineCompare)
        return true
    } catch (error) {
        settlementStore.loadError = error instanceof Error ? error.message : String(error)
        settlementStore.enabled = false
        return false
    } finally {
        settlementStore.fieldLoading = false
    }
}

/**
 * |dz| 标量按需读取沉陷场：只加载 CPU 端 manifest/float32 求逐层最大 |dz|，
 * 不启用 P4 的位移/GPU 着色。用户之后开启沉陷对比时复用同一份数据。
 */
function ensureScalarSettlementData(): Promise<boolean> {
    if (settlementManager?.loaded) return Promise.resolve(true)
    if (scalarSettlementLoading) return scalarSettlementLoading
    scalarSettlementLoading = ensureSettlementField()
        .then(ok => {
            if (ok && isContextCurrent()) applyStyles()
            return ok
        })
        .finally(() => { scalarSettlementLoading = null })
    return scalarSettlementLoading
}

function refreshSelectionPickTargets() {    if (!selectionManager || !modelManager) return
    const targets = modelManager.getAllModels().map((item) => item.object)
    // 剖面填充面根节点一并纳入拾取白名单（对象级 userData 供回溯）
    const fillRoot = sectionFillManager?.getRoot()
    if (fillRoot) targets.push(fillRoot)
    selectionManager.setPickTargets(targets)
    // 新加载的模型也要套上“保留侧”裁剪平面
    sectionLineManager?.refreshModels()
}

// ==================== Section Fill (剖面填充面) ====================
// 把后端返回的 (s,z) 环在剖切平面上重建为带洞的填充网格；
// 场景/相机/拾取复用既有引擎，这里只负责构建、状态同步与释放。

/**
 * 解析测距读数的工程坐标基准，优先级与填充面定位一致：
 * 1. 真实项目：项目 coordinateOrigin；
 * 2. local 演示：剖面响应 provenance.originRestore（java=版本 originM，fixture=夹具原点）。
 * 竖向倍率取“当前生效值”，保证用户调整 20× 后工程距离仍然稳定。
 */
function resolveEngineeringBasis(): EngineeringBasis | null {
    const project = coordinateOrigin.value
    if (project) {
        return {
            origin: {
                x: project.x,
                y: project.y,
                z: project.z,
                verticalScale: verticalScale.value,
            },
            rotationXEnabled: sceneManager?.isGeoRootRotationXEnabled() ?? rotateXAxisEnabled.value,
            source: 'project',
        }
    }
    const provenance = sectionStore.result?.provenance?.originRestore
    if (provenance) {
        return {
            origin: {
                x: provenance.x,
                y: provenance.y,
                z: provenance.z,
                verticalScale: verticalScale.value,
            },
            rotationXEnabled: sceneManager?.isGeoRootRotationXEnabled() ?? rotateXAxisEnabled.value,
            source: sectionStore.sourceInfo.source === 'java' ? 'java' : 'fixture',
        }
    }
    return null
}

/**
 * 解析填充面定位基准，优先级（业主已确认）：
 * 1. 真实项目：一律用项目 coordinateOrigin（BREAKDOWN §3.2.7），
 *    这样填充面与同项目的模型、钻孔落在同一坐标系原点上；
 * 2. 仅 local 演示（无项目上下文）才退回响应自带原点：
 *    java 模式为 Java 版本 originM，fixture 模式为夹具 provenance.origin_restore。
 * 返回 source 供远程控制/验证脚本断言实际用了哪一份基准。
 */
function resolveSectionOrigin(): { origin: SectionFillOrigin; source: SectionOriginSource } | null {
    const project = coordinateOrigin.value
    if (project) {
        return {
            origin: { x: project.x, y: project.y, z: project.z, displayZScale: project.verticalScale },
            source: 'project',
        }
    }
    const provenance = sectionStore.result?.provenance?.originRestore
    if (provenance) {
        // local 演示没有项目基准时才使用响应自带原点：java 模式来自版本 originM，
        // fixture 模式来自夹具 provenance（B—B′ 论文口径交付包 origin_restore）。
        return {
            origin: { ...provenance },
            source: sectionStore.sourceInfo.source === 'java' ? 'java' : 'fixture',
        }
    }
    return null
}

/** 把一份剖面结果构建成三维填充面，并同步线管理器与拾取目标 */
function buildSectionFill(result: SectionResult, origin: SectionFillOrigin, source: SectionOriginSource) {
    if (!sceneManager) return
    if (!sectionFillManager) sectionFillManager = new SectionFillManager(sceneManager)
    sectionFillManager.build(result, origin, source)
    // 立即套用当前按对象有效显隐（局部 × 模型总开关）/透明度与高亮状态；旧填充不贴目标平面，按响应自身 A/B 定位
    sectionFillManager.applyAllStates(linkStore.objectStatesEffective)
    sectionFillManager.setHighlighted(sectionHighlighted.value)
    sectionFillManager.setStaleHint(sectionStore.stale)
    lastBuiltSectionResult = result
    sceneManager.removeGrid()
    refreshSelectionPickTargets()
    syncSectionLineManager()
}

/** 启用：拉取环数据 → 解析定位基准 → 重建网格并同步显隐/高亮 */
async function enableSectionFill() {
    // 与轴向三轴剖切互斥：填充面是“任意剖面线”的读图产物，轴向剖切则靠
    // 剖切平面处的封口面显示实体断面。这里按“最后启用者生效”释放轴切，
    // 反之轴切打开时由 clipEnabled watcher 关闭勘探线 3D 面。
    if (toolState.value.clipEnabled) sceneStore.activateTool(null)
    await sectionStore.ensureLoaded()
    // 等待数据期间用户可能已关掉开关：此时不能再把填充面建出来。
    // 有旧结果时也照常先建（stale 会标注“上一剖线”），新回包到达后由 result watcher 原子替换。
    if (!sectionStore.enabled) return
    const result = sectionStore.result
    if (!result || !sceneManager) return

    const resolved = resolveSectionOrigin()
    if (!resolved) {
        sectionStore.ringError = '缺少工程原点：无法定位剖面填充面'
        sectionStore.enabled = false
        return
    }
    const { origin, source } = resolved
    isLoading.value = true
    loadingText.value = '正在构建剖面填充面...'
    try {
        buildSectionFill(result, origin, source)
        // 场景里没有其它模型时（纯夹具演示），相机直接取景到填充面
        if (!modelManager.getAllModels().length) fitCameraToSectionFill()
    } catch (err) {
        console.error('[SceneCanvas] 剖面填充面构建失败', err)
        sectionStore.ringError = err instanceof Error ? err.message : String(err)
        sectionStore.enabled = false
    } finally {
        isLoading.value = false
        loadingText.value = ''
    }
}

/** 全链路释放填充面（ResourceTracker 释放几何与材质，renderer.info 不增长） */
function disableSectionFill() {
    cancelFrameTask('section-fill')
    // 3D 剖面线/透明剖面片/端点手柄同属勘探线可视化，必须与填充面一起释放；
    // 否则右侧「显示三维填充面」直接 v-model 关掉时，场景里会残留一条剖面线。
    sectionLineManager?.deactivate()
    if (sectionFillManager) {
        sectionFillManager.dispose()
        sectionFillManager = null
    }
    lastBuiltSectionResult = null
    // 若当前选中的是剖面填充对象，关闭时同步清掉选中/描边，避免属性面板残留旧对象。
    if (sceneStore.selectedObject?.type === 'section-fill') {
        sceneStore.selectObject(null)
        highlightManager?.select(null)
        rendererManager?.setOutlineSelectedObjects([])
    }
    refreshSelectionPickTargets()
    if (sectionHighlighted.value) sectionStore.setHighlighted(null)
}

// ==================== 轴向剖切封口面（cap） ====================
// 正式 12-04 包没有“带内部面”的合并模型：逐对象 GLB 与 shells 逐字节相同。
// 轴向剖切的实体感改由封口面提供——在当前位置对分层几何求交、拼环、三角化，
// 与剖面填充面共用“环 → 填充多边形”的同一套思路；关闭剖切即释放。

let axialCapTimer: ReturnType<typeof setTimeout> | null = null
let axialCapToken = 0

/** P6e：三轴剖切采样作用域 —— 轴、可见集合、原点/竖向倍率、封口开关 */
function clipVisibilitySignature(): string {
    if (!modelManager) return ''
    const models = modelManager.getModelsByType('stratum').slice().sort((a, b) => a.id.localeCompare(b.id))
    const parts: string[] = [`layer:${sceneStore.layerVisible.stratum ? 1 : 0}`]
    for (const model of models) {
        const meshes: Array<{ key: string; visible: boolean }> = []
        model.object.traverse(child => {
            const mesh = child as THREE.Mesh
            if (!mesh.isMesh) return
            let visible = true
            let current: THREE.Object3D | null = mesh
            while (current) {
                if (!current.visible) { visible = false; break }
                current = current.parent
            }
            meshes.push({ key: String(mesh.userData?.id || mesh.name || 'mesh'), visible })
        })
        meshes.sort((a, b) => a.key.localeCompare(b.key))
        parts.push(`m:${model.id}:${model.object.visible ? 1 : 0}:${meshes.map(item => `${item.key}:${item.visible ? 1 : 0}`).join(',')}`)
    }
    // 表示设置的对象/类别可见性（与 scene 中实际隐藏一致）
    const rep = styles.preferences.representation
    const visObjects = Object.entries(rep.objects ?? {})
        .filter(([, style]) => style && (style as any).visible !== undefined)
        .map(([key, style]) => `${key}:${(style as any).visible === false ? 0 : 1}`)
        .sort()
    parts.push(`style-cat:${rep.categories?.stratum?.visible === false ? 0 : 1}`)
    parts.push(`style-obj:${visObjects.join(',')}`)
    return parts.join('|')
}

function clipOriginSignature() {
    const origin = coordinateOrigin.value
    return origin ? `${origin.x},${origin.y},${origin.z}` : 'local'
}

function currentClipScope() {
    return {
        axis: toolState.value.clipAxis,
        visibilitySignature: clipVisibilitySignature(),
        originSignature: clipOriginSignature(),
        verticalScale: verticalScale.value || 1,
        capEnabled: sceneStore.clipCapEnabled,
    }
}

function currentClipTarget(scope = currentClipScope()) {
    const axis = toolState.value.clipAxis
    const world = toolState.value.clipHeight
    const origin = coordinateOrigin.value
    const scale = verticalScale.value || 1
    return {
        axis,
        keepLower: toolState.value.clipKeepLower,
        worldPosition: world,
        engPosition: clipWorldToEngineering(axis, world, origin, scale),
        visibilitySignature: scope.visibilitySignature,
        at: Date.now(),
    }
}

/** 立即按当前剖切平面重建封口面（无剖切/任意剖面模式/封口关闭时直接清空） */
function rebuildAxialCapNow() {
    if (!sceneManager || !modelManager || !clipTool) return
    const scope = currentClipScope()
    const target = currentClipTarget(scope)
    // 任意剖面线（setCustomPlane）走填充面/剖面工具，不在这里生成封口
    if (!toolState.value.clipEnabled || clipTool.isCustomActive()) {
        axialCapManager?.dispose()
        sceneStore.setClipCapStats(null)
        sceneStore.setClipPending(null)
        if (!toolState.value.clipEnabled) sceneStore.clearClipSamples()
        return
    }
    if (!sceneStore.clipCapEnabled) {
        axialCapManager?.dispose()
        // 封口关闭仅报位置（不写层数/三角数 0，不追加采样点）
        sceneStore.ensureClipSampleScope(scope)
        sceneStore.setClipCapStats(null)
        sceneStore.recordClipPositionOnly({
            buildId: axialCapManager?.getStats().buildId ?? 0,
            built: false,
            axis: target.axis,
            keepLower: target.keepLower,
            worldPosition: target.worldPosition,
            engPosition: target.engPosition,
            layerCount: null,
            loopCount: null,
            triangleCount: null,
            capEnabled: false,
            visibilitySignature: scope.visibilitySignature,
            originSignature: scope.originSignature,
            verticalScale: scope.verticalScale,
            at: Date.now(),
        })
        return
    }
    if (!axialCapManager) axialCapManager = new AxialCapManager(sceneManager)
    const models = modelManager.getModelsByType('stratum').map(item => item.object)
        .filter(obj => obj.userData.clipParticipant !== false && obj.userData.solidSurface !== false)
    const stats = axialCapManager.build(models, clipTool.getPlane())
    // V2 分析右栏直接显示封口层数/三角形数；也为脚本提供同一口径。
    sceneStore.setClipCapStats({
        built: stats.built,
        layerCount: stats.layerCount,
        loopCount: stats.loopCount,
        triangleCount: stats.triangleCount,
    })
    // P6e：只在本次构建完成后落实采样点与封口读数（构建中不提前写 0）
    if (sceneStore.ensureClipSampleScope(scope)) {
        // 作用域刚切换：旧采样已失效，本次结果作为新作用域首点
    }
    sceneStore.recordClipSample({
        buildId: stats.buildId,
        built: stats.built,
        axis: target.axis,
        keepLower: target.keepLower,
        worldPosition: target.worldPosition,
        engPosition: target.engPosition,
        layerCount: stats.layerCount,
        loopCount: stats.loopCount,
        triangleCount: stats.triangleCount,
        capEnabled: true,
        visibilitySignature: scope.visibilitySignature,
        originSignature: scope.originSignature,
        verticalScale: scope.verticalScale,
        at: Date.now(),
    })
}

/**
 * 节流重建：拖动剖切滑块时每帧求交会卡顿，合并到 120ms 内最后一次；
 * token 保证过期的异步调度不会覆盖新平面。
 * P6e：目标线立即登记为 pending（界面显示构建中），完成构建后才落实采样点；
 * 切轴 / 改可见集合 / 改倍率或原点会立即使旧采样失效。
 */
function scheduleAxialCap(delay = 120) {
    if (!toolState.value.clipEnabled) {
        if (axialCapTimer) clearTimeout(axialCapTimer)
        axialCapTimer = null
        axialCapToken += 1
        axialCapManager?.dispose()
        sceneStore.setClipCapStats(null)
        sceneStore.setClipPending(null)
        sceneStore.clearClipSamples()
        return
    }
    const scope = currentClipScope()
    const target = currentClipTarget(scope)
    sceneStore.ensureClipSampleScope(scope)
    if (!scope.capEnabled || clipTool?.isCustomActive()) {
        if (axialCapTimer) clearTimeout(axialCapTimer)
        axialCapTimer = null
        axialCapToken += 1
        rebuildAxialCapNow()
        return
    }
    const applied = sceneStore.clipApplied
    const sameApplied = Boolean(applied
        && applied.capEnabled && scope.capEnabled
        && applied.axis === target.axis && applied.keepLower === target.keepLower
        && Math.abs(applied.worldPosition - target.worldPosition) < 1e-9
        && applied.visibilitySignature === scope.visibilitySignature
        && applied.originSignature === scope.originSignature
        && applied.verticalScale === scope.verticalScale)
    if (!sameApplied) sceneStore.setClipPending(target)
    const token = ++axialCapToken
    if (axialCapTimer) clearTimeout(axialCapTimer)
    axialCapTimer = setTimeout(() => {
        axialCapTimer = null
        if (token !== axialCapToken) return
        rebuildAxialCapNow()
    }, delay)
}

/**
 * 剖面线管理器随“端点编辑开关”启用，不依赖填充面已构建；
 * 3D 填充关闭时仅显示线/手柄，保留侧裁切由 clippingEnabled 独立控制。
 */
function syncSectionLineManager() {
    // 线框/手柄只在填充面开启且处于编辑态时显示；关闭填充面时不得残留。
    const shouldRun = sectionEnabled.value && sectionLineEditing.value && !toolState.value.clipEnabled
    if (!shouldRun) {
        sectionLineManager?.deactivate()
        return
    }
    const resolved = resolveSectionOrigin()
    if (!resolved || !canvasRef.value) {
        sectionStore.setLineEditing(false)
        sectionStore.ringError = '缺少工程原点：无法显示可拖拽的剖面线'
        return
    }
    if (!sectionLineManager) {
        sectionLineManager = new SectionLineManager({
            sceneManager,
            camera: cameraManager.camera,
            renderer: rendererManager.renderer,
            domElement: canvasRef.value,
            controls: controlsManager.controls,
            getOrigin: () => resolveSectionOrigin()?.origin ?? null,
            getModelRoots: () => modelManager.getAllModels().map(item => item.object).filter(obj => obj.userData.clipParticipant !== false),
        }, {
            onLineChange: (a, b, phase) => {
                // P6c：拖动整线/端点经同屏联动层（暂停播放、锁 s、基准线判定与合并调度）
                applyingSectionSweep = true
                try {
                    linkStore.dragLine(a, b, phase, 'drag')
                } finally {
                    applyingSectionSweep = false
                }
            },
        })
    }
    sectionLineManager.clippingEnabled = sectionEnabled.value
    sectionLineManager.updateFrame(resolved.origin, sectionStore.result?.zRangeM ?? null)
    sectionLineManager.setLine(sectionStore.line.a, sectionStore.line.b)
    sectionLineManager.setRetainedSide(sectionStore.line.retainedSide)
    sectionLineManager.activate()
    syncSectionOverlay()
}

/**
 * 同步三维叠加层（P6d）：
 * - 已算响应自身 A/B 参考线（旧填充留在响应位置，不贴目标平面）；
 * - 目标≠已算时旧填充降低不透明度并明确标注位置；
 * - 沿线里程游标竖线与选层交点标记跟随图表游标。
 */
function syncSectionOverlay() {
    if (!sectionLineManager) return
    const result = sectionStore.result
    sectionLineManager.setAppliedLine(result ? result.a : null, result ? result.b : null)
    sectionFillManager?.setStaleHint(sectionStore.stale)
    const effectiveS = linkStore.effectiveS
    const readout = linkStore.readout
    const top = readout?.hasResult ? readout.topM : null
    const bottom = readout?.hasResult ? readout.bottomM : null
    sectionLineManager.setCursor(effectiveS, top, bottom)
}

// ==================== Bookmark View Bridge（F3 书签） ====================
// 书签 store 负责契约与存储；场景相关的“读当前视图 / 写回场景”在这里实现，
// 相机位姿在工程坐标 ↔ Three.js 世界坐标之间换算（见 coordinateTransform）。

function captureBookmarkView(): BookmarkCapture | null {
    const resolved = resolveSectionOrigin()
    const result = sectionStore.result
    if (!resolved || !result || !cameraManager) return null
    const origin = resolved.origin
    const verticalScale = sceneStore.verticalScale
    const rotation = sceneManager.isGeoRootRotationXEnabled()
    const displayOrigin = { x: origin.x, y: origin.y, z: origin.z, verticalScale }
    const camera = cameraManager.camera
    return {
        modelVersionId: String(result.modelVersionId ?? sectionStore.sourceInfo.versionId ?? 'local'),
        name: '',
        a: { ...sectionStore.line.a },
        b: { ...sectionStore.line.b },
        corridorHalfWidthM: sectionStore.line.corridorHalfWidthM,
        retainedSide: sectionStore.line.retainedSide,
        displayZScale: verticalScale,
        camera: {
            positionM: worldToEngineering(camera.position, displayOrigin, rotation),
            targetM: worldToEngineering(controlsManager.controls.target, displayOrigin, rotation),
            up: worldDirectionToEngineering(camera.up, verticalScale, rotation),
            zoom: camera.zoom,
        },
        layerStates: sectionStore.objects.map(object => ({
            objectCode: object.objectCode,
            visible: sectionObjectStates.value[object.objectCode]?.visible ?? true,
            opacity: sectionObjectStates.value[object.objectCode]?.opacity ?? 1,
        })),
        viewState: {
            layerVisible: { ...sceneStore.layerVisible },
            groupOpacity: { ...sceneStore.groupOpacity },
            showEdges: sceneStore.showEdges,
            sectionEnabled: sectionEnabled.value,
        },
    }
}

/** 等待填充面构建完成（书签恢复时避免“自动取景”覆盖书签相机） */
async function waitSectionFillReady(timeoutMs = 8000): Promise<boolean> {
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline) {
        if (!sectionStore.loading && sectionFillManager?.built) return true
        if (sectionStore.loadError) return false
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    return false
}

async function restoreBookmarkView(bookmark: Bookmark, viewState: BookmarkViewState | null) {
    // P6c：书签恢复先暂停播放并递增代次（取消在途/待发），恢复完线/显隐后只提交一次。
    linkStore.beginBookmarkRestore()
    // 1) 竖向倍率与场景图层（viewState 是前端旁路，Java 契约里没有）
    sceneStore.setVerticalScale(bookmark.displayZScale)
    if (viewState) {
        for (const type of ['stratum', 'borehole', 'workingface', 'roadway'] as const) {
            if (typeof viewState.layerVisible?.[type] === 'boolean') {
                sceneStore.setLayerVisible(type, viewState.layerVisible[type])
            }
            if (typeof viewState.groupOpacity?.[type] === 'number') {
                sceneStore.setGroupOpacity(type, viewState.groupOpacity[type])
            }
        }
        sceneStore.setShowEdges(Boolean(viewState.showEdges))
    }

    // 2) 剖面线、保留侧与按对象状态；恢复时固定到书签保存的版本，
    //    这样项目发布新版本后旧书签仍读原版本（BREAKDOWN §5 W6-01）
    sectionStore.line.corridorHalfWidthM = bookmark.corridorHalfWidthM
    sectionStore.setRetainedSide(bookmark.retainedSide)
    sectionStore.setLine(bookmark.a, bookmark.b)
    sectionStore.setPinnedModelVersion(bookmark.modelVersionId || null)
    sectionStore.applyObjectStates(bookmark.layerStates)
    // 以恢复后的线为新基准（清空旧趋势），只提交一次
    linkStore.setRestoredBase({
        a: bookmark.a, b: bookmark.b, corridorHalfWidthM: bookmark.corridorHalfWidthM,
    })

    // 3) 先按书签端点取回剖面，再打开填充面。
    //    顺序反了会与 enableSectionFill 的首次加载互相 abort。
    const ok = await sectionStore.requestSection('bookmark-restore')
    if (!ok && sectionStore.loadError) throw new Error(sectionStore.loadError)
    sectionStore.setEnabled(Boolean(viewState?.sectionEnabled ?? true))
    if (sectionStore.enabled) await waitSectionFillReady()
    linkStore.finishBookmarkRestore()

    // 4) 等竖向倍率 watcher 作用到 geoRoot 后再写相机，避免换算基准与场景不一致
    await nextTick()
    const resolved = resolveSectionOrigin()
    if (!resolved) throw new Error('缺少工程原点：无法恢复书签相机')
    const origin = resolved.origin
    const rotation = sceneManager.isGeoRootRotationXEnabled()
    const displayOrigin = { x: origin.x, y: origin.y, z: origin.z, verticalScale: bookmark.displayZScale }
    cameraManager.camera.position.copy(
        engineeringToWorld(bookmark.camera.positionM, displayOrigin, rotation),
    )
    cameraManager.camera.up.copy(
        engineeringDirectionToWorld(bookmark.camera.up, bookmark.displayZScale, rotation),
    )
    controlsManager.controls.target.copy(
        engineeringToWorld(bookmark.camera.targetM, displayOrigin, rotation),
    )
    cameraManager.camera.zoom = bookmark.camera.zoom > 0 ? bookmark.camera.zoom : 1
    cameraManager.camera.updateProjectionMatrix()
    controlsManager.controls.update()
    syncSectionLineManager()
}

/** 相机取景到填充面（仅在没有其它模型时使用，避免抢走用户视角） */
function fitCameraToSectionFill() {
    const root = sectionFillManager?.getRoot()
    if (!root || !cameraManager) return
    const box = new THREE.Box3().setFromObject(root)
    const fitResult = cameraManager.fitToBox(box)
    if (!fitResult) return
    cameraManager.camera.near = fitResult.near
    cameraManager.camera.far = fitResult.far
    cameraManager.setOrthoFromFitDistance(fitResult.fitDistance)
    cameraManager.camera.updateProjectionMatrix()
    cameraManager.camera.position.copy(fitResult.position)
    controlsManager.controls.target.copy(fitResult.center)
    controlsManager.setDistanceLimits(fitResult.fitDistance * 0.1, fitResult.fitDistance * 8)
    controlsManager.controls.update()
    syncCameraInfo()
}

function hideHoverLabel() {
    hoverLabel.value.visible = false
    hoverCard.value.visible = false
}

const OBJECT_TYPE_LABELS: Record<string, string> = {
    stratum: '地层',
    borehole: '钻孔',
    workingface: '工作面',
    roadway: '巷道',
    'section-fill': '剖面填充',
}

function formatMeters(value: number | null): string {
    return value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)} m`
}

/** 悬停命中钻孔 InstancedMesh 的某个实例时，返回对应层段（含真实层名/单元编码）。 */
function boreholeLayerAt(obj: any, pick?: HoverPick) {
    if (obj?.userData?.type !== 'borehole' || !pick || pick.instanceId === undefined) return undefined
    const layers = pick.object?.userData?.segmentLayers
    return Array.isArray(layers) ? layers[pick.instanceId] : undefined
}

/** 世界 Y → 工程标高（真实米），与 worldPointToProject 同一口径。 */
function engineeringZ(worldY: number): number {
    const origin = coordinateOrigin.value
    const scale = verticalScale.value > 0 ? verticalScale.value : 1
    return origin ? origin.z + worldY / scale : worldY
}

/** 地层命中的层顶/层底/厚度：按命中网格的当前显示包围盒换算为工程米。 */
function stratumBounds(obj: any, pick?: HoverPick) {
    if (obj?.userData?.type !== 'stratum') return null
    const mesh = (pick?.object instanceof THREE.Mesh && (pick.object as THREE.Mesh).geometry)
        ? pick.object as THREE.Mesh
        : (() => {
            let first: THREE.Mesh | null = null
            obj.traverse((child: THREE.Object3D) => {
                if (!first && (child as THREE.Mesh).isMesh) first = child as THREE.Mesh
            })
            return first
        })()
    if (!mesh) return null
    const box = new THREE.Box3().setFromObject(mesh)
    if (box.isEmpty()) return null
    const top = engineeringZ(box.max.y)
    const bottom = engineeringZ(box.min.y)
    return { top, bottom, thickness: Math.max(0, top - bottom) }
}

/** 悬停 |dz|：沉陷开启时按命中三角面的顶点读取当前阶段位移。 */
function hoverSettlementDz(pick?: HoverPick): number | null {
    if (!settlementStore.enabled || !settlementManager?.loaded || !pick?.face) return null
    if (!(pick.object instanceof THREE.Mesh)) return null
    return settlementManager.dzAt(pick.object, pick.face.a, settlementStore.stageIndex)
}

/** 填充悬停信息卡：对象/层名、工程坐标、层顶/底/厚度、沉陷 |dz|。 */
function updateHoverCard(obj: any, point: THREE.Vector3 | null, pick?: HoverPick) {
    const layer = boreholeLayerAt(obj, pick)
    const bounds = stratumBounds(obj, pick)
    const projected = point ? worldPointToProject(point) : null
    const collarZ = typeof obj?.userData?.collarZ === 'number' ? obj.userData.collarZ : null
    const boreholeTop = layer && collarZ !== null ? collarZ - Math.min(layer.topDepth, layer.bottomDepth) : null
    const boreholeBottom = layer && collarZ !== null ? collarZ - Math.max(layer.topDepth, layer.bottomDepth) : null
    const top = bounds?.top ?? boreholeTop
    const bottom = bounds?.bottom ?? boreholeBottom
    const thickness = bounds?.thickness
        ?? (layer ? Math.abs(layer.bottomDepth - layer.topDepth) : null)
    const dz = hoverSettlementDz(pick)
    const type = OBJECT_TYPE_LABELS[String(obj?.userData?.type ?? '')] || '对象'
    const name = layer
        ? `层 ${layer.layerName}${layer.unitCode ? ` · ${layer.unitCode}` : ''}`
        : String(obj?.userData?.layerName || obj?.userData?.name || obj?.name || '').trim()
    const note = layer
        ? `深度 ${layer.topDepth.toFixed(2)}–${layer.bottomDepth.toFixed(2)} m`
        : (settlementStore.enabled ? '沉陷开启：|dz| 为当前阶段真实米位移' : '')
    hoverCard.value = {
        visible: Boolean(name),
        name,
        type,
        coordinates: projected,
        world: point ? { x: point.x, y: point.y, z: point.z } : null,
        top,
        bottom,
        thickness,
        dz,
        note,
        x: hoverCard.value.x,
        y: hoverCard.value.y,
    }
}

/**
 * 悬停标签第二行：按统一设置中的内容选项拼“类型 / 真实高程”。
 * 钻孔额外显示命中层段的实测层名、catalog 单元与深度区间。
 */
function hoverLabelDetail(obj: any, point: THREE.Vector3 | null, pick?: HoverPick): string {
    const layer = boreholeLayerAt(obj, pick)
    const segment = layer
        ? `层 ${layer.layerName}${layer.unitCode ? ` · ${layer.unitCode}` : ''} · ` +
          `${layer.topDepth.toFixed(2)}–${layer.bottomDepth.toFixed(2)} m`
        : ''
    const mode = hoverLabelContent.value
    if (mode === 'name') return segment
    const type = OBJECT_TYPE_LABELS[String(obj.userData?.type ?? '')] || ''
    if (mode === 'nameType') return [type, segment].filter(Boolean).join(' · ')
    if (!point) return [type, segment].filter(Boolean).join(' · ')
    const projected = worldPointToProject(point)
    return [type, segment, `Z ${projected.z.toFixed(2)} m`].filter(Boolean).join(' · ')
}

/** 把当前相机位姿写入 store，模型模块底栏作为可视化信息展示。 */
function syncCameraInfo() {
    if (!cameraManager || !controlsManager) return
    const position = cameraManager.camera.position
    const target = controlsManager.controls.target
    sceneStore.setCameraInfo({
        position: [position.x, position.y, position.z],
        target: [target.x, target.y, target.z],
        fov: cameraManager.fov,
        projection: cameraManager.mode,
    })
}

function onControlStart() {
    selectionManager?.setHoverEnabled(false)
    hideHoverLabel()
}

function onControlEnd() {
    if (hoverLabelEnabled.value) {
        selectionManager?.setHoverEnabled(true)
    }
    syncCameraInfo()
}
function toggleHoverEffect() {
    sceneStore.setHoverLabelEnabled(!hoverLabelEnabled.value)
}

// ==================== 坐标读数 ====================

// 投影面在世界空间即 y=0 平面；用数学面求交读平面坐标，代价 O(1)
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
const cursorRaycaster = new THREE.Raycaster()
const cursorPointer = new THREE.Vector2()
const cursorHitPoint = new THREE.Vector3()
let lastCursorUpdate = 0
// 悬停拾取到的模型表面点（世界坐标），作为高程读数来源；随鼠标离开模型失效
let surfacePoint: THREE.Vector3 | null = null
let surfacePointAt = 0

/** 世界坐标 → 真实投影坐标/高程（米）。 */
function worldPointToProject(point: THREE.Vector3) {
    const origin = coordinateOrigin.value
    if (!origin) {
        return { x: point.x, y: -point.z, z: point.y }
    }
    return {
        x: origin.x + point.x,
        y: origin.y - point.z,
        z: origin.z + point.y / verticalScale.value,
    }
}

function onCanvasPointerMove(event: PointerEvent) {
    if (!cameraManager || !canvasRef.value) return
    const now = performance.now()
    // 平面求交本身很便宜，节流只为避免高频写 store 触发状态栏抖动
    if (now - lastCursorUpdate < 100) return
    lastCursorUpdate = now

    const rect = canvasRef.value.getBoundingClientRect()
    cursorPointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    cursorRaycaster.setFromCamera(cursorPointer, cameraManager.camera)
    // 悬停命中的表面点(1s 内)优先：既有真实高程，平面坐标也更准
    if (surfacePoint && now - surfacePointAt < 1000) {
        workspaceStore.setCursorCoordinate(worldPointToProject(surfacePoint))
        return
    }
    if (cursorRaycaster.ray.intersectPlane(groundPlane, cursorHitPoint)) {
        const projected = worldPointToProject(cursorHitPoint)
        workspaceStore.setCursorCoordinate({ x: projected.x, y: projected.y, z: null })
    } else {
        workspaceStore.setCursorCoordinate(null)
    }
}

function onCanvasPointerLeave() {
    surfacePoint = null
    workspaceStore.setCursorCoordinate(null)
}

// ==================== 虚拟钻孔查询 ====================

function toggleVirtualBorehole() {
    virtualBoreholeActive.value = !virtualBoreholeActive.value
    if (virtualBoreholeActive.value) {
        // 查询模式与测量/标注一样，避免点击误选模型
        selectionManager?.setEnabled(false)
        canvasRef.value?.addEventListener('click', onVirtualBoreholeClick)
    } else {
        canvasRef.value?.removeEventListener('click', onVirtualBoreholeClick)
        selectionManager?.setEnabled(!(toolState.value.measureEnabled || toolState.value.annotationEnabled))
        closeVirtualBoreholeResult()
    }
}

/** 射线与投影面（y=0 平面）求交，取平面落点 */
function pickGroundPoint(event: MouseEvent): THREE.Vector3 | null {
    if (!cameraManager || !canvasRef.value) return null
    const rect = canvasRef.value.getBoundingClientRect()
    cursorPointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    cursorRaycaster.setFromCamera(cursorPointer, cameraManager.camera)
    const hit = new THREE.Vector3()
    return cursorRaycaster.ray.intersectPlane(groundPlane, hit) ? hit : null
}

const onVirtualBoreholeClick = async (event: MouseEvent) => {
    if (!cameraManager || !canvasRef.value || virtualBoreholeLoading.value) return
    // Java 项目的虚拟孔走底部「虚拟钻孔」页签（W4-03）；这里只服务首版 Python 项目
    if (!isProjectMode.value || workContextStore.isJava) return
    const world = pickGroundPoint(event)
    if (!world) return
    const projected = worldPointToProject(world)
    virtualBoreholeLoading.value = true
    try {
        const result = await workspaceApi.getVirtualBorehole(String(route.params.projectId), {
            x: projected.x,
            y: projected.y,
        })
        virtualBoreholeResult.value = result
        showVirtualMarker(world.clone())
    } catch {
        virtualBoreholeResult.value = null
        clearVirtualMarker()
    } finally {
        virtualBoreholeLoading.value = false
    }
}

function showVirtualMarker(worldPoint: THREE.Vector3) {
    clearVirtualMarker()
    if (!sceneManager) return
    const group = new THREE.Group()
    group.userData.overlayHelper = true

    const top = worldPoint.clone().add(new THREE.Vector3(0, 500, 0))
    const lineGeometry = new THREE.BufferGeometry().setFromPoints([worldPoint, top])
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0x67e0ff, transparent: true, opacity: 0.95 })
    const line = new THREE.Line(lineGeometry, lineMaterial)
    line.userData.overlayHelper = true
    group.add(line)

    const coneGeometry = new THREE.ConeGeometry(16, 46, 12)
    const coneMaterial = new THREE.MeshBasicMaterial({ color: 0x67e0ff, transparent: true, opacity: 0.9 })
    const cone = new THREE.Mesh(coneGeometry, coneMaterial)
    cone.position.copy(top)
    cone.rotation.x = Math.PI
    cone.userData.overlayHelper = true
    group.add(cone)

    sceneManager.scene.add(group)
    virtualMarker = group
    virtualMarkerResources.push(lineGeometry, lineMaterial, coneGeometry, coneMaterial)
}

function clearVirtualMarker() {
    if (virtualMarker) {
        sceneManager?.scene.remove(virtualMarker)
        virtualMarker = null
    }
    for (const resource of virtualMarkerResources) resource.dispose()
    virtualMarkerResources = []
}

function closeVirtualBoreholeResult() {
    virtualBoreholeResult.value = null
    clearVirtualMarker()
}

// ==================== P6e 虚拟孔标记 / 邻孔同源实孔 ====================

let virtualStoreMarker: THREE.Group | null = null
let virtualStoreMarkerResources: Array<THREE.BufferGeometry | THREE.Material> = []
let neighborMarkerGroup: THREE.Group | null = null
let neighborMarkerResources: Array<THREE.BufferGeometry | THREE.Material> = []
let neighborHighlightedObject: THREE.Object3D | null = null

/** 工程点 → 世界坐标（无工程原点时退回场景局部；仅作位置标记，不伪造绝对高程） */
function engineeringPointToWorld(x: number, y: number, z?: number): THREE.Vector3 | null {
    if (!sceneManager) return null
    const basis = resolveEngineeringBasis()
    if (basis) {
        return engineeringToWorld({ x, y, z: z ?? basis.origin.z }, basis.origin, basis.rotationXEnabled)
    }
    const origin = coordinateOrigin.value
    if (origin) {
        return engineeringToWorld(
            { x, y, z: z ?? origin.z },
            { x: origin.x, y: origin.y, z: origin.z, verticalScale: verticalScale.value || 1 },
            sceneManager.isGeoRootRotationXEnabled(),
        )
    }
    return new THREE.Vector3(x, z ?? 0, -y)
}

function clearVirtualStoreMarker() {
    if (virtualStoreMarker && sceneManager) sceneManager.scene.remove(virtualStoreMarker)
    virtualStoreMarker = null
    for (const resource of virtualStoreMarkerResources) resource.dispose()
    virtualStoreMarkerResources = []
}

function showVirtualStoreMarker(worldPoint: THREE.Vector3) {
    clearVirtualStoreMarker()
    if (!sceneManager) return
    const group = new THREE.Group()
    group.name = '__virtual_borehole_marker__'
    group.userData.overlayHelper = true
    const top = worldPoint.clone().add(new THREE.Vector3(0, 620, 0))
    const lineGeometry = new THREE.BufferGeometry().setFromPoints([worldPoint, top])
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0xffa733, transparent: true, opacity: 0.95 })
    const line = new THREE.Line(lineGeometry, lineMaterial)
    line.userData.overlayHelper = true
    group.add(line)
    const coneGeometry = new THREE.ConeGeometry(16, 46, 12)
    const coneMaterial = new THREE.MeshBasicMaterial({ color: 0xffa733, transparent: true, opacity: 0.92 })
    const cone = new THREE.Mesh(coneGeometry, coneMaterial)
    cone.position.copy(top)
    cone.rotation.x = Math.PI
    cone.userData.overlayHelper = true
    group.add(cone)
    sceneManager.scene.add(group)
    virtualStoreMarker = group
    virtualStoreMarkerResources.push(lineGeometry, lineMaterial, coneGeometry, coneMaterial)
}

/** 确认点/响应变化后在三维标出虚拟孔位置（未加载实孔时也只标位置） */
function syncVirtualStoreMarker() {
    clearVirtualStoreMarker()
    if (!virtualBoreholeStore.enabled) return
    const hasConfirmed = Boolean(virtualBoreholeStore.result || virtualBoreholeStore.lastConfirmed.at)
    if (!hasConfirmed) return
    const p = virtualBoreholeStore.result?.point ?? virtualBoreholeStore.point
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return
    const world = engineeringPointToWorld(p.x, p.y)
    if (world) showVirtualStoreMarker(world)
}

function clearNeighborMarker() {
    if (neighborMarkerGroup && sceneManager) sceneManager.scene.remove(neighborMarkerGroup)
    neighborMarkerGroup = null
    for (const resource of neighborMarkerResources) resource.dispose()
    neighborMarkerResources = []
    if (neighborHighlightedObject) {
        highlightManager?.select(null)
        rendererManager?.setOutlineSelectedObjects([])
        neighborHighlightedObject = null
    }
}

function showNeighborMarkerAt(world: THREE.Vector3, code: string) {
    if (!sceneManager) return
    const group = new THREE.Group()
    group.name = `__neighbor_marker_${code}__`
    group.userData.overlayHelper = true
    const ringGeometry = new THREE.TorusGeometry(34, 6, 10, 28)
    const ringMaterial = new THREE.MeshBasicMaterial({ color: 0x57def4, transparent: true, opacity: 0.95, depthTest: false })
    const ring = new THREE.Mesh(ringGeometry, ringMaterial)
    ring.rotation.x = Math.PI / 2
    ring.position.copy(world)
    ring.renderOrder = 1003
    ring.userData.overlayHelper = true
    group.add(ring)
    const lineGeometry = new THREE.BufferGeometry().setFromPoints([
        world.clone(), world.clone().add(new THREE.Vector3(0, 520, 0)),
    ])
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0x57def4, transparent: true, opacity: 0.9, depthTest: false })
    const line = new THREE.Line(lineGeometry, lineMaterial)
    line.renderOrder = 1002
    line.userData.overlayHelper = true
    group.add(line)
    sceneManager.scene.add(group)
    neighborMarkerGroup = group
    neighborMarkerResources.push(ringGeometry, ringMaterial, lineGeometry, lineMaterial)
}

/** 点邻孔：已加载实孔 → 标亮同源实孔；未加载 → 只标位置（不伪造绝对高程/不写统计孔数） */
function syncNeighborSelection() {
    const code = virtualBoreholeStore.selectedNeighborCode
    if (!code || !virtualBoreholeStore.enabled) {
        clearNeighborMarker()
        return
    }
    const neighbor = virtualBoreholeStore.result?.neighbors.find(item => item.code === code)
    if (!neighbor) {
        clearNeighborMarker()
        virtualBoreholeStore.setNeighborMark({ code, status: 'not-found', detail: `当前响应无邻孔 ${code}`, position: null, modelId: null })
        return
    }
    // 先清掉上一个高亮/位置标记（保留当前选中的邻孔编码）
    const previousCode = code
    clearNeighborMarker()
    const models = modelManager?.getModelsByType('borehole') ?? []
    const loaded = models.find(model =>
        model.id === `borehole:${previousCode}`
        || model.id === previousCode
        || model.id === neighbor.boreholeId
        || model.name === previousCode
        || model.object.userData?.boreholeData?.code === previousCode
        || model.object.userData?.id === previousCode
        || model.object.userData?.id === neighbor.boreholeId)
    if (loaded) {
        neighborHighlightedObject = loaded.object
        highlightManager?.select(loaded.object)
        rendererManager?.setOutlineSelectedObjects([loaded.object])
        const world = new THREE.Vector3()
        loaded.object.getWorldPosition(world)
        showNeighborMarkerAt(world, previousCode)
        virtualBoreholeStore.setNeighborMark({
            code: previousCode, status: 'loaded', detail: `已标亮同源实孔 ${previousCode}`,
            position: null, modelId: loaded.id,
        })
        return
    }
    // 实孔未加载：只标位置（有孔位编目则标孔位；否则退到当前取样点位置并明确说明）
    const row = boreholeStore.list.find((hole: any) => hole.code === previousCode || hole.id === previousCode || hole.name === previousCode)
    const location = row?.location
    if (location && Number.isFinite(location.x) && Number.isFinite(location.y)) {
        const pos = { x: location.x, y: location.y, z: location.z }
        const world = engineeringPointToWorld(pos.x, pos.y, pos.z)
        if (world) showNeighborMarkerAt(world, previousCode)
        virtualBoreholeStore.setNeighborMark({
            code: previousCode, status: 'position-only', detail: `实孔 ${previousCode} 未加载，仅标位置`,
            position: pos, modelId: null,
        })
        return
    }
    const p = virtualBoreholeStore.point
    const world = engineeringPointToWorld(p.x, p.y)
    if (world) showNeighborMarkerAt(world, previousCode)
    virtualBoreholeStore.setNeighborMark({
        code: previousCode, status: 'position-only', detail: `实孔 ${previousCode} 未加载，仅在取样点标位置`,
        position: null, modelId: null,
    })
}

watch(
    () => [virtualBoreholeStore.enabled, virtualBoreholeStore.result, virtualBoreholeStore.point.x,
        virtualBoreholeStore.point.y, virtualBoreholeStore.lastConfirmed.at] as const,
    () => { syncVirtualStoreMarker() },
)
watch(
    () => [virtualBoreholeStore.selectedNeighborCode, virtualBoreholeStore.enabled, virtualBoreholeStore.result] as const,
    () => { syncNeighborSelection() },
)

/**
 * V2 虚拟孔「场景点选」：在投影面取一个点，按当前工程基准反算 XY，
 * 交给 virtualBoreholeStore 发起同版本 Java 请求。
 * 与测距/勘探线选点一样，拾取期间暂停普通对象选择。
 */
const onVirtualScenePick = (event: MouseEvent) => {
    if (!virtualBoreholeStore.scenePicking) return
    const world = pickGroundPoint(event)
    if (!world) return
    const basis = resolveEngineeringBasis()
    let point: { x: number; y: number }
    if (basis) {
        const engineering = worldToEngineering(world, basis.origin, basis.rotationXEnabled)
        point = { x: engineering.x, y: engineering.y }
    } else {
        // 无工程原点时退回场景局部坐标（面板会明确标注，不冒充真实 CRS）
        point = { x: world.x, y: -world.z }
    }
    showVirtualMarker(world.clone())
    void virtualBoreholeStore.applyScenePick(point)
}

watch(() => virtualBoreholeStore.scenePicking, (picking) => {
    const canvas = canvasRef.value
    if (!canvas) return
    if (picking) {
        // 点选虚拟孔前先退出其它拾取工具，避免一次点击触发两条业务链路。
        if (sectionStore.picking) sectionStore.cancelPicking()
        if (toolState.value.measureEnabled) sceneStore.activateTool(null)
        selectionManager?.setEnabled(false)
        canvas.style.cursor = 'crosshair'
        canvas.addEventListener('click', onVirtualScenePick)
    } else {
        canvas.removeEventListener('click', onVirtualScenePick)
        canvas.style.cursor = ''
        if (selectionManager && !toolState.value.measureEnabled && !toolState.value.annotationEnabled) {
            selectionManager.setEnabled(!sectionStore.picking)
        }
    }
})

/** 把虚拟钻孔结果送入底部柱状图页签 */
function openVirtualChart() {
    const result = virtualBoreholeResult.value
    if (!result || !result.layers.length) return
    const totalDepth = Math.max(...result.layers.map(layer => layer.bottom_depth))
    boreholeStore.currentDetail = {
        id: `virtual_${result.x.toFixed(0)}_${result.y.toFixed(0)}`,
        name: `虚拟钻孔 (${result.x.toFixed(0)}, ${result.y.toFixed(0)})`,
        totalDepth,
        layerCount: result.layers.length,
        location: { x: result.x, y: result.y, z: coordinateOrigin.value?.z ?? 0 },
        layers: result.layers.map(layer => ({
            layerName: layer.layer_name,
            topDepth: layer.top_depth,
            bottomDepth: layer.bottom_depth,
            thickness: layer.thickness,
            color: layer.color,
        })),
    }
    workspaceStore.openDock('borehole')
}

// ==================== 剖面工具 ====================

function toggleSectionTool() {
    if (sectionStore.picking) {
        deactivateSection()
        return
    }
    if (sectionStore.startPicking()) {
        if (toolState.value.clipEnabled) sceneStore.activateTool(null)
        sectionWorldA.value = null
        sectionWorldB.value = null
        clearSectionOverlay()
        selectionManager?.setEnabled(false)
    }
}

function deactivateSection() {
    sectionStore.cancelPicking()
    clearSectionOverlay()
    sectionWorldA.value = null
    sectionWorldB.value = null
    selectionManager?.setEnabled(!(toolState.value.measureEnabled || toolState.value.annotationEnabled))
}

const onSectionClick = (event: MouseEvent) => {
    if (!sectionStore.picking) return
    const world = pickGroundPoint(event)
    if (!world) return
    const projected = worldPointToProject(world)
    if (!sectionWorldA.value || sectionWorldB.value) {
        // 第一点仅预览，不写权威 line，也不发分析请求。
        sectionWorldA.value = world.clone()
        sectionWorldB.value = null
        drawSectionPreview()
        return
    }
    sectionWorldB.value = world.clone()
    const a = worldPointToProject(sectionWorldA.value)
    // 第二点一次性提交完整 A/B，保留当前走廊半宽与保留侧。
    sectionStore.setLine(a, projected)
    void sectionStore.requestSection('two-point-pick').then(ok => {
        if (ok) {
            sectionStore.setLineEditing(true)
            sectionStore.setPicking(false)
            workspaceStore.openDock('section')
            sectionStore.setEnabled(true)
            clearSectionOverlay()
        }
    })
}

/** 第一点预览：只画标记，不触发后端计算。 */
function drawSectionPreview() {
    clearSectionOverlay()
    if (!sceneManager || !sectionWorldA.value) return
    const group = new THREE.Group()
    group.userData.overlayHelper = true
    const geometry = new THREE.SphereGeometry(32, 16, 12)
    const material = new THREE.MeshBasicMaterial({ color: 0x7cf0d2, depthTest: false })
    const marker = new THREE.Mesh(geometry, material)
    marker.position.copy(sectionWorldA.value)
    group.add(marker)
    sceneManager.scene.add(group)
    sectionOverlay = group
    sectionOverlayResources.push(geometry, material)
}

function clearSectionOverlay() {
    if (sectionOverlay) {
        sceneManager?.scene.remove(sectionOverlay)
        sectionOverlay = null
    }
    for (const resource of sectionOverlayResources) resource.dispose()
    sectionOverlayResources = []
}

// ==================== 模型体积估算 ====================

/**
 * 逐层网格体积（四面体符号体积累加，闭合网格与平移无关）。
 * 世界坐标 Y 已按竖向比例拉伸，真实体积 = 世界体积 / 当前竖向倍数。
 */
function computeStratumVolumes() {
    if (!modelManager) return
    sceneStore.volumeComputing = true
    try {
        const items: Array<{ layerName: string; volumeM3: number; triangles: number }> = []
        const scale = Math.max(verticalScale.value, 1e-6)
        // mesh userData.id ↔ stratumLayers.key 的映射，用于把每个网格归到对应层名
        const layerNameByKey = new Map<string, string>()
        const fallbackByModel = new Map<string, string>()
        for (const layer of stratumLayers.value) {
            layerNameByKey.set(layer.key, layer.layerName)
            if (!fallbackByModel.has(layer.modelId)) {
                fallbackByModel.set(layer.modelId, layer.layerName)
            }
        }
        const perLayer = new Map<string, { volume: number; triangles: number }>()
        const a = new THREE.Vector3()
        const b = new THREE.Vector3()
        const c = new THREE.Vector3()
        const cb = new THREE.Vector3()
        for (const model of modelManager.getModelsByType('stratum')) {
            model.object.updateWorldMatrix(true, true)
            model.object.traverse((child) => {
                const mesh = child as THREE.Mesh
                if (!mesh.isMesh || !mesh.visible) return
                const geometry = mesh.geometry as THREE.BufferGeometry
                const positions = geometry.getAttribute('position')
                if (!positions) return
                const key = String(mesh.userData?.id || '')
                const layerName = layerNameByKey.get(key) || fallbackByModel.get(model.id) || model.name
                const bucket = perLayer.get(layerName) ?? { volume: 0, triangles: 0 }
                const index = geometry.getIndex()
                const triangleCount = Math.floor((index ? index.count : positions.count) / 3)
                bucket.triangles += triangleCount
                const matrix = mesh.matrixWorld
                for (let i = 0; i < triangleCount; i += 1) {
                    const i0 = index ? index.getX(i * 3) : i * 3
                    const i1 = index ? index.getX(i * 3 + 1) : i * 3 + 1
                    const i2 = index ? index.getX(i * 3 + 2) : i * 3 + 2
                    a.fromBufferAttribute(positions, i0).applyMatrix4(matrix)
                    b.fromBufferAttribute(positions, i1).applyMatrix4(matrix)
                    c.fromBufferAttribute(positions, i2).applyMatrix4(matrix)
                    cb.copy(b).cross(c)
                    bucket.volume += a.dot(cb)
                }
                perLayer.set(layerName, bucket)
            })
        }
        for (const [layerName, bucket] of perLayer) {
            const volumeM3 = Math.round(Math.abs(bucket.volume / 6) / scale)
            if (volumeM3 > 0) {
                items.push({ layerName, volumeM3, triangles: bucket.triangles })
            }
        }
        items.sort((x, y) => y.volumeM3 - x.volumeM3)
        sceneStore.stratumVolumes = items
    } finally {
        sceneStore.volumeComputing = false
    }
}

watch(() => sceneStore.volumeRequest, () => {
    computeStratumVolumes()
})

// ==================== 场景快照（保存/恢复） ====================

function getSceneState(): SceneSnapshot {
    const camera = cameraManager.camera
    const target = controlsManager.controls.target
    const types = ['stratum', 'borehole', 'workingface', 'roadway'] as const
    return {
        camera: {
            position: [camera.position.x, camera.position.y, camera.position.z],
            target: [target.x, target.y, target.z],
        },
        layers: types.map(type => ({
            type,
            visible: layerVisible.value[type],
            opacity: groupOpacity.value[type],
        })),
        showEdges: showEdges.value,
        verticalScale: verticalScale.value,
        clip: {
            enabled: toolState.value.clipEnabled,
            axis: toolState.value.clipAxis,
            height: toolState.value.clipHeight,
            keepLower: toolState.value.clipKeepLower,
        },
        explode: { gap: toolState.value.explodeGap, active: stratumExploded.value },
        sceneBackground: sceneStore.sceneBackground,
    }
}

function applySceneState(state: SceneSnapshot) {
    if (state.layers) {
        for (const item of state.layers) {
            if (!item?.type) continue
            sceneStore.setLayerVisible(item.type, Boolean(item.visible))
            if (typeof item.opacity === 'number') sceneStore.setGroupOpacity(item.type, item.opacity)
        }
    }
    if (typeof state.showEdges === 'boolean') sceneStore.setShowEdges(state.showEdges)
    if (typeof state.verticalScale === 'number' && state.verticalScale >= 1) {
        sceneStore.setVerticalScale(state.verticalScale)
    }
    if (typeof state.sceneBackground === 'string' && state.sceneBackground) {
        sceneStore.setSceneBackground(state.sceneBackground)
    }
    if (state.clip) {
        sceneStore.setClipAxis(state.clip.axis ?? 'y')
        sceneStore.setClipHeight(Number(state.clip.height) || 0)
        sceneStore.setClipKeepLower(Boolean(state.clip.keepLower))
        toolState.value.clipEnabled = Boolean(state.clip.enabled)
    }
    if (state.explode) {
        sceneStore.setExplodeGap(Number(state.explode.gap) || 0)
        if (Boolean(state.explode.active) !== stratumExploded.value) {
            toggleStratumExplode()
        }
    }
    if (state.camera?.position?.length === 3 && state.camera?.target?.length === 3) {
        const [px, py, pz] = state.camera.position
        const [tx, ty, tz] = state.camera.target
        cameraManager.camera.position.set(px, py, pz)
        controlsManager.controls.target.set(tx, ty, tz)
        controlsManager.controls.update()
    }
}

/** 把画布当前帧导出为 PNG dataURL（不含坐标轴小部件）。 */
function captureImage(): string | null {
    if (!rendererManager || !sceneManager || !cameraManager) return null
    rendererManager.render(sceneManager.scene, cameraManager.camera)
    return rendererManager.renderer.domElement.toDataURL('image/png')
}

// ==================== 地层聚焦（柱状图联动） ====================

let focusOutlineTimer: ReturnType<typeof setTimeout> | null = null

function focusStratum(layerName: string) {
    const layer = stratumLayers.value.find(item => item.layerName === layerName)
    if (!layer) return
    const model = modelManager?.getModel(layer.modelId)
    if (!model) return

    let target: THREE.Mesh | null = null
    model.object.traverse((child) => {
        if (target) return
        const mesh = child as THREE.Mesh
        if (mesh.isMesh && String(mesh.userData?.id || '') === layer.key) {
            target = mesh
        }
    })
    if (!target) return
    const mesh = target as THREE.Mesh

    const box = new THREE.Box3().setFromObject(mesh)
    const fit = cameraManager.fitToBox(box)
    if (fit) {
        cameraManager.camera.near = fit.near
        cameraManager.camera.far = fit.far
        cameraManager.setOrthoFromFitDistance(fit.fitDistance)
        cameraManager.camera.updateProjectionMatrix()
        controlsManager.setDistanceLimits(fit.fitDistance * 0.1, fit.fitDistance * 8)
        const startTarget = controlsManager.controls.target.clone()
        cameraManager.animateTo(
            fit.position,
            fit.center,
            startTarget,
            (lookAt) => {
                controlsManager.controls.target.copy(lookAt)
                controlsManager.controls.update()
            }
        )
    }

    // 用既有描边系统闪烁提示目标层；若描边原本关闭则结束后还原
    const outlineWasEnabled = outlineEnabled.value
    rendererManager.setOutlineEnabled(true)
    rendererManager.setOutlineSelectedObjects([mesh])
    if (focusOutlineTimer) clearTimeout(focusOutlineTimer)
    focusOutlineTimer = setTimeout(() => {
        rendererManager?.setOutlineSelectedObjects([])
        if (!outlineWasEnabled) rendererManager?.setOutlineEnabled(false)
        focusOutlineTimer = null
    }, 2600)
}

// ==================== 覆盖层（矿区边界/图例） ====================

/** 叠加层基准高程：取已加载钻孔孔口的世界平均高度（地表附近），无钻孔时落到基准面。 */
function overlayYLevel() {
    const boreholes = modelManager?.getModelsByType('borehole') ?? []
    if (!boreholes.length) return 0
    const sum = boreholes.reduce((total, item) => total + item.object.position.y, 0)
    return sum / boreholes.length
}

function rebuildBoundaryOverlay() {
    if (!boundaryOverlay || !sceneManager) return
    const origin = coordinateOrigin.value
    if (!origin || !boundariesData.value) return
    boundaryOverlay.build(boundariesData.value, { x: origin.x, y: origin.y }, overlayYLevel())
    boundaryOverlay.setVisible(boundaryEnabled.value)
}

async function ensureBoundaries() {
    // Java 版本没有首版矿区边界接口；不要拿同名 Python 项目数据补齐
    if (!isProjectMode.value || workContextStore.isJava || boundariesData.value) return
    try {
        boundariesData.value = await workspaceApi.listBoundaries(String(route.params.projectId))
        rebuildBoundaryOverlay()
    } catch { /* 边界数据缺失时静默跳过 */ }
}

watch(boundaryEnabled, (visible) => {
    boundaryOverlay?.setVisible(visible)
})

// LOD 开关 + 沉陷/炸开/剖切期间抑制
watch(lodEnabled, (enabled) => {
    lodController?.setEnabled(enabled)
})

// 沉陷变形/地层炸开会移动几何;剖切会打开模型内部——这三类情况下 LOD 低模
// 都会露馅(低模是减面产物,内部壁已被抹平,切面呈空心),故一律抑制并回退高模。
watch(
    [() => settlementStore.enabled, stratumExploded, () => toolState.value.clipEnabled],
    ([settlementOn, exploded, clipping]) => {
        lodController?.setSuppressed(settlementOn || exploded || clipping)
    },
)

// 地层图例数据：按层名去重，保留登记顺序（自下而上）
const legendItems = computed(() => {
    const seen = new Map<string, string>()
    for (const layer of stratumLayers.value) {
        if (!layer.layerName || seen.has(layer.layerName)) continue
        seen.set(layer.layerName, layer.color)
    }
    return [...seen.entries()].map(([name, color]) => ({ name, color }))
})

/**
 * 钻孔岩性图例：只统计已加载的实测孔，按 catalog 单元合并（同一单元可能含多种原始岩性名）。
 * 行内给出 2–3 个原始层名示例，完整层名由悬停标签/属性面板给出。
 */
const loadedBoreholeCount = computed(() =>
    boreholeStore.list.filter(hole => sceneStore.getModelLoadStatus('borehole', hole.id).loaded).length)
const boreholeLegendItems = computed(() => {
    const loaded = boreholeStore.list.filter(hole => sceneStore.getModelLoadStatus('borehole', hole.id).loaded)
    if (!loaded.length) return []
    const assets = new Map((resources.rows.stratum ?? []).map(row => [row.code, row]))
    const units = new Map<string, { color: string; label: string; names: string[] }>()
    for (const hole of loaded) {
        for (const layer of hole.layers ?? []) {
            const code = layer.unitCode || layer.color
            const asset = layer.unitCode ? assets.get(layer.unitCode) : undefined
            const name = String(asset?.name ?? (layer.unitCode === 'OTHER' ? '未定岩性' : layer.unitCode) ?? '未定岩性')
            const entry = units.get(code) ?? { color: layer.color, label: name, names: [] }
            if (!entry.names.includes(layer.layerName) && entry.names.length < 3) entry.names.push(layer.layerName)
            units.set(code, entry)
        }
    }
    return [...units.entries()].map(([key, unit]) => ({
        key,
        color: unit.color,
        label: `${unit.label} · ${unit.names.join('/')}`,
    }))
})

// ==================== 埋深等值线 ====================

const contourLayerNames = computed(() => legendItems.value.map(item => item.name))
const currentContourLayer = computed(() =>
    contourLayerNames.value.length
        ? contourLayerNames.value[Math.min(contourLayerIndex.value, contourLayerNames.value.length - 1)]
        : '')

function rebuildContourOverlay() {
    if (!contourOverlay || !sceneManager) return
    const origin = coordinateOrigin.value
    if (!origin || !contourData.value) return
    contourOverlay.build(contourData.value, { x: origin.x, y: origin.y }, overlayYLevel())
    contourOverlay.setVisible(contourEnabled.value)
}

async function refreshContours() {
    if (!isProjectMode.value || workContextStore.isJava || !currentContourLayer.value) return
    contourLoading.value = true
    try {
        contourData.value = await workspaceApi.getContours(
            String(route.params.projectId),
            currentContourLayer.value,
        )
        rebuildContourOverlay()
    } catch {
        contourData.value = null
    } finally {
        contourLoading.value = false
    }
}

function cycleContourLayer() {
    if (!contourLayerNames.value.length) return
    contourLayerIndex.value = (contourLayerIndex.value + 1) % contourLayerNames.value.length
    if (contourEnabled.value) void refreshContours()
}

// ==================== GeoTIFF 底图 ====================

function rebuildBasemap() {
    if (!basemapOverlay || !sceneManager || !basemapMeta.value) return
    const origin = coordinateOrigin.value
    if (!origin) return
    void basemapOverlay
        .build(basemapMeta.value, { x: origin.x, y: origin.y }, overlayYLevel())
        .then((built) => {
            basemapOverlay?.setOpacity(basemapOpacity.value)
            basemapOverlay?.setVisible(built && basemapEnabled.value)
        })
}

async function ensureBasemapMeta() {
    if (basemapMeta.value) return
    basemapMeta.value = await fetchBasemapMeta()
    rebuildBasemap()
}

watch(basemapEnabled, (visible) => {
    basemapOverlay?.setVisible(visible && Boolean(basemapMeta.value))
})

watch(basemapOpacity, (value) => {
    basemapOverlay?.setOpacity(value)
})

// ==================== Layer ====================

function toHexColor(color?: THREE.Color) {
    if (!color) return '#5a8a9a'
    return `#${color.getHexString()}`
}

function registerStratumLayersFromObject(object: THREE.Object3D, modelId: string, modelName: string) {
    const controls: StratumLayerControl[] = []
    object.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return
        const mesh = child as THREE.Mesh
        const key = String(mesh.userData?.id || `${modelId}::${mesh.uuid}`)
        const layerName = String(mesh.userData?.layerName || mesh.name || `${modelName}_layer`)
        const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
        const color = material && (material as any).color ? toHexColor((material as any).color) : '#5a8a9a'
        const opacity = typeof (material as any)?.opacity === 'number' ? (material as any).opacity : 1
        controls.push({ key, modelId, modelName, layerName, visible: mesh.visible, opacity, color })
    })
    if (controls.length) {
        object.userData.baseColors = Object.fromEntries(controls.map(c => [c.key, c.color]))
        sceneStore.registerStratumLayers(controls)
    }
}

function toggleStratumExplode() {
    if (!stratumExplodeTool) return
    stratumExploded.value = stratumExplodeTool.toggle()
}

function onExplodeGapChange(value: number | undefined) {
    sceneStore.setExplodeGap(typeof value === 'number' ? value : 0)
}


function applyStratumLayerControl(control: StratumLayerControl) {
    const model = modelManager.getModel(control.modelId)
    if (!model || model.object.userData.resourceKey) return
    model.object.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return
        const mesh = child as THREE.Mesh
        const key = String(mesh.userData?.id || '')
        if (key !== control.key) return

        mesh.visible = control.visible
        // 整体透明度作为系数叠在单元透明度之上,两级滑块互不覆盖
        const opacity = Math.min(1, Math.max(0.05, control.opacity * groupOpacity.value.stratum))
        const mats = highlightManager.getEditableMaterials(mesh)
        for (const mat of mats as any[]) {
            if (mat.color) {
                mat.color.set(control.color)
            }
            mat.transparent = opacity < 1
            mat.opacity = opacity
            mat.needsUpdate = true
        }
        const edgeLines = (mesh as any).userData?.edgeLines
        if (edgeLines) {
            edgeLines.visible = showEdges.value && control.visible
        }
    })
}

/** 对钻孔/工作面/巷道按图层整体透明度刷新材质(地层走 applyStratumLayerControl) */
function applyGroupOpacityToModels() {
    if (!layerManager) return
    layerManager.setLayerOpacity('borehole', groupOpacity.value.borehole)
    layerManager.setLayerOpacity('workingface', groupOpacity.value.workingface)
    layerManager.setLayerOpacity('roadway', groupOpacity.value.roadway)
}

/**
 * 单模型显隐（资源面板「辅助模型」三开关）。
 * 一级图层开关（layerVisible）仍按类型整体控制；这里在同一模型上再乘一次
 * 模型级开关，两者都开才可见 —— 这样“合并地层模型”能与其它地层单独开关。
 */
function applyModelVisibility() {
    if (!modelManager) return
    const layer = sceneStore.layerVisible
    for (const model of modelManager.getAllModels()) {
        const type = model.type as 'stratum' | 'borehole' | 'workingface' | 'roadway'
        const layerOn = layer[type] !== false
        model.object.visible = layerOn && sceneStore.isModelVisible(model.id)
    }
}

// ==================== Tools ====================

function syncToolRuntimeState() {
    if (!clipTool || !measureTool || !annotationTool || !selectionManager) return

    if (toolState.value.clipEnabled) {
        // 轴切优先：释放勘探线 3D 填充和选点，2D 环/孔结果保留。
        sectionStore.setEnabled(false)
        sectionStore.cancelPicking()
        sectionLineManager?.deactivate()
        clipTool.enable({
            axis: toolState.value.clipAxis,
            position: toolState.value.clipHeight,
            keepLower: toolState.value.clipKeepLower,
            showHelper: false,
        })
    } else {
        clipTool.disable()
    }

    if (toolState.value.measureEnabled) {
        // 读数需要工程原点：local 演示尚未启用剖面时，预先拉取一次剖面响应，
        // 用 provenance.originRestore 作为 java/fixture 两种模式的回退基准。
        if (!resolveEngineeringBasis()) void sectionStore.ensureLoaded()
        measureTool.enable((result) => {
            sceneStore.addMeasurement({
                id: result.id,
                distance: result.distance,
                sceneDistance: result.sceneDistance,
                start: { x: result.start.x, y: result.start.y, z: result.start.z },
                end: { x: result.end.x, y: result.end.y, z: result.end.z },
                startEngineering: result.startEngineering,
                endEngineering: result.endEngineering,
                engineeringDistance: result.engineeringDistance,
                basisSource: (result.basisSource as MeasurementRecord['basisSource']) ?? null,
            })
        })
    } else {
        measureTool.disable()
    }

    if (toolState.value.annotationEnabled) {
        annotationTool.enable({
            onPoint: (index, point) => {
                annotationDraft.value = {
                    visible: true,
                    index,
                    text: `标注 ${index}`,
                    x: point.x,
                    y: point.y,
                    z: point.z,
                }
                nextTick(() => annotationInputRef.value?.focus?.())
            },
            onCreate: (result) => {
                syncAnnotationsFromTool()
                void persistAnnotation(result)
            },
        })
    } else {
        annotationTool.disable()
        cancelAnnotation()
    }

    selectionManager.setEnabled(!(toolState.value.measureEnabled || toolState.value.annotationEnabled || sectionStore.picking))
    // 轴切关闭后按当前编辑/3D 状态恢复勘探线。
    syncSectionLineManager()
}

function toggleClipTool() {
    sceneStore.activateTool(toolState.value.clipEnabled ? null : 'clip')
}

function toggleMeasureTool() {
    sceneStore.activateTool(toolState.value.measureEnabled ? null : 'measure')
}

function toggleAnnotationTool() {
    sceneStore.activateTool(toolState.value.annotationEnabled ? null : 'annotation')
}

function toggleOutline() {
    outlineEnabled.value = !outlineEnabled.value
    rendererManager?.setOutlineEnabled(outlineEnabled.value)
}

function toggleBoundingBox() {
    if (!boundingBoxTool) return
    boundingBoxEnabled.value = boundingBoxTool.toggle()
}

function onClipHeightChange(value: number | undefined) {
    sceneStore.setClipHeight(typeof value === 'number' ? value : 0)
}

// ==================== 工具箱 ====================

/** 默认展开的工具分组;默认收起(减少对三维视野的占用)。
 * 二期.5：剖面/测距/分析已分别收敛到底部分析区、测量模式与分析页签，
 * 旧工具箱分组不再从 URL 直接打开。 */
const LEGACY_TOOL_GROUPS = new Set(['section', 'measure', 'analysis'])
const initialToolGroup = (() => {
    const requested = new URLSearchParams(location.search).get('toolbox') || ''
    if (!requested || LEGACY_TOOL_GROUPS.has(requested)) return ''
    return requested
})()

/** 项目/catalog 建议的竖向夸张基准(通常 20),作为滑块“默认”与倍率分母 */
const baseVerticalScale = computed(
    () => coordinateOrigin.value?.verticalScale || BOREHOLE_VERTICAL_SCALE,
)

/**
 * 工具箱是纯展示组件,这里把所有视口操作的「状态 + 动作」汇总成一份描述。
 * 好处:控件增删只改这一处,SceneToolbox 不需要知道任何三维逻辑;
 * 也把原先贴在视口顶部的一长条按钮(会和其它浮层抢位置)收进一个竖向导航。
 */
const allToolGroups = computed<ToolGroup[]>(() => [
    {
        key: 'model', label: '模型', icon: 'FolderOpened',
        controls: [
            {
                kind: 'action', label: '加载本地 .glb', icon: 'Plus', event: 'load-file',
                primary: true, disabled: isLoading.value
            },
            { kind: 'action', label: '重置视角', icon: 'RefreshRight', event: 'reset-camera' },
            { kind: 'note', text: '也可以把 <b>.glb</b> 直接拖进场景加载。' },
        ],
    },
    {
        key: 'scenes', label: '轴向视图', icon: 'Compass',
        engaged: isOrthographicNow.value,
        controls: [
            { kind: 'switch', label: '正交投影', value: isOrthographicNow.value, event: 'projection-ortho' },
            { kind: 'action', label: '顶视（俯视）', icon: 'Top', event: 'view-preset', payload: 'top' },
            { kind: 'action', label: '底视（仰视）', icon: 'Bottom', event: 'view-preset', payload: 'bottom' },
            { kind: 'action', label: '前视（由南向北）', icon: 'ArrowDown', event: 'view-preset', payload: 'front' },
            { kind: 'action', label: '后视（由北向南）', icon: 'ArrowUp', event: 'view-preset', payload: 'back' },
            { kind: 'action', label: '左视（由西向东）', icon: 'ArrowRight', event: 'view-preset', payload: 'left' },
            { kind: 'action', label: '右视（由东向西）', icon: 'ArrowLeft', event: 'view-preset', payload: 'right' },
            { kind: 'action', label: '适应模型 / 重置视角', icon: 'RefreshRight', event: 'reset-camera' },
            { kind: 'note', text: '预设视图保留当前目标点与距离；工程坐标轴：X 东 / Y 北 / Z 高程。' },
        ],
    },
    {
        key: 'view', label: '视角', icon: 'View', engaged: rotateXAxisEnabled.value,
        controls: [
            { kind: 'action', label: '重置视角 / 适配全场景', icon: 'RefreshRight', event: 'reset-camera' },
            { kind: 'switch', label: '旋转 X 轴（高程朝上）', value: rotateXAxisEnabled.value, event: 'rotate-x' },
            { kind: 'note', text: '关闭后 X 轴水平、Z 轴朝上（三维软件习惯）。' },
        ],
    },
    {
        key: 'scale', label: '竖向比例', icon: 'ScaleToOriginal',
        engaged: Math.abs(verticalScale.value - baseVerticalScale.value) > 1e-6,
        controls: [
            {
                kind: 'slider', label: '竖向夸张倍数', value: verticalScale.value,
                display: `${verticalScale.value}×`, min: 1, max: 120, step: 1,
                event: 'vertical-scale'
            },
            {
                kind: 'segment', label: '快速设定', value: String(verticalScale.value),
                options: [{ value: '1', label: '1×' }, { value: String(baseVerticalScale.value), label: '默认' },
                { value: '50', label: '50×' }, { value: '100', label: '100×' }],
                event: 'vertical-scale-preset'
            },
            {
                kind: 'stats', items: [
                    { label: '真实米制', value: '1 : 1' },
                    { label: '当前竖向', value: `${verticalScale.value}×` },
                    { label: '平面方向', value: '不变' },
                ]
            },
            {
                kind: 'note', text: '只拉高竖向，X/Y 不受影响。' +
                    '分层、钻孔、井巷与<b>沉陷位移</b>会同步缩放（位移作用在几何空间，' +
                    '跟随父节点比例）。设回 <b>' + baseVerticalScale.value + '×</b> 即为数据推荐值。'
            },
        ],
    },
    {
        key: 'strata', label: '地层', icon: 'Files', engaged: stratumExploded.value,
        controls: [
            {
                kind: 'switch', label: stratumExploded.value ? '炸开中（关闭则还原）' : '炸开层位',
                value: stratumExploded.value, event: 'explode'
            },
            {
                kind: 'slider', label: '炸开间距', value: toolState.value.explodeGap,
                display: String(toolState.value.explodeGap), min: 0, max: 5000, step: 50,
                event: 'explode-gap', disabled: !stratumExploded.value
            },
            { kind: 'switch', label: '显示地层边缘线', value: showEdges.value, event: 'show-edges' },
        ],
    },
    {
        key: 'clip', label: '剖切', icon: 'Scissor', engaged: toolState.value.clipEnabled,
        controls: [
            { kind: 'switch', label: '启用剖切', value: toolState.value.clipEnabled, event: 'clip' },
            {
                kind: 'segment', label: '剖切轴', value: toolState.value.clipAxis,
                options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }],
                event: 'clip-axis', disabled: !toolState.value.clipEnabled
            },
            {
                kind: 'slider', label: '位置', value: toolState.value.clipHeight,
                display: formatClipPosition.value, min: clipRange.value.min, max: clipRange.value.max,
                step: clipStep.value, event: 'clip-height', disabled: !toolState.value.clipEnabled
            },
            {
                kind: 'segment', label: '保留', value: toolState.value.clipKeepLower ? 'lower' : 'upper',
                options: [{ value: 'lower', label: '下半' }, { value: 'upper', label: '上半' }],
                event: 'clip-keep', disabled: !toolState.value.clipEnabled
            },
            {
                kind: 'note',
                text: '轴向剖切在<b>剖切平面处实时生成封口面</b>，剖开后看到的是实体断面；' +
                    '与「剖面填充面」互斥，开启本剖切会自动关闭填充面。',
            },
        ],
    },
    {
        key: 'section', label: '剖面填充', icon: 'DataLine', toggleable: true, engaged: sectionEnabled.value,
        controls: [
            {
                kind: 'switch', label: '启用剖面填充面', value: sectionEnabled.value, event: 'section-toggle',
                disabled: sectionStore.loading,
            },
            {
                kind: 'switch', label: '剖面线端点拖拽', value: sectionStore.lineEditing, event: 'section-line-edit',
                disabled: !sectionEnabled.value || !sectionStore.canEditLine,
            },
            {
                kind: 'segment', label: '保留侧', value: sectionStore.line.retainedSide,
                options: [{ value: 'LEFT', label: '左' }, { value: 'RIGHT', label: '右' }],
                event: 'section-retained', disabled: !sectionEnabled.value,
            },
            {
                kind: 'stats', items: [
                    { label: '端点 A', value: `${sectionStore.line.a.x.toFixed(1)}, ${sectionStore.line.a.y.toFixed(1)}` },
                    { label: '端点 B', value: `${sectionStore.line.b.x.toFixed(1)}, ${sectionStore.line.b.y.toFixed(1)}` },
                    { label: '长度', value: `${sectionStore.lineLengthM.toFixed(2)} m` },
                ]
            },
            {
                kind: 'readout', label: '数据源',
                value: sectionStore.sourceInfo.source === 'java'
                    ? `Java · project ${sectionStore.sourceInfo.projectId} / version ${sectionStore.result?.modelVersionId ?? sectionStore.sourceInfo.versionId ?? '—'}`
                    : '冻结夹具（B—B′ 论文口径）',
            },
            {
                kind: 'readout', label: '剖面对象',
                value: sectionStore.result ? `${sectionStore.result.objectCount} 对象 · ${sectionStore.result.ringCount} 环` : '—',
            },
            {
                kind: 'readout', label: '净面积',
                value: sectionStore.result ? `${sectionStore.result.netAreaM2.toLocaleString('en-US', { minimumFractionDigits: 2 })} m²` : '—',
            },
            {
                kind: 'readout', label: '标高范围',
                value: sectionStore.result ? `${sectionStore.result.zRangeM[0].toFixed(2)} ~ ${sectionStore.result.zRangeM[1].toFixed(2)} m` : '—',
            },
            {
                kind: 'readout', label: '联动请求',
                value: `发 ${sectionStore.requestInfo.issued} · 应用 ${sectionStore.requestInfo.applied} · 取消 ${sectionStore.requestInfo.aborted}`,
            },
            {
                kind: 'note',
                text: sectionStore.canEditLine
                    ? '拖动三维端点：剖面线、保留侧裁剪与二维剖面同步更新；过期响应会被 AbortController 取消。'
                    : '冻结夹具只有 B—B′ 一条线；拖动需 Java 数据源（<b>npm run dev:java</b>）。',
            },
            {
                kind: 'note',
                text: 'B—B′ 剖面（12800 m）：按后端返回的 ' + (sectionStore.result?.ringCount ?? 27) +
                    ' 个 (s,z) 环在剖切平面上重建填充面，洞与离散体（泥岩透镜）按嵌套层级处理；' +
                    '与底部「剖面填充」页签的二维图共用同一份环数据。' +
                    '几何为真实标高，' + (sectionStore.result?.provenance?.originRestore?.displayZScale ?? 20) +
                    '× 竖向倍率只乘在显示节点上。',
            },
            {
                kind: 'note',
                text: '剖面填充面用于<b>任意剖面线</b>读图（环→填充网格）；与轴向三轴剖切互斥，' +
                    '开启填充面会自动关闭轴向剖切。轴向剖切的实体断面由「剖切平面封口面」提供。',
            },
            ...(sectionStore.loadError
                ? [{ kind: 'note' as const, text: sectionStore.loadError, warn: true }]
                : []),
        ],
    },
    {
        key: 'display', label: '显示', icon: 'MagicStick',
        engaged: hoverLabelEnabled.value || outlineEnabled.value || boundingBoxEnabled.value || boundaryEnabled.value,
        controls: [
            { kind: 'switch', label: '悬停标签', value: hoverLabelEnabled.value, event: 'hover' },
            { kind: 'switch', label: '描边', value: outlineEnabled.value, event: 'outline' },
            { kind: 'switch', label: '坐标盒', value: boundingBoxEnabled.value, event: 'bounding-box' },
            { kind: 'switch', label: '矿区边界', value: boundaryEnabled.value, event: 'boundary' },
            { kind: 'switch', label: '地层图例', value: legendEnabled.value, event: 'legend' },
            {
                kind: 'switch', label: lodEnabled.value
                    ? `LOD 优化（远处低模 ${lodController?.lowActiveCount ?? 0}/${lodController?.availableCount ?? 0}）`
                    : 'LOD 优化（远处自动低模）',
                value: lodEnabled.value, event: 'lod',
            },
            {
                kind: 'color', label: '背景颜色', value: sceneStore.sceneBackground,
                presets: [
                    { value: '#101512', label: '默认（深墨绿）' },
                    { value: '#0d1b2a', label: '深海蓝' },
                    { value: '#1f2328', label: '石墨' },
                    { value: '#2a231c', label: '暖褐' },
                    { value: '#dfe3e0', label: '浅灰（出图）' },
                    { value: '#f7f7f5', label: '纯白（出图）' },
                ],
                event: 'scene-background',
            },
            ...(boundaryEnabled.value && !boundariesData.value
                ? [{ kind: 'note' as const, text: '矿区边界数据尚未加载（仅项目模式可用）。', warn: true }]
                : []),
        ],
    },
    {
        key: 'measure', label: '测量', icon: 'Aim', engaged: toolState.value.measureEnabled,
        controls: [
            { kind: 'switch', label: '启用测量', value: toolState.value.measureEnabled, event: 'measure' },
            {
                kind: 'readout', label: '最近工程距离',
                value: lastMeasurementDistance.value === null
                    ? '—' : `${lastMeasurementDistance.value.toFixed(2)} m`
            },
            { kind: 'readout', label: '坐标基准', value: measurementBasisLabel.value },
            { kind: 'readout', label: '历史记录', value: `${measurements.value.length} 条` },
            {
                kind: 'action', label: '清空测量', icon: 'Delete', event: 'clear-measurements',
                disabled: !measurements.value.length
            },
            { kind: 'note', text: '开启后依次点击两点量距；端点工程坐标与工程距离显示在视口左上角（式 5-2 口径）。' },
        ],
    },
    {
        key: 'annotation', label: '标注', icon: 'EditPen', engaged: toolState.value.annotationEnabled,
        controls: [
            { kind: 'switch', label: '启用标注', value: toolState.value.annotationEnabled, event: 'annotation' },
            { kind: 'action', label: '清空标注', icon: 'Delete', event: 'clear-annotations' },
            { kind: 'note', text: '开启后点击场景中的点位即可输入标注文字。' },
        ],
    },
    {
        key: 'analysis', label: '分析', icon: 'DataAnalysis',
        engaged: sectionPicking.value || sectionLineEditing.value,
        controls: [
            {
                kind: 'action',
                label: sectionPicking.value ? '勘探线剖面（点击场景取点）' : '勘探线剖面',
                icon: 'DataLine', event: 'section', primary: true,
            },
            { kind: 'note', text: '依次点击两点定义勘探线；第一点仅预览，第二点提交完整 A/B。端点可拖拽，参数在右侧编辑。' },
            ...(sectionPicking.value
                ? [{ kind: 'note' as const, text: '正在选点：单击场景拾取 A、B；再次点击上方按钮取消。' }]
                : []),
            {
                kind: 'action', label: sceneStore.volumeComputing ? '体积计算中...' : '计算分层体积',
                icon: 'Box', event: 'compute-volume', disabled: sceneStore.volumeComputing,
            },
            {
                kind: 'switch', label: contourEnabled.value ? `等值线：${currentContourLayer.value || '无'}` : '地层埋深等值线',
                value: contourEnabled.value, event: 'contours',
                disabled: !contourLayerNames.value.length || contourLoading.value,
            },
            {
                kind: 'action', label: '切换等值线地层',
                icon: 'Refresh', event: 'contour-cycle',
                disabled: !contourLayerNames.value.length || contourLoading.value,
            },
            ...(contourEnabled.value && contourData.value
                ? [{
                    kind: 'stats' as const,
                    items: [
                        { label: '埋深范围', value: `${contourData.value.levels[0]}~${contourData.value.levels[contourData.value.levels.length - 1]} m` },
                        { label: '等值线级数', value: String(contourData.value.levels.length) },
                        { label: '样本钻孔', value: String(contourData.value.sample_count) },
                    ],
                }]
                : []),
            ...(contourEnabled.value && contourData.value && !contourData.value.levels.length
                ? [{ kind: 'note' as const, text: `「${currentContourLayer.value}」埋深恒定（如顶层埋深为 0），无等值线；点击“切换等值线地层”换一层。`, warn: true }]
                : []),
            ...(contourEnabled.value && !isProjectMode.value
                ? [{ kind: 'note' as const, text: '等值线需要项目模式（本地演示无钻孔库）。', warn: true }]
                : []),
            {
                kind: 'switch', label: basemapEnabled.value ? '地形底图' : '地形底图（DEM 预处理后可用）',
                value: basemapEnabled.value, event: 'basemap', disabled: !basemapMeta.value,
            },
            ...(basemapEnabled.value
                ? [{
                    kind: 'slider' as const, label: '底图透明度', value: basemapOpacity.value,
                    display: `${Math.round(basemapOpacity.value * 100)}%`, min: 0.1, max: 1, step: 0.05,
                    event: 'basemap-opacity',
                }]
                : []),
            ...(basemapEnabled.value && !basemapMeta.value
                ? [{ kind: 'note' as const, text: '尚未生成底图：运行 backend/scripts/preprocess_basemap.py 预处理 DEM。', warn: true }]
                : []),
        ],
    },
])

/**
 * 二期.5 统一入口：同一功能只保留一个位置。
 * - 剖面 → 底部分析区「剖面填充」页签；
 * - 虚拟孔 → 底部分析区「虚拟钻孔」页签；
 * - 测距 → 顶栏「测量」模式；
 * - 书签 → 剖面页签左侧操作区。
 * 旧工具箱分组保留在 allToolGroups 中（代码不删），默认不渲染。
 */
const toolGroups = computed(() => allToolGroups.value.filter(group =>
    !LEGACY_TOOL_GROUPS.has(group.key)))

function onToolEvent(event: string, payload?: any) {
    switch (event) {
        case 'rail-toggle':
            if (payload === 'section') {
                // 导轨一键开关：开启时构建填充面，关闭时全链路释放
                sectionStore.setEnabled(!sectionEnabled.value)
            }
            break
        case 'section-toggle': sectionStore.setEnabled(Boolean(payload)); break
        case 'section-line-edit': sectionStore.setLineEditing(Boolean(payload)); break
        case 'section-retained': sectionStore.setRetainedSide(payload === 'RIGHT' ? 'RIGHT' : 'LEFT'); break
        case 'load-file': fileInputRef.value?.click(); break
        case 'reset-camera': resetCamera(); break
        case 'projection-ortho':
            styles.updateViewport({ projection: payload ? 'orthographic' : 'perspective' })
            break
        case 'view-preset':
            if (['top', 'bottom', 'front', 'back', 'left', 'right'].includes(String(payload))) {
                applyViewPreset(String(payload) as ViewPreset)
            }
            break
        case 'rotate-x': onRotateXAxisToggle(payload); break
        case 'explode': toggleStratumExplode(); break
        case 'explode-gap': onExplodeGapChange(payload); break
        case 'show-edges': sceneStore.setShowEdges(Boolean(payload)); break
        case 'clip': toggleClipTool(); break
        case 'clip-axis': setClipAxis(payload); break
        case 'clip-height': onClipHeightChange(payload); break
        case 'clip-keep': setClipKeepLower(payload === 'lower'); break
        case 'hover': toggleHoverEffect(); break
        case 'outline': toggleOutline(); break
        case 'bounding-box': toggleBoundingBox(); break
        case 'boundary': boundaryEnabled.value = Boolean(payload); break
        case 'legend': legendEnabled.value = Boolean(payload); break
        case 'lod': lodEnabled.value = Boolean(payload); break
        case 'measure': toggleMeasureTool(); break
        case 'clear-measurements': clearMeasurements(); break
        case 'annotation': toggleAnnotationTool(); break
        case 'clear-annotations': clearAnnotations(); break
        case 'virtual-borehole': toggleVirtualBorehole(); break
        case 'section': toggleSectionTool(); break
        case 'compute-volume': computeStratumVolumes(); break
        case 'contours':
            contourEnabled.value = Boolean(payload)
            contourOverlay?.setVisible(contourEnabled.value)
            if (contourEnabled.value && !contourData.value) void refreshContours()
            break
        case 'contour-cycle': cycleContourLayer(); break
        case 'basemap': basemapEnabled.value = Boolean(payload); break
        case 'basemap-opacity': basemapOpacity.value = Number(payload) || 0.8; break
        case 'vertical-scale': sceneStore.setVerticalScale(Number(payload)); break
        case 'vertical-scale-preset': sceneStore.setVerticalScale(Number(payload)); break
        case 'scene-background': sceneStore.setSceneBackground(String(payload || SCENE_BACKGROUND_DEFAULT)); break
    }
}

function setClipAxis(axis: 'x' | 'y' | 'z') {
    sceneStore.setClipAxis(axis)
}

function setClipKeepLower(value: boolean | string | number) {
    sceneStore.setClipKeepLower(Boolean(value))
}

function clearMeasurements() {
    sceneStore.clearMeasurements()
    measureTool?.clear()
}

/** V2：Esc 取消尚未完成的测距拾取（已完成记录保持不变） */
function cancelMeasurePending() {
    return measureTool?.cancelPending() ?? false
}

function clearAnnotations() {
    const serverIds = [...annotationServerIds.values()]
    annotationTool?.clear()
    annotationServerIds.clear()
    syncAnnotationsFromTool()
    // 项目模式下同步删除服务端持久化记录（Java 项目没有首版标注接口）
    if (isProjectMode.value && !workContextStore.isJava) {
        for (const id of serverIds) {
            void workspaceApi.deleteAnnotation(id).catch(() => { /* 单条失败不阻塞 */ })
        }
    }
}

// ==================== 标注持久化与镜像同步 ====================

// 本地标注 id → 服务端记录 id
const annotationServerIds = new Map<string, string>()
let restoringAnnotations = false

function syncAnnotationsFromTool() {
    const records = (annotationTool?.getResults() ?? []).map(item => ({
        id: item.id,
        text: item.text,
        position: { x: item.position.x, y: item.position.y, z: item.position.z },
        createdAt: item.createdAt,
        serverId: annotationServerIds.get(item.id) ?? null,
    }))
    sceneStore.setAnnotations(records)
}

/** 投影坐标(米) → 场景世界坐标，用于恢复持久化标注 */
function projectPointToWorld(x: number, y: number, z: number) {
    const origin = coordinateOrigin.value
    if (!origin) return new THREE.Vector3(x, y, z)
    return new THREE.Vector3(x - origin.x, (z - origin.z) * verticalScale.value, -(y - origin.y))
}

async function persistAnnotation(result: AnnotationResult) {
    // 标注持久化是首版 FastAPI 能力；Java 项目只保留会话内标注
    if (!isProjectMode.value || workContextStore.isJava || restoringAnnotations) return
    const projected = worldPointToProject(result.position)
    try {
        const created = await workspaceApi.createAnnotation(String(route.params.projectId), {
            title: result.text,
            position_x: projected.x,
            position_y: projected.y,
            position_z: projected.z,
        })
        if (created) {
            annotationServerIds.set(result.id, created.id)
            syncAnnotationsFromTool()
        }
    } catch { /* 持久化失败保留本地标注 */ }
}

async function loadPersistedAnnotations() {
    if (!isProjectMode.value || workContextStore.isJava || !annotationTool) return
    try {
        const records = await workspaceApi.listAnnotations(String(route.params.projectId))
        restoringAnnotations = true
        for (const record of records) {
            const world = projectPointToWorld(record.position_x, record.position_y, record.position_z)
            const local = annotationTool.addAnnotation(world, record.title)
            if (local) annotationServerIds.set(local.id, record.id)
        }
    } catch { /* 拉取失败按无标注处理 */ }
    finally {
        restoringAnnotations = false
        syncAnnotationsFromTool()
    }
}

function confirmAnnotation() {
    if (!annotationDraft.value.text.trim()) return
    annotationTool?.addAnnotation(
        new THREE.Vector3(annotationDraft.value.x, annotationDraft.value.y, annotationDraft.value.z),
        annotationDraft.value.text,
    )
    annotationDraft.value.visible = false
}

function cancelAnnotation() {
    annotationDraft.value.visible = false
    annotationDraft.value.text = ''
}

// ==================== Scene Initialization ====================

async function initScene() {
    if (!canvasRef.value || !containerRef.value) return

    const { width, height } = containerRef.value.getBoundingClientRect()

    sceneManager = new SceneManager()
    // 应用统一设置里的背景/网格开关；后续变更由 watcher 同步
    sceneManager.setBackground(backgroundEnabled.value ? sceneStore.sceneBackground : null)
    sceneManager.setGridVisible(gridVisible.value)
    cameraManager = new CameraManager(width / height)
    rendererManager = new RendererManager(canvasRef.value)
    rendererManager.setOutlineEnabled(outlineEnabled.value)
    rendererManager.resize(width, height)
    controlsManager = new ControlsManager(cameraManager.camera, canvasRef.value)
    lightManager = new LightManager(sceneManager.scene)
    modelManager = new ModelManager(sceneManager)
    highlightManager = new HighlightManager()
    layerManager = new LayerManager(modelManager)
    scalarColoringManager = new ScalarColoringManager()
    scalarColoringManager.setModelManager(modelManager)
    clipTool = new ClipTool(
        rendererManager.renderer,
        sceneManager.scene,
        {
            onPlane: plane => {
                if (axialPlane === plane) return
                axialPlane = plane
                applyStyles()
            },
            onPositionChange: (position) => { sceneStore.setClipHeight(position) },
            onRangeChange: (min, max) => {
                clipRange.value = { min, max }
                sceneStore.setClipRange(min, max, toolState.value.clipAxis)
                const span = Math.max(1, max - min)
                clipStep.value = Math.max(0.1, Number((span / 200).toFixed(2)))
            },
        }
    )
    measureTool = new MeasureTool(sceneManager.scene, cameraManager.camera, canvasRef.value)
    // 测距完成时按“当前项目/版本原点 + 当前竖向倍率”反算工程坐标（式 5-2）
    measureTool.setEngineeringBasisProvider(resolveEngineeringBasis)
    annotationTool = new AnnotationTool(sceneManager.scene, cameraManager.camera, canvasRef.value)
    stratumExplodeTool = new StratumExplodeTool(modelManager, { gap: toolState.value.explodeGap })

    boundaryOverlay = new BoundaryOverlay()
    sceneManager.scene.add(boundaryOverlay.group)

    contourOverlay = new ContourOverlay()
    sceneManager.scene.add(contourOverlay.group)

    lodController = new StratumLodController(cameraManager.camera)
    lodController.onChange = root => {
        layerManager.geometryChanged(root)
        applyStyles()
    }

    basemapOverlay = new BasemapOverlay()
    sceneManager.scene.add(basemapOverlay.group)

    if (toolState.value.clipHeight !== 0) {
        clipTool.setHeight(toolState.value.clipHeight)
    }

    selectionManager = new SelectionManager(
        cameraManager.camera,
        sceneManager.scene,
        canvasRef.value,
        highlightManager,
        (obj, point, pick) => {
            if (obj) {
                const id = obj.userData.modelId ?? obj.userData.id
                const root = modelManager.getModel(id)?.object
                if (root?.userData.resourceKey) resources.target = root.userData.resourceKey
                sceneStore.selectObject({
                    id,
                    name: obj.userData.name,
                    type: obj.userData.type,
                    data: obj.userData.boreholeData || obj.userData.modelData || obj.userData.sectionData || {},
                })
                rendererManager?.setOutlineSelectedObjects([obj])
                // 剖面填充对象：点击高亮同步到二维剖面图（来源记为三维侧）
                if (obj.userData.type === 'section-fill') {
                    const code = String(obj.userData.objectCode)
                    // P6d：三维拾取剖面点 Q → s = clamp((Q.xy − A)·u, 0, L)
                    // 目标与已算不一致（stale）时旧填充暂禁跨平面拾取，只选层不伪造里程。
                    const result = sectionStore.result
                    if (point && result && !sectionStore.stale && linkStore.tool === 'section') {
                        const projected = worldPointToProject(point)
                        const projection = projectPointToSection(result.a, result.b, {
                            x: projected.x, y: projected.y,
                        })
                        linkStore.seek(projection.s, 'scene3d')
                    }
                    linkStore.pin(code, 'scene3d')
                } else if (linkStore.tool === 'section' && sectionStore.result) {
                    // 未落在剖面上的模型拾取只选层、不伪造里程（以 objectCode 对齐 A.code）
                    const matched = matchSectionObjectByScene(obj, pick)
                    if (matched) {
                        linkStore.pin(matched, 'scene3d')
                    } else if (sectionHighlighted.value) {
                        sectionStore.setHighlighted(null)
                    }
                } else if (sectionHighlighted.value) {
                    sectionStore.setHighlighted(null)
                }
            } else {
                resources.target = resources.kind
                sceneStore.selectObject(null)
                rendererManager?.setOutlineSelectedObjects([])
                if (sectionHighlighted.value) sectionStore.setHighlighted(null)
                linkStore.pin(null, 'scene3d')
            }
            // HighlightManager 会临时替换材质；替换后需要把保留侧裁剪重新挂上
            sectionLineManager?.refreshModels()
            // GPU 沉陷着色挂在材质上：高亮替换材质后要把位移/色带注入补到新材质，
            // 否则选中/悬停时模型会瞬间回到"未变形"状态。CPU 路径此调用为空操作。
            settlementManager?.syncGpuMaterials()
        },
        (obj, event, point, pick) => {
            updateSceneSectionHover(event ? obj : null, point, pick)
            updateSettlementHover(event ? obj : null, point)
            if (!containerRef.value || !obj || !event) {
                hoverLabel.value.visible = false
                hoverCard.value.visible = false
                surfacePoint = null
                return
            }
            // 记录表面交点作为坐标读数的高程来源
            if (point) {
                surfacePoint = point
                surfacePointAt = performance.now()
            }
            const name = String(obj.userData?.name || obj.name || '').trim()
            if (!name || !hoverLabelEnabled.value) {
                hoverLabel.value.visible = false
                hoverCard.value.visible = false
                return
            }
            const rect = containerRef.value.getBoundingClientRect()
            // 预估卡片尺寸后做边界避让：靠近右/下边缘时翻到鼠标另一侧。
            const cardWidth = 320
            const cardHeight = 220
            let x = event.clientX - rect.left + 16
            let y = event.clientY - rect.top + 16
            if (x + cardWidth > rect.width) x = Math.max(8, event.clientX - rect.left - cardWidth - 12)
            if (y + cardHeight > rect.height) y = Math.max(8, event.clientY - rect.top - cardHeight - 12)
            hoverLabel.value.visible = true
            hoverLabel.value.name = name
            hoverLabel.value.detail = hoverLabelDetail(obj, point ?? null, pick)
            hoverLabel.value.x = x
            hoverLabel.value.y = y
            updateHoverCard(obj, point ?? null, pick)
            hoverCard.value.x = x
            hoverCard.value.y = y
            // 悬停同样会临时替换材质，补注入 GPU 沉陷位移/色带
            settlementManager?.syncGpuMaterials()
        }
    )
    selectionManager.setHoverEnabled(hoverLabelEnabled.value)
    refreshSelectionPickTargets()

    controlsManager.controls.addEventListener('start', onControlStart)
    controlsManager.controls.addEventListener('end', onControlEnd)

    // 坐标读数：指针在画布内移动时更新状态栏 X/Y/Z
    canvasRef.value.addEventListener('pointermove', onCanvasPointerMove)
    canvasRef.value.addEventListener('pointerleave', onCanvasPointerLeave)

    resizeObserver = new ResizeObserver(() => {
        if (!containerRef.value) return
        const { width: w, height: h } = containerRef.value.getBoundingClientRect()
        rendererManager.resize(w, h)
        cameraManager.updateAspect(w, h)
    })
    resizeObserver.observe(containerRef.value)

    rotateXAxisEnabled.value = sceneManager.isGeoRootRotationXEnabled()
    axisGizmoTool = new AxisGizmoTool(rendererManager.renderer, cameraManager.camera, sceneManager.geoRoot, {
        size: 110,
        padding: 12,
    })

    boundingBoxTool = new BoundingBoxTool(sceneManager.scene, modelManager, cameraManager.camera, canvasRef.value,
        () => coordinateOrigin.value, () => verticalScale.value)

    syncToolRuntimeState()
    // P5-3b：个人配置里的投影模式在工具就绪后统一应用（初始默认透视无需切换）。
    applyProjectionMode(viewportSettings.value.projection)
    applyStatsPause()
    syncCameraInfo()
    // 恢复项目持久化标注（项目模式）
    void loadPersistedAnnotations()
    // 沉陷 GPU 能力：面板据此启用/禁用入口；未启用时不发任何沉陷场请求。
    detectSettlementGpuSupport()

    // 远程控制桥:开发环境或 URL 带 ?remote=1 时,把场景引擎暴露给
    // 控制台/自动化脚本(相机球坐标定位、地层颜色、剖切/炸开、PNG 截图导出等),
    // 例:__geomine.setView({ azimuth: 45, elevation: 35 }) / __geomine.capture({ background: '#ffffff' })
    disposeRemoteBridge = installRemoteControl({
        sceneManager, cameraManager, rendererManager, controlsManager, modelManager,
        getClipTool: () => clipTool,
        getExplodeTool: () => stratumExplodeTool,
        getGizmoTool: () => axisGizmoTool,
        getSceneStore: () => sceneStore,
        getSettlementStore: () => settlementStore,
        getSettlementManager: () => settlementManager,
        getScalarManager: () => scalarColoringManager,
        getSceneLabels: () => sceneLabels.value,
        getHoverCard: () => hoverCard.value,
        getVisualPreferencesStore: () => styles,
        getResourceStore: () => resources,
        getSectionStore: () => sectionStore,
        getSectionFillManager: () => sectionFillManager,
        getSectionLineManager: () => sectionLineManager,
        getAxialCapManager: () => axialCapManager,
        getBookmarkStore: () => bookmarkStore,
        getWorkContextStore: () => workContextStore,
        getWorkspaceStore: () => workspaceStore,
        getAnalysisLinkStore: () => linkStore,
        getMeasureTool: () => measureTool,
        getVirtualBoreholeStore: () => virtualBoreholeStore,
        getAnalysisToolStore: () => analysisToolStore,
        getBvhStats,
        getViewportHud: () => viewportHud,
        applyViewPreset: (preset: string) => applyViewPreset(preset as ViewPreset),
        getAnimationStore: () => animationStore,
        getStatisticsStore: () => statisticsStore,
        isRenderActive: () => isAnimating,
        isPickingEnabled: () => Boolean(controlsManager?.controls.enabled !== false && selectionManager?.isInteractive?.()),
        captureSweepFrame,
    })

    // F3 书签：场景就绪后把“读当前视图/写回视图”注册给 bookmark store。
    // 若 URL 对应的项目有上次保存的视图，store 会在这里触发自动恢复。
    bookmarkStore.attachViewBridge({
        capture: captureBookmarkView,
        restore: restoreBookmarkView,
    })
}

// ==================== Watchers ====================

watch(layerVisible, (val) => {
    layerManager.setLayerVisible('stratum', val.stratum)
    layerManager.setLayerVisible('borehole', val.borehole)
    layerManager.setLayerVisible('workingface', val.workingface)
    layerManager.setLayerVisible('roadway', val.roadway)
    // 模型级显隐要再叠一次，避免图层整体开/关覆盖掉「辅助模型」三开关
    applyModelVisibility()
    applyStyles()
}, { deep: true })

// 单模型显隐：资源面板「合并地层 / 巷道 / 工作面」三个独立开关
watch(() => sceneStore.modelVisibility, () => {
    applyModelVisibility()
    applyStyles()
}, { deep: true })

// 剖切语义互斥：轴向三轴剖切（封口面）与剖面填充面（任意剖面线）
// 只能有一个生效，避免两套裁剪平面叠加。
watch(() => toolState.value.clipEnabled, (enabled) => {
    if (!enabled) return
    if (sectionStore.enabled) sectionStore.setEnabled(false)
    if (sectionStore.picking) deactivateSection()
})

watch(showEdges, (visible) => {
    layerManager.setLayerEdgesVisible('stratum', visible)
    applyStyles()
})

// 统一设置：背景色 + 背景开关 + 网格开关 + 悬停标签即时生效
watch([() => sceneStore.sceneBackground, backgroundEnabled], ([hex, enabled]) => {
    sceneManager?.setBackground(enabled ? hex : null)
})

watch(gridVisible, (visible) => {
    sceneManager?.setGridVisible(visible)
})

watch(hoverLabelEnabled, (enabled) => {
    selectionManager?.setHoverEnabled(enabled)
    if (!enabled) hideHoverLabel()
})

watch(stratumLayers, (layers) => {
    for (const layer of layers) {
        applyStratumLayerControl(layer)
    }
}, { deep: true })

// 一级图层整体透明度:钻孔/工作面/巷道直接刷材质,地层复用单元控制逻辑
watch(groupOpacity, () => {
    applyGroupOpacityToModels()
    applyStyles()
    for (const layer of stratumLayers.value) {
        applyStratumLayerControl(layer)
    }
}, { deep: true })

watch(coordinateOrigin, (origin) => {
    if (!origin || !modelManager) return
    for (const model of modelManager.getModelsByType('stratum')) {
        if (model.object.userData.coordinateMode !== 'projected') {
            alignProjectedModel(model.object)
        }
    }
    boundingBoxTool?.refresh()
    rebuildBoundaryOverlay()
    rebuildContourOverlay()
    rebuildBasemap()
    void ensureBoundaries()
    void ensureBasemapMeta()
    // 原点变化会改变封口面的显示坐标
    scheduleAxialCap()
})

// 沉陷对比：启用 → 从 Java 读 manifest/float32 并上 GPU；关闭 → 释放纹理、恢复材质。
watch(() => settlementStore.enabled, async (enabled) => {
    applyStyles()
    if (!enabled) {
        // |dz| 标量着色在退出沉陷后仍需逐层最大 |dz|：释放 GPU 但保留 CPU 数组。
        if (usesSettlementScalar(styles.preferences.scalarColoring)) {
            settlementManager?.releaseRenderBinding()
        } else {
            settlementManager?.detach()
        }
        settlementStore.clearBind()
        settlementStore.clearProfile()
        // 释放后再刷一次，确保标量顶点色按 CPU 数据恢复、P4 着色器注入已摘除。
        applyStyles()
        return
    }
    const ok = await ensureSettlementField()
    if (ok && isContextCurrent()) {
        syncSettlementBinding()
    }
})

// 阶段/夸大/着色/基线：只改 uniform，不碰基线 position，也不移动相机。
watch(
    () => [settlementStore.stageIndex, settlementStore.exaggeration,
        settlementStore.colorMode, settlementStore.baselineCompare] as const,
    ([stage, ex, mode, baseline]) => {
        if (!settlementManager || !settlementStore.enabled) return
        settlementManager.setStage(stage)
        settlementManager.setExaggeration(ex)
        settlementManager.setColorMode(mode)
        settlementManager.setBaselineCompare(baseline)
        settlementStore.setGpuInfo(settlementManager.gpuStats, settlementManager.appliedMaxDz)
        if (toolState.value.clipEnabled) syncToolRuntimeState()
    },
)

// 剖面填充面：启用 → 拉数据并重建网格；关闭 → 释放（renderer.info 数目不增长）。
// 按对象显隐/透明度/高亮变化 → 同步到三维材质，二维图读同一份 store。
watch(sectionEnabled, (on) => {
    if (on) {
        enableSectionFill()
    } else {
        // 无论开关由谁改写（左侧工具总开关、右侧 el-switch v-model、轴切互斥），
        // 关闭时都收敛到同一不变量：无填充面、无线框/手柄、无保留侧裁剪。
        sectionStore.setLineEditing(false)
        disableSectionFill()
    }
})

// F3：拖动剖面线后 store 会把新响应写进 result，这里重建三维填充面。
// 用 lastBuiltSectionResult 去重，避免 enableSectionFill 与 watcher 各建一次。
watch(() => sectionStore.result, (next) => {
    if (!next || next === lastBuiltSectionResult || !sectionEnabled.value) return
    // P6d 性能：填充面重建（earcut/几何上传）与主图/厚度图错帧执行
    scheduleFrameTask('section-fill', () => {
        if (sectionStore.result !== next || !sectionEnabled.value || !isContextCurrent()) return
        const resolved = resolveSectionOrigin()
        if (!resolved) {
            sectionStore.ringError = '缺少工程原点：无法重建剖面填充面'
            return
        }
        try {
            buildSectionFill(next, resolved.origin, resolved.source)
        } catch (err) {
            console.error('[SceneCanvas] 剖面填充面重建失败', err)
            sectionStore.ringError = err instanceof Error ? err.message : String(err)
        }
    }, { priority: 1 })
})

watch([sectionEnabled, sectionLineEditing], () => { syncSectionLineManager() })

watch(sectionPicking, (picking) => {
    selectionManager?.setEnabled(!(picking || toolState.value.measureEnabled || toolState.value.annotationEnabled))
    canvasRef.value?.style.setProperty('cursor', picking ? 'crosshair' : '')
    if (!picking) { clearSectionOverlay(); sectionWorldA.value = null; sectionWorldB.value = null }
})

watch(() => sectionStore.result?.zRangeM, () => { syncSectionLineManager() }, { deep: true })
watch(coordinateOrigin, () => { syncSectionLineManager() }, { deep: true })

// 线状态变化（拖动/书签恢复/重置）同步到三维手柄与裁剪平面
watch(sectionLine, () => {
    if (!sectionLineManager) return
    sectionLineManager.clippingEnabled = sectionEnabled.value
    sectionLineManager.setLine(sectionStore.line.a, sectionStore.line.b)
    sectionLineManager.setRetainedSide(sectionStore.line.retainedSide)
    syncSectionOverlay()
}, { deep: true })

// P6d：已算结果/代次/游标/选层变化时同步三维参考线、旧填充提示与里程游标
watch(
    () => [
        sectionStore.result, sectionStore.sessionEpoch, sectionStore.stale,
        linkStore.effectiveS, linkStore.readout.topM, linkStore.readout.bottomM,
        linkStore.readout.layerCode,
    ] as const,
    () => { syncSectionOverlay() },
)

// 会话代次变化：取消封口回调等异步计划，晚到结果不得回写
watch(() => sectionStore.sessionEpoch, () => {
    cancelFrameTask('section-fill')
    if (axialCapTimer) {
        clearTimeout(axialCapTimer)
        axialCapTimer = null
    }
    axialCapToken += 1
})

// 播放剖面扫掠时自动展开底栏（即使通过远程桥直接触发动画）
watch(() => animationStore.sweep.playing, (playing) => {
    if (playing && animationStore.sweep.target === 'section' && !workspaceStore.bottomVisible) {
        workspaceStore.openDock('section')
    }
})

watch(() => linkStore.objectStatesEffective, () => {
    if (!sectionFillManager) return
    sectionFillManager.applyAllStates(linkStore.objectStatesEffective)
}, { deep: true })

watch(sectionHighlighted, (code) => {
    sectionFillManager?.setHighlighted(code)
})

// 竖向夸张：全场景统一乘在 geoRoot 上。
// 各模型已自带基准倍数(metadata.vertical_scale, 通常 20),这里再乘一个倍率,
// 所以一次调整能同时作用于分层、钻孔、井巷与沉陷位移,不会双重缩放。
watch(verticalScale, (value) => {
    const base = coordinateOrigin.value?.verticalScale || BOREHOLE_VERTICAL_SCALE
    sceneManager?.setVerticalScaleMultiplier(value / base)
    // 世界空间的范围与位移随比例变化
    boundingBoxTool?.refresh()
    stratumExplodeTool?.sync()
    if (toolState.value.clipEnabled) syncToolRuntimeState()
    // 刻意**不**自动重新取景:若相机随比例一起退后,模型看上去大小不变,
    // 滑块就失去意义了。需要时用户点工具箱里的“重置视角”。
    sectionLineManager?.refreshPlane()
    scheduleAxialCap()
})

watch(() => toolState.value.clipHeight, (height) => {
    if (clipTool && Math.abs(clipTool.getHeight() - height) > 1e-6) {
        clipTool.setHeight(height)
    }
})

watch(() => toolState.value.explodeGap, (gap) => {
    stratumExplodeTool?.setGap(gap)
})

watch(
    () => ({
        clipEnabled: toolState.value.clipEnabled,
        measureEnabled: toolState.value.measureEnabled,
        annotationEnabled: toolState.value.annotationEnabled,
        clipHeight: toolState.value.clipHeight,
        clipAxis: toolState.value.clipAxis,
        clipKeepLower: toolState.value.clipKeepLower,
    }),
    () => { syncToolRuntimeState() },
    { deep: true }
)

// 轴向剖切封口面：剖切开关/轴/位置/保留侧任一变化都重建（节流合并拖动帧）。
// 注册在 syncToolRuntimeState 之后，保证 clipTool 的平面已更新。
watch(
    () => [toolState.value.clipEnabled, toolState.value.clipAxis,
        toolState.value.clipHeight, toolState.value.clipKeepLower] as const,
    ([enabled]) => { scheduleAxialCap(enabled ? 60 : 0) },
)

// V2 剖切面板的「封口」开关：关闭只释放封口面，裁切平面与范围不变。
watch(() => sceneStore.clipCapEnabled, () => {
    scheduleAxialCap(0)
})

// 面板（柱状图等）请求聚焦某个地层
watch(() => sceneStore.focusRequest, (req) => {
    if (req) {
        focusStratum(req.layerName)
    }
})

// 管理面板请求单条删除测量：移除图元 + 同步记录列表
watch(() => sceneStore.measurementRemoveRequest, (req) => {
    if (!req) return
    measureTool?.remove(req.id)
    sceneStore.removeMeasurement(req.id)
})

// V2 测距面板「清空」：同时释放场景中的测线与记录
watch(() => sceneStore.measurementClearRequest, (seq) => {
    if (!seq) return
    measureTool?.clear()
    sceneStore.clearMeasurements()
})

// V2 工具开关关闭测距：取消尚未完成的第一点拾取，已完成记录保留
watch(() => sceneStore.measureCancelRequest, () => {
    measureTool?.cancelPending()
    hideHoverLabel()
})

// P6e：底栏/右栏点测量记录 → 三维线段高亮；删除/清空同步取消高亮
watch(() => sceneStore.measurementHighlightedId, (id) => {
    measureTool?.setHighlighted(id)
})

// P6e：沉陷共享 s 三维游标跟随图表/三维悬停与剖线/倍率变化
watch(
    () => [settlementStore.hoverS, settlementStore.hoverOrigin, settlementStore.enabled,
        sectionStore.line.a.x, sectionStore.line.a.y, sectionStore.line.b.x, sectionStore.line.b.y,
        verticalScale.value, coordinateOrigin.value, sectionStore.result?.zRangeM] as const,
    () => { updateSettlementCursor() },
)
watch(() => settlementStore.enabled, (enabled) => {
    if (!enabled) {
        if (settlementStore.hoverS !== null) settlementStore.setHoverS(null, 'system')
        clearSettlementCursor()
    }
})

// 管理面板请求单条删除标注：移除图元 + 同步镜像 + 删除服务端记录
watch(() => sceneStore.annotationRemoveRequest, (req) => {
    if (!req) return
    const serverId = annotationServerIds.get(req.id)
        ?? sceneStore.annotations.find(item => item.id === req.id)?.serverId
        ?? null
    annotationTool?.remove(req.id)
    annotationServerIds.delete(req.id)
    syncAnnotationsFromTool()
    if (serverId && isProjectMode.value) {
        void workspaceApi.deleteAnnotation(serverId).catch(() => { /* 忽略单条失败 */ })
    }
})

// ==================== P5-3b Watchers（投影 / 扫掠 / 阶段动画） ====================

// 投影模式切换：同步相机、控制器与全部相机消费者，保持目标点与可视范围连续。
watch(() => viewportSettings.value.projection, (mode) => {
    applyProjectionMode(mode === 'orthographic' ? 'orthographic' : 'perspective')
})

// 叠加层开关/动画速度变化后强制刷新一次 HUD。
watch(viewportSettings, () => {
    viewportHudAt = 0
    viewportHudSignature = ''
}, { deep: true })

// 扫掠参数变化后下一帧立即生效（HUD 与面板读数同步）。
watch(() => animationStore.sweep.resetSeq, () => {
    resetSweepToOrigin()
})

// 三轴剖切开启：初始化 clip 扫掠默认范围（当前裁剪轴的最小→最大）；关闭时清理并停止。
watch(() => toolState.value.clipEnabled, async (enabled) => {
    if (enabled) {
        await nextTick()
        if (!toolState.value.clipEnabled) return
        if (animationStore.sweep.target === 'section') {
            const sweep = animationStore.sweep
            if (sweep.originalA && sweep.originalB && Math.abs(sweep.current) > 1e-9) {
                applyingSectionSweep = true
                try {
                    sectionStore.setLine({ ...sweep.originalA }, { ...sweep.originalB })
                } finally {
                    applyingSectionSweep = false
                }
            }
            animationStore.clearSweep()
        }
        if (animationStore.sweep.target !== 'clip') {
            const range = clipTool?.getRange() ?? { min: clipRange.value.min, max: clipRange.value.max }
            const current = clipTool?.getPosition() ?? toolState.value.clipHeight
            const span = Math.max(1, range.max - range.min)
            animationStore.configureClip({
                start: range.min,
                end: range.max,
                step: Number((span / 60).toFixed(3)),
                current,
                resetValue: current,
            })
        }
    } else if (animationStore.sweep.target === 'clip') {
        animationStore.clearSweep()
    }
})

// 勘探线剖面工具开启：初始化垂直剖面线扫掠范围；关闭时停止并恢复原始剖面线（无残留）。
watch(() => analysisToolStore.enabledState.section, async (enabled) => {
    if (enabled) {
        await nextTick()
        if (!analysisToolStore.enabledState.section || toolState.value.clipEnabled) return
        if (animationStore.sweep.target !== 'section') configureSectionSweepDefaults()
    } else if (animationStore.sweep.target === 'section') {
        const sweep = animationStore.sweep
        animationStore.setPlaying(false)
        if (sweep.originalA && sweep.originalB && Math.abs(sweep.current) > 1e-9) {
            applyingSectionSweep = true
            try {
                sectionStore.setLine({ ...sweep.originalA }, { ...sweep.originalB })
            } finally {
                applyingSectionSweep = false
            }
        }
        animationStore.clearSweep()
    }
})

// 外部手工修改剖面线时，把扫掠零点跟随到新线，避免复位回到旧位置。
watch(statsVisible, () => {
    // 切统计：暂停场景渲染/拾取；剖面播放与调度的静止由 analysisLinkStore 的模块监听处理
    applyStatsPause()
})

// P6f：切版本/切上下文时立即取消帧导出并标记丢弃恢复动作
watch(() => workContextStore.contextKey, (key) => {
    if (frameExportAbort && key !== frameExportContextKey) {
        try { frameExportAbort.abort() } catch { /* ignore */ }
    }
})

watch(
    () => [sectionStore.line.a.x, sectionStore.line.a.y, sectionStore.line.b.x, sectionStore.line.b.y] as const,
    ([ax, ay, bx, by]) => {
        if (applyingSectionSweep) return
        // P6c：基准线由同屏联动层统一维护（复位回最初 A/B；旋转/改长由它重置基准）
        if (linkStore.baseLine) return
        const key = `${ax},${ay},${bx},${by}`
        if (key === lastSweepAppliedLine) return
        const sweep = animationStore.sweep
        if (sweep.target === 'section' && !sweep.playing) {
            sweep.originalA = { x: ax, y: ay }
            sweep.originalB = { x: bx, y: by }
            sweep.current = 0
        }
    },
)

// ==================== Lifecycle ====================

function onDocumentVisibilityChange() {
    linkStore.handleVisibilityChange(document.visibilityState === 'hidden' || document.hidden)
}

onMounted(() => {
    initScene()
    animationStore.registerFrameExporter(exportAnimationFrames)
    disconnect = sceneStore.connectLoader(loadModelByRequest, unloadModelByRequest, loadBatchByRequest)
    canvasRef.value?.addEventListener('click', onSectionClick)
    document.addEventListener('visibilitychange', onDocumentVisibilityChange)
})

onActivated(() => {
    if (!statsVisible.value) startAnimate()
    if (hoverLabelEnabled.value && !statsVisible.value) {
        selectionManager?.setHoverEnabled(true)
    }
    if (!containerRef.value) return
    const { width, height } = containerRef.value.getBoundingClientRect()
    rendererManager?.resize(width, height)
    cameraManager?.updateAspect(width, height)
})

onDeactivated(() => {
    stopAnimate()
    selectionManager?.setHoverEnabled(false)
    hideHoverLabel()
})

onUnmounted(() => {
    frameCanvasDisposed = true
    try { frameExportAbort?.abort() } catch { /* ignore */ }
    frameExportAbort = null
    disconnect?.()
    disposeRemoteBridge?.()
    disposeRemoteBridge = null
    document.removeEventListener('visibilitychange', onDocumentVisibilityChange)
    canvasRef.value?.removeEventListener('pointermove', onCanvasPointerMove)
    canvasRef.value?.removeEventListener('pointerleave', onCanvasPointerLeave)
    canvasRef.value?.removeEventListener('click', onVirtualBoreholeClick)
    canvasRef.value?.removeEventListener('click', onVirtualScenePick)
    canvasRef.value?.removeEventListener('click', onSectionClick)
    if (virtualBoreholeStore.scenePicking) virtualBoreholeStore.cancelScenePick()
    clearVirtualMarker()
    clearVirtualStoreMarker()
    clearNeighborMarker()
    clearSettlementCursor()
    clearSectionOverlay()
    sceneStore.activateTool(null)
    sceneStore.resetSceneSession()
    boundaryOverlay?.dispose()
    boundaryOverlay = null
    contourOverlay?.dispose()
    contourOverlay = null
    lodController?.dispose()
    lodController = null
    basemapOverlay?.dispose()
    basemapOverlay = null
    // geoRoot 随画布销毁,竖向倍率也要回默认,否则下次进来状态不一致
    sceneStore.resetVerticalScale()
    // 剖面填充面：离开工作区即整链释放并清空会话状态
    bookmarkStore.detachViewBridge()
    disableSectionFill()
    if (axialCapTimer) {
        clearTimeout(axialCapTimer)
        axialCapTimer = null
    }
    axialCapManager?.dispose()
    axialCapManager = null
    sectionStore.resetSession()
    virtualBoreholeStore.resetSession()
    // GPU 路径不改写 position；detach 负责摘除着色器注入、释放纹理与采样属性。
    settlementManager?.detach()
    settlementManager = null
    scalarColoringManager?.dispose()
    scalarColoringManager = null
    sceneLabels.value = []
    scalarLegendInfo.value = null
    // P5-3b：停止扫掠/阶段动画并释放相机过渡（只清理本画布会话）。
    animationStore.registerFrameExporter(null)
    animationStore.clearSweep()
    cameraManager?.cancelAnimation()
    settlementStore.resetSession()
    stopAnimate()
    resizeObserver?.disconnect()
    clipTool?.dispose()
    measureTool?.dispose()
    annotationTool?.dispose()
    stratumExplodeTool?.dispose()
    controlsManager?.controls.removeEventListener('start', onControlStart)
    controlsManager?.controls.removeEventListener('end', onControlEnd)
    selectionManager?.dispose()
    controlsManager?.dispose()
    rendererManager?.dispose()
    highlightManager?.dispose()
    axisGizmoTool?.dispose()
    axisGizmoTool = null
    boundingBoxTool?.dispose()
    boundingBoxTool = null
    layerManager?.dispose()
    modelManager?.clear()
    sceneManager?.dispose()
    hideHoverLabel()
})

// 供工作台外壳（GeoWorkspaceView）调用：截图、场景保存/恢复、地层聚焦
defineExpose({
    captureImage,
    captureSweepFrame,
    exportAnimationFrames,
    applyViewPreset,
    applyProjectionMode,
    getSceneState,
    applySceneState,
    focusStratum,
    cancelMeasurePending,
    clearMeasurements,
})
</script>

<style scoped>
.scene-canvas {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
}

.canvas {
    display: block;
    width: 100%;
    height: 100%;
}


/* ── 测距工程坐标读数（图 5-5） ── */
.measure-readout {
    position: absolute;
    z-index: 10;
    top: 14px;
    left: 14px;
    width: 392px;
    padding: 9px 11px 10px;
    border: 1px solid rgba(255, 167, 51, 0.5);
    background: rgba(14, 18, 15, 0.92);
    backdrop-filter: blur(8px);
    color: #d8d9d2;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.34);
    /* 读数面板不拦截画布点击，只有“清空”按钮可交互 */
    pointer-events: none;
}

.measure-readout .mr-head button {
    pointer-events: auto;
}

/* 与沉陷图例同屏时右移，避免遮挡 */
.measure-readout.with-settlement {
    left: 236px;
}

.measure-readout .mr-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 7px;
}

.measure-readout .mr-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.14em;
    color: #ffa733;
}

.measure-readout .mr-head b {
    font-size: 10px;
    color: #ffe9c4;
}

.measure-readout .mr-head button {
    margin-left: auto;
    padding: 1px 7px;
    border: 1px solid #3b443c;
    background: #1a211b;
    color: #8d968d;
    font-size: 9px;
    cursor: pointer;
}

.measure-readout .mr-head button:hover {
    color: #ffd9a0;
    border-color: #735431;
}

.measure-readout .mr-points {
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.measure-readout .mr-point {
    display: grid;
    grid-template-columns: 24px repeat(3, 1fr);
    align-items: baseline;
    gap: 6px;
    padding: 3px 0;
    border-top: 1px solid #2b322c;
    font-size: 10px;
    color: #b9beb7;
}

.measure-readout .mr-point i {
    font: 9px Bahnschrift, sans-serif;
    font-style: normal;
    color: #ffc85e;
}

.measure-readout .mr-point span {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}

.measure-readout .mr-unlocated {
    padding: 4px 0;
    border-top: 1px solid #2b322c;
    color: #8d968d;
    font-size: 10px;
}

.measure-readout .mr-distance {
    display: flex;
    align-items: baseline;
    gap: 9px;
    margin-top: 5px;
    padding-top: 5px;
    border-top: 1px solid #3b443c;
}

.measure-readout .mr-distance span {
    font-size: 10px;
    color: #9aa39b;
}

.measure-readout .mr-distance strong {
    font: 20px Bahnschrift, sans-serif;
    color: #ffc85e;
}

.measure-readout .mr-distance small {
    margin-left: auto;
    font-size: 8px;
    color: #69736b;
}

.measure-readout .mr-note {
    margin-top: 5px;
    font-size: 8px;
    line-height: 1.5;
    color: #69736b;
}

/* ── 地层颜色图例 ── */
.strata-legend {
    position: absolute;
    left: 12px;
    bottom: 44px;
    z-index: 9;
    min-width: 148px;
    max-width: 210px;
    max-height: 46%;
    display: flex;
    flex-direction: column;
    border: 1px solid #333c34;
    background: rgba(16, 21, 17, 0.92);
    backdrop-filter: blur(8px);
    color: #cfd6ce;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.3);
}

.strata-legend .lg-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 10px;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
}

.strata-legend .lg-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.14em;
    color: #b98548;
}

.strata-legend .lg-head b {
    font-size: 10px;
    color: #aeb6ad;
    font-weight: 400;
}

.strata-legend .lg-body {
    overflow: auto;
    padding: 0 10px 8px;
}

.strata-legend .lg-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 2px 0;
    font-size: 10px;
    color: #b9c1b8;
    white-space: nowrap;
}

.strata-legend .lg-row i {
    width: 12px;
    height: 8px;
    flex-shrink: 0;
    border: 1px solid rgba(255, 255, 255, 0.25);
}

.strata-legend .lg-sub {
    margin: 6px 0 3px;
    padding-top: 5px;
    border-top: 1px solid rgba(185, 133, 72, 0.25);
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.12em;
    color: #b98548;
    white-space: nowrap;
}

/* ── 虚拟钻孔结果卡 ── */
.virtual-card {
    position: absolute;
    /* 避开右上角工具箱导轨(约 46px 宽) */
    right: 64px;
    top: 64px;
    z-index: 9;
    width: 230px;
    max-height: 56%;
    display: flex;
    flex-direction: column;
    padding: 9px 11px 10px;
    border: 1px solid #2f4a52;
    background: rgba(13, 22, 24, 0.94);
    backdrop-filter: blur(8px);
    color: #cfe2e4;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.35);
}

.virtual-card .vc-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
}

.virtual-card .vc-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.14em;
    color: #5fb7c4;
}

.virtual-card .vc-head button {
    border: 0;
    background: transparent;
    color: #7d8d90;
    cursor: pointer;
    font-size: 13px;
}

.virtual-card strong {
    margin: 4px 0 2px;
    font-size: 13px;
    color: #e4f0f1;
}

.virtual-card small {
    color: #77909a;
    font-size: 9px;
}

.virtual-card .vc-layers {
    flex: 1;
    min-height: 0;
    overflow: auto;
    margin-top: 7px;
}

.virtual-card .vc-layer {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0;
    font-size: 10px;
}

.virtual-card .vc-layer i {
    width: 12px;
    height: 8px;
    flex-shrink: 0;
    border: 1px solid rgba(255, 255, 255, 0.25);
}

.virtual-card .vc-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #c3d4d6;
}

.virtual-card .vc-depth {
    color: #7d99a1;
    font-family: Consolas, monospace;
}

.virtual-card .vc-empty {
    padding: 12px 0;
    text-align: center;
    color: #77878a;
    font-size: 10px;
}

.virtual-card .vc-actions {
    display: flex;
    gap: 8px;
    margin-top: 9px;
}

.virtual-card .vc-actions button {
    flex: 1;
    padding: 5px 0;
    border: 1px solid #37525a;
    background: #16333a;
    color: #9fd4dd;
    font-size: 11px;
    cursor: pointer;
}

.virtual-card .vc-actions button:disabled {
    opacity: .4;
    cursor: not-allowed;
}

.virtual-card .vc-actions button:hover:not(:disabled) {
    background: #1d434c;
}

/* ── 沉陷对比图例 ── */
.settlement-legend {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 9;
    width: 212px;
    padding: 9px 11px 10px;
    border: 1px solid #333c34;
    background: rgba(16, 21, 17, 0.92);
    backdrop-filter: blur(8px);
    color: #cfd6ce;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.3);
}

.settlement-legend .sl-stage-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed #2c3a2e;
    font-size: 8.5px;
    color: #9eb2a2;
    white-space: nowrap;
}
.settlement-legend .sl-stage-row b { color: #e8f0fa; font-weight: 600; }
.settlement-legend .sl-declare { color: #f4c46b; }
.settlement-legend .sl-stage-row em { margin-left: auto; font-style: normal; color: #57def4; font-family: Bahnschrift, sans-serif; }
.settlement-legend .sl-play {
    padding: 1px 6px;
    border: 1px solid #3d5a48;
    border-radius: 2px;
    background: #16241c;
    color: #9fe0b1;
    font-size: 8.5px;
    cursor: pointer;
    pointer-events: auto;
}
.settlement-legend .sl-play:hover { color: #e8f0fa; border-color: #57def4; }
.settlement-legend .sl-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 7px;
}

.settlement-legend .sl-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.14em;
    color: #b98548;
}

.settlement-legend .sl-head b {
    font-size: 10px;
    color: #e2ddcf;
}

.settlement-legend .sl-bar {
    height: 10px;
    border: 1px solid #2b322c;
    background: linear-gradient(90deg, hsl(223, 72%, 30%), hsl(149, 72%, 41%), hsl(74, 72%, 51%), hsl(0, 72%, 62%));
}

.settlement-legend .sl-scale {
    display: flex;
    justify-content: space-between;
    margin-top: 3px;
    font-size: 9px;
    color: #9aa39b;
}

.settlement-legend .sl-note {
    margin-top: 6px;
    font-size: 9px;
    color: #69736b;
}

.settlement-legend .sl-path {
    margin-top: 2px;
    color: #8aa38f;
}

.entity-hover-label {
    position: absolute;
    z-index: 12;
    pointer-events: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-width: 320px;
    padding: 6px 10px;
    border: 1px solid rgba(0, 200, 255, 0.45);
    border-radius: 8px;
    background: rgba(6, 16, 30, 0.9);
    color: #eaf8ff;
    font-size: 12px;
    line-height: 1.25;
    white-space: nowrap;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.32);
}

.entity-hover-label small {
    color: #8fb6c9;
    font-size: 9px;
    letter-spacing: .02em;
}

/* ── P5-3a 悬停信息卡（Element Plus） ── */
.entity-hover-card {
    position: absolute;
    z-index: 12;
    width: 286px;
    pointer-events: none;
    border: 1px solid rgba(87, 222, 244, .45);
    border-radius: 6px;
    background: rgba(9, 19, 33, .94);
    color: #e8f0fa;
    box-shadow: 0 10px 28px rgba(0, 0, 0, .45);
    backdrop-filter: blur(8px);
}

.entity-hover-card :deep(.el-card__body) {
    padding: 9px 11px 10px;
}

.entity-hover-card .hc-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 6px;
    border-bottom: 1px solid #1e3149;
}

.entity-hover-card .hc-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: .14em;
    color: #57def4;
}

.entity-hover-card .hc-head b {
    font-size: 12px;
    color: #f1f7ff;
    font-weight: 600;
    text-align: right;
}

.entity-hover-card .hc-coord {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 6px;
    color: #a9bed4;
    font: 10px Consolas, monospace;
}

.entity-hover-card .hc-rows {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    margin-top: 6px;
}

.entity-hover-card .hc-rows div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px 6px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #0d1726;
}

.entity-hover-card .hc-rows span {
    font-size: 8px;
    color: #6f8aa6;
}

.entity-hover-card .hc-rows b {
    font-size: 10px;
    color: #d8e6f5;
    font-weight: 500;
}

.entity-hover-card .hc-dz {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 6px;
    padding: 5px 7px;
    border: 1px solid rgba(244, 196, 107, .35);
    border-radius: 3px;
    background: rgba(244, 196, 107, .08);
}

.entity-hover-card .hc-dz span {
    font-size: 9px;
    color: #f4c46b;
}

.entity-hover-card .hc-dz b {
    font: 12px Bahnschrift, sans-serif;
    color: #ffd98a;
}

.entity-hover-card .hc-dz small {
    margin-left: auto;
    font-size: 8px;
    color: #8a7c5e;
}

.entity-hover-card .hc-note {
    margin-top: 6px;
    font-size: 8.5px;
    line-height: 1.5;
    color: #6f8aa6;
}

/* ── P5-3a 三维标签 ── */
.scene-label {
    position: absolute;
    z-index: 8;
    pointer-events: none;
    transform: translate(-50%, -120%);
    filter: drop-shadow(0 3px 8px rgba(0, 0, 0, .45));
}

.scene-label.stratum :deep(.el-tag) {
    --el-tag-bg-color: rgba(14, 46, 38, .9);
    --el-tag-border-color: rgba(76, 190, 145, .55);
    --el-tag-text-color: #b8f0d4;
    font-size: 9px;
}

.scene-label.borehole :deep(.el-tag) {
    --el-tag-bg-color: rgba(12, 30, 52, .9);
    --el-tag-border-color: rgba(87, 222, 244, .5);
    --el-tag-text-color: #bfeeff;
    font-size: 9px;
}

@media (max-width: 900px) {

    .measure-readout {
        top: auto;
        bottom: 56px;
        left: 12px;
        width: min(392px, calc(100% - 24px));
    }

    .measure-readout.with-settlement {
        left: 12px;
        bottom: 210px;
    }

    .entity-hover-label {
        font-size: 11px;
        max-width: 240px;
    }
}

/* ── 拖放加载遮罩 ── */
.drop-overlay {
    position: absolute;
    inset: 0;
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(6, 16, 30, 0.75);
    backdrop-filter: blur(4px);
    border: 2px dashed rgba(0, 200, 255, 0.6);
    border-radius: 8px;
}

.drop-indicator {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 32px 48px;
    border-radius: 12px;
    background: rgba(10, 22, 40, 0.85);
    border: 1px solid rgba(0, 200, 255, 0.35);
}

.drop-icon {
    font-size: 36px;
    color: rgba(0, 200, 255, 0.8);
    line-height: 1;
}

.drop-text {
    font-size: 15px;
    color: #d9f4ff;
    white-space: nowrap;
}

/* ── 模型加载中遮罩 ── */
.loading-overlay {
    position: absolute;
    inset: 0;
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(6, 16, 30, 0.7);
    backdrop-filter: blur(3px);
    border-radius: 8px;
    /* 仅作视觉提示：默认 8 地层自动加载期间不应拦住勘探线/虚拟孔/测距的指针拾取 */
    pointer-events: none;
}

.loading-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 32px 48px;
    border-radius: 12px;
    background: rgba(10, 22, 40, 0.9);
    border: 1px solid rgba(0, 200, 255, 0.3);
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}

.loading-spinner {
    width: 40px;
    height: 40px;
    border: 3px solid rgba(0, 200, 255, 0.15);
    border-top-color: var(--color-accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
}

@keyframes spin {
    to {
        transform: rotate(360deg);
    }
}

.loading-text {
    font-size: 14px;
    color: #d9f4ff;
    white-space: nowrap;
}

.drop-error {
    position: absolute;
    bottom: 20px;
    left: 50%;
    z-index: 100;
    transform: translateX(-50%);
    padding: 8px 20px;
    border-radius: 8px;
    background: rgba(200, 40, 40, 0.9);
    color: #fff;
    font-size: 13px;
    white-space: nowrap;
    pointer-events: none;
    backdrop-filter: blur(4px);
}

.annotation-composer {
    position: absolute;
    z-index: 110;
    left: 22px;
    bottom: 24px;
    width: 310px;
    padding: 14px;
    border: 1px solid #7b5b33;
    background: rgba(18, 23, 20, .96);
    box-shadow: 0 18px 46px rgba(0, 0, 0, .46);
    color: #d9d7ce;
}

.annotation-composer__head,
.annotation-composer__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.annotation-composer__head span {
    color: #b98548;
    font: 9px Bahnschrift, sans-serif;
    letter-spacing: .15em;
}

.annotation-composer__head button,
.annotation-composer__actions button {
    border: 0;
    background: transparent;
    color: #777f78;
    cursor: pointer;
}

.annotation-composer strong {
    display: block;
    margin-top: 10px;
    font-size: 13px;
}

.annotation-composer small {
    display: block;
    margin: 4px 0 12px;
    color: #687169;
    font: 9px Bahnschrift, sans-serif;
}

.annotation-composer__actions {
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
}

.annotation-composer__actions button {
    padding: 7px 11px;
    border: 1px solid #353d36;
}

.annotation-composer__actions .confirm {
    border-color: #8c6638;
    background: #714d29;
    color: #f0dfc7;
}

@media (max-width: 900px) {
    .drop-text {
        font-size: 13px;
    }

    .drop-icon {
        font-size: 28px;
    }

    .loading-card {
        padding: 24px 32px;
        gap: 12px;
    }

    .loading-spinner {
        width: 32px;
        height: 32px;
    }

    .loading-text {
        font-size: 12px;
    }
}
</style>
