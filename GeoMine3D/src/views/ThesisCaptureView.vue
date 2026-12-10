<template>
    <main class="thesis-page" :class="{ 'is-clean': clean }" data-testid="thesis-page"
        :data-clean="clean ? '1' : '0'" :data-figure-id="figureId" :data-context-key="context.contextKey"
        :data-ready="figureReady ? '1' : '0'">
        <!-- 控制条：导出时排除；按 H / ?clean=1 隐藏后只剩纯白画布 -->
        <header v-if="!clean" class="capture-bar">
            <button class="bar-back" type="button" @click="backToWorkspace">← 返回工作台</button>
            <div class="bar-title">
                <span>论文截图模式</span>
                <b>{{ preset.shortLabel }} · {{ preset.title }}</b>
            </div>
            <SourceBadge />
            <span v-if="context.isJava" class="bar-version">{{ context.versionSummary }}</span>
            <div class="bar-chips" role="tablist" aria-label="图号预设">
                <button v-for="item in CAPTURE_PRESETS" :key="item.id" type="button" role="tab"
                    :aria-selected="item.id === figureId" :class="{ active: item.id === figureId }"
                    @click="selectFigure(item.id)">
                    {{ item.shortLabel }}
                </button>
            </div>
            <div class="bar-meta">
                <span>{{ preset.output.width }}×{{ preset.output.height }}</span>
                <span>2× 超采样</span>
                <span>{{ preset.output.format }}</span>
                <span>白底</span>
                <span v-if="preset.output.count > 1">×{{ preset.output.count }} 张</span>
            </div>
            <div class="bar-actions">
                <button type="button" class="bar-ghost" @click="toggleClean" title="快捷键 H">隐藏界面</button>
                <button type="button" class="bar-export" :disabled="!canExport || exporting" @click="exportFigure">
                    {{ exporting ? '导出中…' : '导出 PNG + provenance' }}
                </button>
            </div>
        </header>

        <!-- 画布：始终白底；clean 时铺满窗口 -->
        <section class="capture-stage" aria-label="论文截图纯白画布">
            <div class="paper-canvas" :class="{ 'is-clean': clean }" data-testid="paper-canvas">
                <!-- 上下文/数据错误：白底 + 黑字，不出现应用界面 -->
                <div v-if="fatalMessage" class="paper-error">
                    <b>{{ fatalTitle }}</b>
                    <span>{{ fatalMessage }}</span>
                    <small v-if="context.error?.traceId">traceId {{ context.error.traceId }}</small>
                </div>

                <template v-else>
                    <!-- 2D 剖面（图 5-6）：ECharts 白底印刷主题 -->
                    <PaperSectionChart v-if="preset.overlay === 'profile2d'" ref="sectionChartRef"
                        class="paper-chart" :result="sectionResult" :boreholes="boreholes" :line="sectionLine" />

                    <!-- 3D 图号：复用同一套 GLB 加载与相机 -->
                    <template v-else-if="preset.overlay !== 'settlement'">
                        <ModelStage ref="stageRef" class="paper-stage" :assets="assets"
                            :version="snapshot?.version ?? context.version" theme="paper" :show-grid="false"
                            :show-edges="true" :interactive="!clean" :camera="preset.camera"
                            :section="stageSection"
                            :clip-section="preset.overlay === 'section3d' || preset.overlay === 'measure' || preset.overlay === 'virtual'"
                            @ready="onStageReady" @error="onStageError" @progress="onStageProgress" />

                        <!-- 图 5-5：固定取证点 P1/P2（界面显示；导出时合成进 PNG） -->
                        <svg v-if="preset.overlay === 'measure' && measureOverlay" class="measure-overlay"
                            viewBox="0 0 1600 900" preserveAspectRatio="none" aria-label="图 5-5 测距标注">
                            <line :x1="measureOverlay.p1.x * 1600" :y1="measureOverlay.p1.y * 900"
                                :x2="measureOverlay.p2.x * 1600" :y2="measureOverlay.p2.y * 900"
                                stroke="#B4442E" stroke-width="2" />
                            <circle :cx="measureOverlay.p1.x * 1600" :cy="measureOverlay.p1.y * 900" r="6"
                                fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                            <circle :cx="measureOverlay.p2.x * 1600" :cy="measureOverlay.p2.y * 900" r="6"
                                fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                            <text :x="measureOverlay.p1.x * 1600 - 12" :y="measureOverlay.p1.y * 900 - 10"
                                fill="#B4442E" font-size="18" text-anchor="end"
                                font-family="Inter, 'Noto Sans SC', sans-serif">P1</text>
                            <text :x="measureOverlay.p2.x * 1600 + 12" :y="measureOverlay.p2.y * 900 + 22"
                                fill="#B4442E" font-size="18"
                                font-family="Inter, 'Noto Sans SC', sans-serif">P2</text>
                            <text :x="measureOverlay.mid.x * 1600" :y="measureOverlay.mid.y * 900 - 18"
                                fill="#111111" font-size="20" text-anchor="middle"
                                font-family="Inter, 'Noto Sans SC', sans-serif">
                                D = {{ measureDistanceText }}
                            </text>
                        </svg>

                        <!-- 图 5-7：取样点与竖向预测段范围（导出时同样合成） -->
                        <svg v-if="preset.overlay === 'virtual' && virtualOverlay" class="measure-overlay"
                            viewBox="0 0 1600 900" preserveAspectRatio="none" aria-label="图 5-7 取样点标注">
                            <line :x1="virtualOverlay.x * 1600" :y1="virtualOverlay.topY * 900"
                                :x2="virtualOverlay.x * 1600" :y2="virtualOverlay.bottomY * 900"
                                stroke="#B4442E" stroke-width="2" stroke-dasharray="10 7" />
                            <circle :cx="virtualOverlay.x * 1600" :cy="virtualOverlay.midY * 900" r="6"
                                fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                            <text :x="virtualOverlay.x * 1600 - 12" :y="virtualOverlay.midY * 900 - 8"
                                fill="#B4442E" font-size="18" text-anchor="end"
                                font-family="Inter, 'Noto Sans SC', sans-serif">取样点 · 剖面中点</text>
                        </svg>

                        <!-- 图 5-7：虚拟孔读数 + 20 层柱状图 inset -->
                        <div v-if="preset.overlay === 'virtual' && virtualResult" class="virtual-inset">
                            <div class="vi-head">
                                <b>虚拟钻孔 · 剖面中点</b>
                                <span>X {{ formatFixed(virtualResult.point?.x ?? 0, 3) }} / Y {{
                                    formatFixed(virtualResult.point?.y ?? 0, 3) }}</span>
                            </div>
                            <div ref="insetChartRef" class="vi-chart"></div>
                            <div class="vi-metrics">
                                <span>最近 <b>{{ nearestNeighborText }}</b></span>
                                <span>煤3-1 顶/底/厚 <b>{{ coalText }}</b></span>
                            </div>
                        </div>
                    </template>

                    <!-- 图 5-8：旧 14 层基线包位移场在当前 Java 版本中不存在，明确说明 -->
                    <div v-else class="settlement-unavailable">
                        <b>图 5-8 需要旧 14 层基线包的位移场</b>
                        <span>
                            当前版本是 8 对象正式融合包，没有配套沉陷位移数组。请在工作台的“沉陷”工具中
                            加载旧 14 层基线包后，再回到本预设导出 t=0 / t=1 同机位配对图。
                        </span>
                        <button type="button" @click="openSettlementWorkspace">去工作台启用沉陷对比</button>
                    </div>

                    <!-- 极简图例：黑字、白底、无边框；导出时绘制在右下角 -->
                    <div v-if="legendItems.length && !fatalMessage && preset.overlay !== 'settlement'"
                        class="paper-legend" :class="{ 'is-virtual': preset.overlay === 'virtual' }"
                        aria-label="极简图例">
                        <span class="legend-title">图例</span>
                        <span v-for="item in legendItems" :key="item.name" class="legend-item">
                            <i :style="{ background: item.color }"></i>{{ item.name }}
                        </span>
                    </div>

                    <!-- 加载状态只出现在画布中央，不使用深色面板 -->
                    <div v-if="dataLoading || (is3d && !stageReady && !stageError)" class="paper-loading">
                        <span class="spinner"></span>
                        <small>{{ loadingText }}</small>
                    </div>
                    <div v-else-if="stageError" class="paper-error">
                        <b>三维模型暂不可用</b>
                        <span>{{ stageError }}</span>
                    </div>
                </template>
            </div>
        </section>

        <footer v-if="!clean" class="capture-caption">
            <span>图注（仅界面显示，不导出）：{{ preset.description }}</span>
            <span class="caption-note">{{ preset.notes }}</span>
            <span v-if="lastExport" class="caption-export">
                已导出 {{ lastExport.file }} · sha256 {{ lastExport.hash.slice(0, 8) }}…
            </span>
            <span class="caption-hint">H 隐藏界面 · ←/→ 切换图号 · Esc 返回工作台</span>
        </footer>
    </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as echarts from 'echarts'
import SourceBadge from '@/components/common/SourceBadge.vue'
import ModelStage from '@/components/overview/ModelStage.vue'
import PaperSectionChart from '@/components/capture/PaperSectionChart.vue'
import { CAPTURE_PRESETS, findCapturePreset, isFigureId, resolveFigureId, type FigureId } from '@/capture/presets'
import { useProjectContext } from '@/composables/useProjectContext'
import { workspaceLink } from '@/router/links'
import { DEFAULT_SECTION_REQUEST, fetchSectionResult } from '@/api/section'
import { fetchVirtualBorehole } from '@/api/virtualBorehole'
import { loadOverviewSnapshot, type JavaBorehole, type OverviewSnapshot } from '@/api/overview'
import type { SectionResult, VirtualBoreholeResult } from '@/types'
import { BB_PRIME_ENDPOINTS } from '@/api/section'
import {
    FIG55_POINTS,
    displayDistance,
    engineeringDistance,
    engineeringToScene,
} from '@/capture/measurement'
import {
    FIGURE_SLUGS,
    buildExportFilename,
    buildProvenance,
    downloadDataUrl,
    downloadJson,
    sha256Hex,
} from '@/capture/provenance'

/**
 * 论文截图模式（U03 真实渲染）。
 *
 * 业主硬要求：白底、无干扰元素、同一图号可复现。
 * - fig5-4 / 5-5 / 5-7：当前版本 8 对象 GLB，固定 B—B′ 机位；
 * - fig5-6：与工作台同源的 SectionResult 环数据 + 当前版本钻孔快照；
 * - fig5-5 的 P1/P2 与距离来自已冻结的取证点击点，导出时合成进 PNG；
 * - fig5-7 的虚拟孔数据走 Java W4-03 接口，导出时合成 20 层柱状图 inset；
 * - fig5-8 需要旧 14 层位移场，当前正式版本没有该数据，页面明确说明而不伪造。
 * 导出统一 1920×1080、2× 超采样，并下载同名 provenance.json。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })

const figureId = computed<FigureId>(() => {
    const fromPath = route.params.figureId
    if (isFigureId(fromPath)) return fromPath
    const fromQuery = Array.isArray(route.query.fig) ? route.query.fig[0] : route.query.fig
    return resolveFigureId(fromQuery ?? fromPath)
})
const preset = computed(() => findCapturePreset(figureId.value))
const is3d = computed(() => preset.value.overlay !== 'profile2d' && preset.value.overlay !== 'settlement')

const clean = ref(readClean(route.query.clean))
const stageRef = ref<InstanceType<typeof ModelStage> | null>(null)
const sectionChartRef = ref<InstanceType<typeof PaperSectionChart> | null>(null)
const insetChartRef = ref<HTMLDivElement>()
let insetChart: echarts.ECharts | null = null

const snapshot = ref<OverviewSnapshot | null>(null)
const sectionResult = ref<SectionResult | null>(null)
const virtualResult = ref<VirtualBoreholeResult | null>(null)
const dataLoading = ref(false)
const dataError = ref('')
const stageReady = ref(false)
const stageError = ref('')
const stageProgress = ref({ loaded: 0, total: 0, name: '' })
const exporting = ref(false)
const lastExport = ref<{ file: string; hash: string } | null>(null)
let loadSeq = 0

const assets = computed(() => snapshot.value?.assets ?? [])
const boreholes = computed<JavaBorehole[]>(() => snapshot.value?.boreholes ?? [])
/** 图 5-4/5-5 在三维舞台里同时绘制 B—B′ 填充面并裁掉南半部 */
const stageSection = computed(() => {
    const overlay = preset.value.overlay
    return overlay === 'section3d' || overlay === 'measure' || overlay === 'virtual'
        ? sectionResult.value
        : null
})
const sectionLine = computed(() => ({
    a: { ...BB_PRIME_ENDPOINTS.a },
    b: { ...BB_PRIME_ENDPOINTS.b },
    corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
}))

const fatalTitle = computed(() => {
    if (context.error) return context.error.title
    if (!context.isJava && is3d.value) return '三维论文出图需要 Java 版本资产'
    if (dataError.value) return '论文截图数据读取失败'
    return ''
})
const fatalMessage = computed(() => {
    if (context.error) return context.error.message
    if (!context.isJava && is3d.value) {
        return '当前为夹具/历史项目上下文。图 5-6 可直接使用冻结剖面数据；图 5-4/5-5/5-7/5-8 需要 Java 项目与 READY 版本。'
    }
    return dataError.value
})

const figureReady = computed(() => {
    if (fatalMessage.value) return false
    if (preset.value.overlay === 'profile2d') return Boolean(sectionResult.value)
    if (preset.value.overlay === 'settlement') return false
    return stageReady.value
})
const canExport = computed(() => {
    if (preset.value.overlay === 'settlement') return false
    if (preset.value.overlay === 'profile2d') return Boolean(sectionResult.value)
    if (preset.value.overlay === 'virtual') return Boolean(virtualResult.value) && stageReady.value
    return stageReady.value
})
const loadingText = computed(() => {
    if (dataLoading.value) return '正在读取当前版本数据…'
    if (stageProgress.value.total) {
        return `正在加载模型 ${stageProgress.value.loaded}/${stageProgress.value.total} · ${stageProgress.value.name}`
    }
    return '正在准备出图…'
})

const legendItems = computed(() => {
    if (assets.value.length) return assets.value.map(asset => ({ name: asset.name, color: asset.colorHex || '#8b99a8' }))
    if (sectionResult.value) {
        return sectionResult.value.objects.map(object => ({ name: object.name, color: object.colorHex }))
    }
    return []
})

// ==================== 图 5-5 / 5-7 读数 ====================

const measureDistance = computed(() => engineeringDistance(FIG55_POINTS.p1, FIG55_POINTS.p2))
const measureDisplayDistance = computed(() =>
    displayDistance(FIG55_POINTS.p1, FIG55_POINTS.p2, preset.value.displayZScale))
const measureDistanceText = computed(() => `${measureDistance.value.toFixed(3)} m`)

const measureOverlay = computed(() => {
    // stageReady / measureTick 保证相机就绪后重新计算；stageRef 方法本身不响应式
    void stageReady.value
    void measureTick.value
    const origin = snapshot.value?.version.originM ?? context.version?.originM
    if (!origin || !stageRef.value) return null
    const p1 = stageRef.value.projectToNormalized(
        engineeringToScene(FIG55_POINTS.p1, origin, preset.value.displayZScale))
    const p2 = stageRef.value.projectToNormalized(
        engineeringToScene(FIG55_POINTS.p2, origin, preset.value.displayZScale))
    return {
        p1: { x: p1.x, y: p1.y },
        p2: { x: p2.x, y: p2.y },
        mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
    }
})

const virtualOverlay = computed(() => {
    void stageReady.value
    void measureTick.value
    const point = virtualResult.value?.point
    const origin = snapshot.value?.version.originM ?? context.version?.originM
    const result = sectionResult.value
    if (!point || !origin || !result || !stageRef.value) return null
    const top = stageRef.value.projectToNormalized(
        engineeringToScene({ x: point.x, y: point.y, z: result.zRangeM[1] }, origin, preset.value.displayZScale))
    const bottom = stageRef.value.projectToNormalized(
        engineeringToScene({ x: point.x, y: point.y, z: result.zRangeM[0] }, origin, preset.value.displayZScale))
    return {
        x: top.x,
        topY: top.y,
        bottomY: bottom.y,
        midY: (top.y + bottom.y) / 2,
    }
})

const nearestNeighborText = computed(() => {
    const nearest = virtualResult.value?.neighbors?.[0]
    return nearest ? `${nearest.code} ${nearest.distanceM.toFixed(2)} m` : '—'
})
const coalLayer = computed(() => {
    const layers = virtualResult.value?.layers ?? []
    return layers.find(layer => layer.layerName === '煤3-1')
        ?? layers.find(layer => layer.layerName.includes('煤3-1'))
        ?? null
})
const coalText = computed(() => coalLayer.value
    ? `${coalLayer.value.topDepthM.toFixed(2)} / ${coalLayer.value.bottomDepthM.toFixed(2)} / ${coalLayer.value.thicknessM.toFixed(2)} m`
    : '—')

// ==================== 数据加载 ====================

function readClean(value: unknown) {
    const text = Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')
    return text === '1' || text === 'true'
}

async function loadFigureData() {
    const seq = ++loadSeq
    dataLoading.value = true
    dataError.value = ''
    stageReady.value = false
    stageError.value = ''
    stageProgress.value = { loaded: 0, total: 0, name: '' }
    virtualResult.value = null
    try {
        // 1) 剖面数据：二维图直接画；三维图 5-4/5-5 用于填充面与空间定位
        if (preset.value.overlay === 'profile2d'
            || preset.value.overlay === 'section3d'
            || preset.value.overlay === 'measure'
            || preset.value.overlay === 'virtual') {
            sectionResult.value = await fetchSectionResult(DEFAULT_SECTION_REQUEST)
            if (seq !== loadSeq) return
        }
        // 2) Java：版本资产 + 钻孔快照
        if (context.isJava) {
            const next = await loadOverviewSnapshot()
            if (seq !== loadSeq) return
            snapshot.value = next
            // 3) 图 5-7：中点虚拟孔
            if (preset.value.overlay === 'virtual') {
                virtualResult.value = await fetchVirtualBorehole({
                    point: {
                        x: (BB_PRIME_ENDPOINTS.a.x + BB_PRIME_ENDPOINTS.b.x) / 2,
                        y: (BB_PRIME_ENDPOINTS.a.y + BB_PRIME_ENDPOINTS.b.y) / 2,
                    },
                })
                if (seq !== loadSeq) return
            }
        } else if (preset.value.overlay !== 'profile2d') {
            snapshot.value = null
        }
    } catch (err) {
        if (seq !== loadSeq) return
        if ((err as Error)?.name === 'AbortError') return
        dataError.value = err instanceof Error ? err.message : String(err)
    } finally {
        if (seq === loadSeq) dataLoading.value = false
    }
    await nextTick()
    if (preset.value.overlay === 'virtual') renderInsetChart()
}

function onStageReady() {
    stageReady.value = true
    stageError.value = ''
    // 5-5 的标注依赖相机；就绪后触发一次响应式重算
    measureTick.value += 1
}

function onStageError(message: string) {
    stageReady.value = false
    stageError.value = message
}

function onStageProgress(payload: { loaded: number; total: number; name: string }) {
    stageProgress.value = payload
}

// measureOverlay 依赖非响应式的 stageRef 方法；用一个 tick 保证相机就绪后重算
const measureTick = ref(0)
void measureTick

// ==================== 虚拟孔 inset（ECharts） ====================

function insetOption(): echarts.EChartsOption {
    const layers = [...(virtualResult.value?.layers ?? [])].sort((a, b) => a.topDepthM - b.topDepthM)
    return {
        animation: false,
        backgroundColor: '#ffffff',
        grid: { left: 104, right: 44, top: 6, bottom: 24 },
        xAxis: {
            type: 'value',
            axisLabel: { color: '#444444', fontSize: 9 },
            splitLine: { lineStyle: { color: '#e6e6e6' } },
            axisLine: { lineStyle: { color: '#9a9a9a' } },
        },
        yAxis: {
            type: 'category',
            inverse: true,
            data: layers.map(layer => layer.layerName),
            axisLabel: {
                color: '#111111', fontSize: 8, interval: 0, width: 96,
                overflow: 'truncate', formatter: (value: string) => value.length > 9 ? `${value.slice(0, 9)}…` : value,
            },
            axisLine: { lineStyle: { color: '#9a9a9a' } },
            axisTick: { show: false },
        },
        series: [{
            type: 'bar',
            barMaxWidth: 10,
            data: layers.map(layer => ({
                value: layer.thicknessM,
                itemStyle: {
                    color: layer.colorHex || '#8b99a8',
                    borderColor: layer.layerName.includes('煤3-1') ? '#111111' : 'transparent',
                    borderWidth: layer.layerName.includes('煤3-1') ? 1 : 0,
                },
            })),
        }],
    }
}

function renderInsetChart() {
    if (!insetChartRef.value) return
    if (!insetChart) insetChart = echarts.init(insetChartRef.value)
    insetChart.setOption(insetOption(), true)
}

/** 离屏渲染虚拟孔柱状图（导出合成用），2× 超采样 */
async function virtualInsetDataUrl(width: number, height: number, pixelRatio = 2): Promise<string | null> {
    if (!virtualResult.value) return null
    const host = document.createElement('div')
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;`
    document.body.appendChild(host)
    const instance = echarts.init(host, undefined, { renderer: 'canvas', width, height })
    try {
        instance.setOption(insetOption(), true)
        return instance.getDataURL({ type: 'png', pixelRatio, backgroundColor: '#ffffff' })
    } finally {
        instance.dispose()
        host.remove()
    }
}

// ==================== 导出 ====================

async function exportFigure() {
    if (!canExport.value || exporting.value) return
    exporting.value = true
    try {
        const { width, height } = preset.value.output
        let dataUrl: string | null = null
        if (preset.value.overlay === 'profile2d') {
            dataUrl = await sectionChartRef.value?.capturePng(width, height, 2) ?? null
        } else {
            dataUrl = await stageRef.value?.capturePng(width, height, 2) ?? null
            if (dataUrl && preset.value.overlay === 'measure') {
                dataUrl = await compositeMeasure(dataUrl, width, height)
            }
            if (dataUrl && preset.value.overlay === 'virtual') {
                dataUrl = await compositeVirtual(dataUrl, width, height)
            }
        }
        if (!dataUrl) {
            dataError.value = '导出失败：画布尚未就绪或数据不完整。'
            return
        }
        const file = buildExportFilename(
            preset.value.id,
            FIGURE_SLUGS[preset.value.id],
            String(context.versionId || snapshot.value?.version.id || ''),
        )
        const hash = await sha256Hex(dataUrl)
        const provenance = buildProvenance({
            preset: preset.value,
            projectId: String(context.projectId || route.params.projectId || ''),
            versionId: String(context.versionId || snapshot.value?.version.id || ''),
            source: context.context.source,
            file,
            dpr: 2,
            sha256: hash,
            camera: buildCameraProvenance(),
            visibleLayers: legendItems.value.map(item => item.name),
            section: buildSectionProvenance(),
            virtualBorehole: buildVirtualProvenance(),
            measure: buildMeasureProvenance(),
            settlement: null,
            package: snapshot.value?.version
                ? {
                    catalogSha256: snapshot.value.version.catalogSha256,
                    snapshotSha256: snapshot.value.version.boreholeSnapshotSha256,
                    packageManifestSha256: snapshot.value.version.packageManifestSha256,
                }
                : null,
            chart: preset.value.overlay === 'profile2d' ? buildChartProvenance() : null,
            legend: { position: 'bottom-right', items: legendItems.value.length, fontPx: 12 },
        })
        downloadDataUrl(dataUrl, file)
        // 连续两次自动下载之间留出间隔，避免浏览器把 provenance 当作重复下载取消
        await new Promise(resolve => setTimeout(resolve, 320))
        downloadJson(provenance, file.replace(/\.png$/, '.provenance.json'))
        lastExport.value = { file, hash }
    } finally {
        exporting.value = false
    }
}

function buildCameraProvenance() {
    const camera = stageRef.value?.getCameraState()
    if (!camera) return null
    return {
        type: 'perspective' as const,
        position: camera.position,
        target: camera.target,
        fov: camera.fov,
        near: camera.near,
        far: camera.far,
    }
}

function buildSectionProvenance() {
    if (preset.value.overlay === 'settlement') return null
    if (preset.value.overlay === 'profile2d') {
        return {
            a: BB_PRIME_ENDPOINTS.a,
            b: BB_PRIME_ENDPOINTS.b,
            corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
            keepSide: 'north',
            objects: sectionResult.value?.objects.length ?? 0,
            rings: sectionResult.value?.objects.reduce((sum, object) => sum + object.rings.length, 0) ?? 0,
        }
    }
    return {
        a: BB_PRIME_ENDPOINTS.a,
        b: BB_PRIME_ENDPOINTS.b,
        corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
        keepSide: 'north',
    }
}

function buildVirtualProvenance() {
    if (preset.value.overlay !== 'virtual' || !virtualResult.value) return null
    return {
        point: virtualResult.value.point,
        neighbors: virtualResult.value.neighbors.map(item => ({ code: item.code, distanceM: item.distanceM })),
        coal31: coalLayer.value
            ? {
                topDepthM: coalLayer.value.topDepthM,
                bottomDepthM: coalLayer.value.bottomDepthM,
                thicknessM: coalLayer.value.thicknessM,
            }
            : null,
        algorithmVersion: virtualResult.value.algorithmVersion,
    }
}

function buildMeasureProvenance() {
    if (preset.value.overlay !== 'measure') return null
    return {
        p1: FIG55_POINTS.p1,
        p2: FIG55_POINTS.p2,
        distanceM: measureDistance.value,
        displayDistanceM: measureDisplayDistance.value,
    }
}

function buildChartProvenance() {
    if (!sectionResult.value) return null
    return {
        xRangeM: [0, sectionResult.value.lengthM],
        zRangeM: sectionResult.value.zRangeM,
        series: sectionResult.value.objects.length,
        boreholes: boreholes.value.length,
        segments: boreholes.value.reduce((sum, hole) => sum + (hole.segments?.length ?? 0), 0),
    }
}

/** 图 5-5：把 P1/P2、连线与工程距离画进 PNG（白底红字，印刷可辨） */
async function compositeMeasure(dataUrl: string, width: number, height: number): Promise<string> {
    const overlay = measureOverlay.value
    if (!overlay) return dataUrl
    const image = await loadImage(dataUrl)
    if (!image) return dataUrl
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    ctx.drawImage(image, 0, 0, width, height)
    const p1 = { x: overlay.p1.x * width, y: overlay.p1.y * height }
    const p2 = { x: overlay.p2.x * width, y: overlay.p2.y * height }
    ctx.strokeStyle = '#B4442E'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(p1.x, p1.y)
    ctx.lineTo(p2.x, p2.y)
    ctx.stroke()
    for (const [label, point, align] of [['P1', p1, 'right'], ['P2', p2, 'left']] as const) {
        ctx.beginPath()
        ctx.arc(point.x, point.y, 5, 0, Math.PI * 2)
        ctx.fillStyle = '#ffffff'
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#B4442E'
        ctx.font = '600 18px Inter, "Noto Sans SC", sans-serif'
        ctx.textAlign = align
        ctx.fillText(label, point.x + (align === 'right' ? -12 : 12), point.y - 10)
    }
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
    const label = `D = ${measureDistanceText.value}`
    ctx.font = '600 20px Inter, "Noto Sans SC", sans-serif'
    ctx.textAlign = 'center'
    const textWidth = ctx.measureText(label).width
    ctx.fillStyle = 'rgba(255,255,255,.86)'
    ctx.fillRect(mid.x - textWidth / 2 - 8, mid.y - 38, textWidth + 16, 28)
    ctx.fillStyle = '#111111'
    ctx.fillText(label, mid.x, mid.y - 18)
    return canvas.toDataURL('image/png')
}

/** 图 5-7：把虚拟孔 20 层柱状图 inset 画进 PNG 右下角 */
async function compositeVirtual(dataUrl: string, width: number, height: number): Promise<string> {
    const inset = await virtualInsetDataUrl(720, 560, 2)
    const image = await loadImage(dataUrl)
    if (!image) return dataUrl
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    ctx.drawImage(image, 0, 0, width, height)
    // 取样点竖向标记：与界面上的 SVG 叠加一致
    const marker = virtualOverlay.value
    if (marker) {
        const x = marker.x * width
        ctx.strokeStyle = '#B4442E'
        ctx.lineWidth = 2
        ctx.setLineDash([10, 7])
        ctx.beginPath()
        ctx.moveTo(x, marker.topY * height)
        ctx.lineTo(x, marker.bottomY * height)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.arc(x, marker.midY * height, 5, 0, Math.PI * 2)
        ctx.fillStyle = '#ffffff'
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#B4442E'
        ctx.font = '600 16px Inter, "Noto Sans SC", sans-serif'
        ctx.textAlign = 'right'
        ctx.fillText('取样点 · 剖面中点', x - 12, marker.midY * height - 8)
    }
    const box = { width: 620, height: 500, x: width - 620 - 40, y: height - 500 - 40 }
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeStyle = '#111111'
    ctx.lineWidth = 1
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1)
    ctx.fillStyle = '#111111'
    ctx.font = '600 18px Inter, "Noto Sans SC", sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText('取样点与预测层段柱状图', box.x + 16, box.y + 30)
    ctx.font = '12px Inter, "Noto Sans SC", sans-serif'
    ctx.fillStyle = '#444444'
    ctx.fillText(`最近邻孔 ${nearestNeighborText.value}`, box.x + 16, box.y + 52)
    ctx.fillText(`煤3-1 顶/底/厚 ${coalText.value}`, box.x + 16, box.y + 70)
    if (inset) {
        const insetImage = await loadImage(inset)
        if (insetImage) ctx.drawImage(insetImage, box.x + 8, box.y + 82, box.width - 16, box.height - 92)
    }
    return canvas.toDataURL('image/png')
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => resolve(null)
        image.src = src
    })
}

// ==================== 路由与快捷键 ====================

async function selectFigure(next: FigureId) {
    if (next === figureId.value) return
    const query = { ...route.query }
    delete query.fig
    await router.replace({
        name: 'ThesisCapture',
        params: { projectId: String(route.params.projectId ?? ''), figureId: next },
        query,
    })
}

async function setClean(value: boolean) {
    const query = { ...route.query }
    if (value) query.clean = '1'
    else delete query.clean
    await router.replace({ query })
}

async function toggleClean() {
    clean.value = !clean.value
    await setClean(clean.value)
}

function backToWorkspace() {
    router.push(workspaceLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function openSettlementWorkspace() {
    router.push('/workspace/local?toolbox=settlement')
}

function onKeydown(event: KeyboardEvent) {
    if (event.key === 'h' || event.key === 'H') {
        event.preventDefault()
        void toggleClean()
        return
    }
    if (event.key === 'Escape') {
        event.preventDefault()
        backToWorkspace()
        return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const index = CAPTURE_PRESETS.findIndex(item => item.id === figureId.value)
        const delta = event.key === 'ArrowRight' ? 1 : -1
        const next = CAPTURE_PRESETS[(index + delta + CAPTURE_PRESETS.length) % CAPTURE_PRESETS.length]
        void selectFigure(next.id)
    }
}

function formatFixed(value: number, digits: number) {
    return value.toFixed(digits)
}

watch(() => route.query.clean, value => { clean.value = readClean(value) })
watch(() => [context.contextKey, context.ready, figureId.value] as const, () => {
    stageReady.value = false
    snapshot.value = null
    sectionResult.value = null
    virtualResult.value = null
    void loadFigureData()
}, { immediate: true })
watch(virtualResult, async () => {
    await nextTick()
    renderInsetChart()
})

onMounted(() => {
    window.addEventListener('keydown', onKeydown)
    const rawPath = String(route.params.figureId ?? '')
    if (figureId.value !== rawPath) {
        void router.replace({
            name: 'ThesisCapture',
            params: { projectId: String(route.params.projectId ?? ''), figureId: figureId.value },
            query: route.query,
        })
    }
})

onUnmounted(() => {
    loadSeq += 1
    window.removeEventListener('keydown', onKeydown)
    insetChart?.dispose()
    insetChart = null
})
</script>

<style scoped>
.thesis-page {
    --paper: #ffffff;
    --ink: #111111;
    --ink-2: #444444;
    --rule: #9a9a9a;
    --rule-light: #e6e6e6;
    --anno: #b4442e;
    display: grid;
    grid-template-rows: 56px minmax(0, 1fr) auto;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #e9edf2;
    color: var(--ink);
    font-family: Inter, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
}

.thesis-page.is-clean {
    grid-template-rows: 1fr;
    background: var(--paper);
}

.capture-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 16px;
    background: #0a111d;
    color: #e8f0fa;
    border-bottom: 1px solid #1e3149;
    font-size: 11px;
}

.bar-back {
    height: 30px;
    padding: 0 10px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
    font-size: 11px;
}

.bar-back:hover { border-color: #57def4; color: #e8f0fa; }

.bar-title {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 190px;
}

.bar-title span {
    color: #7c93ab;
    font: 600 9px Bahnschrift, sans-serif;
    letter-spacing: .14em;
}

.bar-title b { font-size: 12px; font-weight: 600; }

.bar-version {
    color: #57def4;
    font: 600 10px Bahnschrift, 'Noto Sans SC', sans-serif;
    white-space: nowrap;
}

.bar-chips {
    display: flex;
    gap: 4px;
    margin-left: 6px;
}

.bar-chips button {
    height: 28px;
    padding: 0 9px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
    font-size: 11px;
}

.bar-chips button.active {
    border-color: #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
}

.bar-meta {
    display: flex;
    gap: 8px;
    margin-left: 6px;
    color: #7c93ab;
    font: 10px 'JetBrains Mono', Consolas, monospace;
}

.bar-actions {
    display: flex;
    gap: 6px;
    margin-left: auto;
}

.bar-ghost,
.bar-export {
    height: 30px;
    padding: 0 12px;
    border-radius: 3px;
    font-size: 11px;
}

.bar-ghost {
    border: 1px solid #304760;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
}

.bar-export {
    border: 1px solid #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
    cursor: pointer;
    font-weight: 600;
}

.bar-export:disabled {
    opacity: .45;
    cursor: not-allowed;
}

.capture-stage {
    display: grid;
    place-items: center;
    min-height: 0;
    padding: 18px;
    overflow: hidden;
}

.is-clean .capture-stage {
    padding: 0;
    background: var(--paper);
}

.paper-canvas {
    position: relative;
    width: min(100%, calc((100vh - 150px) * 16 / 9));
    aspect-ratio: 16 / 9;
    background: var(--paper);
    box-shadow: 0 8px 32px rgba(7, 18, 29, .25);
    overflow: hidden;
}

.paper-canvas.is-clean {
    width: min(100vw, calc(100vh * 16 / 9));
    max-width: 100vw;
    max-height: 100vh;
    box-shadow: none;
}

.paper-stage,
.paper-chart {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
}

.paper-legend.is-virtual {
    top: 4%;
    left: 4%;
    right: auto;
    bottom: auto;
}

.paper-legend {
    position: absolute;
    right: 4.2%;
    bottom: 5%;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    max-width: 44%;
    padding: 0;
    background: transparent;
    color: var(--ink);
    font-size: 12px;
    line-height: 1.4;
    pointer-events: none;
}

.legend-title {
    width: 100%;
    color: var(--ink-2);
    font-size: 11px;
    letter-spacing: .08em;
}

.legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink);
    font-size: 12px;
}

.legend-item i {
    width: 14px;
    height: 8px;
    border: 1px solid rgba(17, 17, 17, .35);
}

.measure-overlay {
    position: absolute;
    inset: 0;
    z-index: 4;
    width: 100%;
    height: 100%;
    pointer-events: none;
}

.virtual-inset {
    position: absolute;
    right: 3%;
    bottom: 5%;
    z-index: 5;
    width: 38%;
    min-width: 280px;
    padding: 8px 10px;
    border: 1px solid rgba(17, 17, 17, .35);
    background: rgba(255, 255, 255, .94);
    color: var(--ink);
    font-size: 10px;
}

.vi-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--rule-light);
}

.vi-head b { font-size: 11px; }
.vi-head span { color: var(--ink-2); font-family: 'JetBrains Mono', Consolas, monospace; font-size: 9px; }

.vi-chart {
    width: 100%;
    height: 300px;
}

.vi-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    color: var(--ink-2);
}

.vi-metrics b { color: var(--ink); font-weight: 600; }

.paper-error,
.settlement-unavailable {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 9px;
    padding: 40px;
    text-align: center;
    color: var(--ink);
}

.paper-error b,
.settlement-unavailable b { font-size: 18px; }

.paper-error span,
.settlement-unavailable span {
    max-width: 720px;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.7;
}

.paper-error small { color: var(--rule); font-family: Consolas, monospace; }

.settlement-unavailable button {
    margin-top: 6px;
    height: 32px;
    padding: 0 14px;
    border: 1px solid var(--ink);
    background: transparent;
    color: var(--ink);
    font-size: 12px;
    cursor: pointer;
}

.paper-loading {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--ink-2);
    background: rgba(255, 255, 255, .7);
}

.paper-loading small { font-size: 11px; font-family: 'JetBrains Mono', Consolas, monospace; }

.spinner {
    width: 22px;
    height: 22px;
    border: 2px solid rgba(17, 17, 17, .15);
    border-top-color: var(--ink);
    border-radius: 50%;
    animation: spin .8s linear infinite;
}

@keyframes spin { to { transform: rotate(360deg); } }

.capture-caption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 8px 18px;
    padding: 10px 20px;
    border-top: 1px solid #cdd5df;
    background: #f5f7fa;
    color: var(--ink-2);
    font-size: 11px;
    line-height: 1.6;
}

.caption-note { color: #6c7784; }
.caption-export { color: #1d6b45; }
.caption-hint { margin-left: auto; color: #8b95a1; }

@media (max-width: 1100px) {
    .bar-meta { display: none; }
    .bar-title { min-width: 0; }
}

@media (max-width: 760px) {
    .thesis-page { grid-template-rows: auto minmax(0, 1fr) auto; }
    .capture-bar { flex-wrap: wrap; padding: 8px 12px; }
    .bar-chips { overflow-x: auto; }
    .bar-actions { margin-left: 0; }
    .capture-stage { padding: 8px; }
    .paper-canvas { width: 100%; }
}

@media (prefers-reduced-motion: reduce) {
    .spinner { animation: none; }
}
</style>
