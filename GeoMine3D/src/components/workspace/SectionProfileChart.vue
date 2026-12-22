<template>
    <div ref="panelRef" class="section-profile" :class="{ fullscreen, 'objects-open': objectsOpen }"
        :data-object-count="objects.length" :data-ring-count="ringCount"
        :data-hole-count="corridorForDisplay?.holeCount ?? 0"
        :data-segment-count="corridorForDisplay?.segmentCount ?? 0"
        :data-selected-layer="readout.layerCode ?? ''" :data-cursor-s="readout.s ?? ''"
        :data-thickness="readout.thicknessM ?? ''" :data-applied-d="readout.appliedD ?? ''"
        :data-target-d="readout.targetD" :data-trend-points="linkStore.trendPoints.length">
        <div class="profile-head">
            <div class="profile-toolbar">
                <el-tag size="small" type="info">Java 正式版本分析</el-tag>
                <span class="line-meta">A({{ sectionStore.line.a.x.toFixed(3) }}, {{ sectionStore.line.a.y.toFixed(3) }}) →
                    B({{ sectionStore.line.b.x.toFixed(3) }}, {{ sectionStore.line.b.y.toFixed(3) }}) · {{ sectionStore.lineLengthM.toFixed(2) }} m · ±{{ sectionStore.line.corridorHalfWidthM }} m</span>
                <el-button size="small" title="对象与书签" :aria-expanded="objectsOpen"
                    @click="objectsOpen = !objectsOpen">对象与书签</el-button>
                <el-button size="small" @click="exportPng">导出 PNG</el-button>
                <el-button size="small" @click="toggleFullscreen">{{ fullscreen ? '返回同屏' : '全屏读图' }}</el-button>
            </div>
            <div class="profile-alerts">
                <el-alert v-if="sectionStore.stale" title="目标线已移动，当前显示上一已算剖面（旧填充留在响应自身位置）"
                    type="warning" :closable="false" show-icon class="profile-alert" />
                <el-alert v-if="corridorOnly" title="无环：当前仅显示走廊实测孔与里程轴" type="info"
                    :closable="false" show-icon class="profile-alert" />
                <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon class="profile-alert">
                    <el-button v-if="sectionStore.corridorError" size="small" @click="sectionStore.retryCorridor()">重试走廊</el-button>
                    <el-button v-if="sectionStore.ringError" size="small" @click="sectionStore.requestSection('retry')">重试剖面</el-button>
                </el-alert>
            </div>
        </div>

        <aside class="object-list" :class="{ floating: objectsOpen }">
            <button v-if="objectsOpen" class="objects-close" title="关闭对象与书签"
                @click="objectsOpen = false">收起对象与书签 ×</button>
            <span class="list-head">SECTION OBJECTS</span>
            <template v-if="objects.length">
                <button v-for="obj in objects" :key="obj.objectCode" class="object-item"
                    :data-code="obj.objectCode" :data-effective-hidden="effectiveStates[obj.objectCode]?.visible === false ? '1' : '0'"
                    :data-model-hidden="linkStore.isModelLayerVisible(obj.objectCode) ? '0' : '1'"
                    :class="{ highlighted: highlightedObjectCode === obj.objectCode, hidden: effectiveStates[obj.objectCode]?.visible === false }"
                    @click="toggleHighlight(obj.objectCode)"
                    @mouseenter="linkStore.hover(obj.objectCode, 'ui')"
                    @mouseleave="linkStore.hover(null, 'ui')">
                    <i class="color-chip" :style="{ background: obj.colorHex }"></i>
                    <span class="object-name">{{ obj.name }}</span>
                    <b class="object-area">{{ obj.netAreaM2.toLocaleString('en-US', { maximumFractionDigits: 0 }) }}</b>
                </button>
                <div class="item-controls">
                    <label class="ctl-row">
                        <span>显隐</span>
                        <el-switch :model-value="objectStates[selectedCode]?.visible ?? true" size="small"
                            @update:model-value="(v: boolean | string | number) => setVisible(selectedCode, Boolean(v))" />
                    </label>
                    <div class="ctl-row">
                        <span>透明度</span>
                        <el-slider :model-value="objectStates[selectedCode]?.opacity ?? 1" :min="0.05" :max="1"
                            :step="0.05" size="small" :show-tooltip="false"
                            @update:model-value="(v: number | number[]) => setOpacity(selectedCode, Number(v))" />
                    </div>
                    <p class="ctl-note">悬停预览、点击锁定；隐藏后自动切到下一可见相交层。模型总开关与剖面局部开关取交集，局部开关不反写总开关。</p>
                </div>
            </template>
            <div v-else class="list-empty">
                <template v-if="loading">剖面数据加载中…</template>
                <template v-else-if="loadError">{{ loadError }}</template>
                <template v-else>暂无剖面环数据</template>
            </div>
            <p v-if="hasInternalLens" class="geometry-note">
                图中细窄的内部夹层是真实地层透镜（由其它地层充填），不是数据缺失；层位断开表示该层在此缺失。
            </p>
            <SectionBookmarkPanel />
        </aside>

        <!-- 方案 A：底栏只保留 2D 剖面（s–高程 + 孔柱）与紧贴其下共用 s 轴的薄厚度条；
             扫掠趋势改为 3D 视口右上角浮动卡片（SweepTrend 在 GeoWorkspaceView 挂载） -->
        <div class="profile-body">
            <div class="main-column">
                <div ref="chartRef" class="profile-chart"></div>
                <div class="thickness-panel">
                    <div class="thickness-head">
                        <span class="th-kicker">THICKNESS s–厚度</span>
                        <b class="th-layer">{{ selectedLayerLabel }}</b>
                        <span class="th-status" :class="{ warn: thicknessStatusWarn }">{{ thicknessStatusText }}</span>
                    </div>
                    <div ref="thicknessRef" class="thickness-chart" data-testid="thickness-chart"></div>
                    <!-- P6e：沉陷已开且该层可采样时，叠加单独标轴的当前期 s–dz 细条（替换次要图例，保留厚度与扫掠趋势） -->
                    <div v-if="settlementStripActive" class="settlement-strip" data-testid="section-settlement-strip"
                        :data-state="stripState" :data-layer="stripLayer" :data-stage="store.stageIndex"
                        :data-profile-stage="stripProfile?.stageIndex ?? ''" :data-exact="stripExact ? '1' : '0'">
                        <div class="ss-head">
                            <span>沉陷 s–dz · 当前期</span>
                            <b>{{ store.stageLabel || '—' }} · {{ stripLayer }}</b>
                            <i>{{ stripState === 'pending' ? '待采样' : stripState === 'sampling' ? '本期采样中' : stripState === 'cached' ? '最近缓存' : '独立轴 m · 模拟' }}</i>
                        </div>
                        <div ref="stripChartRef" class="ss-chart" data-testid="section-settlement-strip-chart"></div>
                    </div>
                </div>
            </div>
        </div>

        <div class="profile-readout" data-testid="section-profile-readout">
            <span class="ro-layer">选层 <b data-testid="profile-readout-layer">{{ readout.layerCode ?? '—' }} {{ readout.layerName ?? '' }}</b></span>
            <span>里程 <b data-testid="profile-readout-s">{{ readout.s == null ? '—' : `${readout.s.toFixed(2)} m` }}</b></span>
            <span>顶/底 <b data-testid="profile-readout-top-bottom">{{ readout.topM == null ? '—' : readout.topM.toFixed(3) }} / {{ readout.bottomM == null ? '—' : readout.bottomM.toFixed(3) }} m</b></span>
            <span>合计厚 <b class="ro-strong" data-testid="profile-readout-thickness">{{ readout.thicknessM == null ? '—' : `${readout.thicknessM.toFixed(3)} m` }}</b></span>
            <span v-if="readout.segments.length > 1" class="ro-segments" data-testid="profile-readout-segments">
                分段 {{ readout.segments.map(seg => `${seg.top.toFixed(2)}–${seg.bottom.toFixed(2)}`).join(' · ') }}
            </span>
            <span>已算 <b data-testid="profile-readout-applied-d">{{ formatOffset(readout.appliedD) }}</b></span>
            <span>目标 <b data-testid="profile-readout-target-d">{{ formatOffset(readout.targetD) }}</b></span>
            <span v-if="readout.holeCount != null">走廊 <b>{{ readout.holeCount }} 孔 / {{ readout.segmentCount }} 段</b></span>
            <span class="ro-full-note" title="全剖面净面积由 Java 按全部对象计算，不随显隐变化">全剖面净面积：全部对象</span>
            <span v-if="notice" class="ro-notice" data-testid="profile-readout-notice">{{ notice }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 二维剖面与选层厚度图（P1 同线剖面 + P6d 双轴联动）。
 *
 * 布局（P6d 布局调整 · 方案 A）：
 * - 底栏只保留 2D 剖面（当前剖面 s–高程 + 孔柱）与紧贴其下、共用 s 轴的薄厚度条（约 70 px）；
 *   底栏默认高度 1920≈256 / 1280≈216，主图占满底栏宽度；
 * - 扫掠趋势已移出底栏，改为 3D 视口右上角浮动卡片（SweepTrend，由 GeoWorkspaceView 挂载）。
 *
 * - 主图 `.profile-chart` 保持既有 ECharts 实例与序列口径（F1/F3 依赖）：
 *   每个对象一条 custom series，id=objectCode，data[0]=环首顶点；
 * - 厚度曲线使用 sectionSamples 逐站求交（256–512 站，半开边/洞/多段合并）；
 * - 控件/游标/基准变化通过 analysisLinkStore 调度，不在指针移动时重建全部 series。
 */
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts'
import { storeToRefs } from 'pinia'
import { useSectionStore } from '@/stores/sectionStore'
import { useAnalysisLinkStore } from '@/stores/analysisLinkStore'
import { useSettlementStore } from '@/stores/settlementStore'
import {
    sampleLayerThicknessSeries,
    stationCountForWidth,
    type LayerThicknessSeries,
} from '@/analysis/sectionSamples'
import { cancelFrameTask, scheduleFrameTask } from '@/analysis/frameTasks'
import type { SectionObject, SectionRing } from '@/types'
import SectionBookmarkPanel from './SectionBookmarkPanel.vue'

const sectionStore = useSectionStore()
const linkStore = useAnalysisLinkStore()
const store = useSettlementStore()
const { result, objects, loading, loadError, objectStates, highlightedObjectCode } = storeToRefs(sectionStore)
/** P6e：有效显隐 = 剖面局部开关 × 模型总开关（交集）；局部开关仍只写 sectionStore.objectStates */
const effectiveStates = computed(() => linkStore.objectStatesEffective)
const panelRef = ref<HTMLDivElement>()
const chartRef = ref<HTMLDivElement>()
const thicknessRef = ref<HTMLDivElement>()
const { sectionFullscreen: fullscreen, objectsOpen } = storeToRefs(useWorkspaceStore())

const readout = computed(() => linkStore.readout)
const notice = computed(() => linkStore.notice)
const ringCount = computed(() => objects.value.reduce((sum, object) => sum + object.rings.length, 0))
const selectedLayerLabel = computed(() => {
    const code = readout.value.layerCode
    if (!code) return '未选择图层'
    return `${code} ${readout.value.layerName ?? ''}`.trim()
})
const formatOffset = (value: number | null | undefined) => {
    if (value == null || !Number.isFinite(value)) return '—'
    const sign = value > 1e-9 ? '+' : ''
    return `${sign}${Number(value.toFixed(2))} m`
}

/** 走廊是否与当前目标线一致（无环/独立走廊显示用） */
const corridorMatchesTargetLine = computed(() => {
    const data = sectionStore.corridor
    const line = sectionStore.line
    if (!data) return false
    return Math.abs(data.a.x - line.a.x) <= 1e-6 && Math.abs(data.a.y - line.a.y) <= 1e-6
        && Math.abs(data.b.x - line.b.x) <= 1e-6 && Math.abs(data.b.y - line.b.y) <= 1e-6
        && Math.abs(data.corridorHalfWidthM - line.corridorHalfWidthM) <= 1e-9
})

/**
 * 供显示/配对的走廊：环与走廊必须同快照键才拼图；
 * 环缺失或环失败时，允许独立显示与当前线一致的走廊（明确“无环”）。
 */
const corridorForDisplay = computed(() => {
    const data = sectionStore.corridor
    if (!data) return null
    if (result.value) {
        if (sectionStore.ringSnapshotKey && sectionStore.ringSnapshotKey === sectionStore.corridorSnapshotKey) return data
        if (sectionStore.ringError && corridorMatchesTargetLine.value) return data
        return null
    }
    return corridorMatchesTargetLine.value ? data : null
})
const corridorOnly = computed(() => Boolean(corridorForDisplay.value) && (!result.value || Boolean(sectionStore.ringError)))

// ==================== 主图（环 + 走廊孔） ====================

let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null
let mainCursorFrame = 0
let hoverFrame = 0
let pendingPointer: { s: number; z: number } | null = null
let lastHoverCode: string | null = null
let lastCompactLayout: boolean | null = null

function ringCentroid(ring: SectionRing): [number, number] {
    const points = ring.vertices
    let twiceArea = 0
    let cx = 0
    let cy = 0
    for (let i = 0; i < points.length - 1; i += 1) {
        const [x1, y1] = points[i]
        const [x2, y2] = points[i + 1]
        const cross = x1 * y2 - x2 * y1
        twiceArea += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    }
    if (Math.abs(twiceArea) > 1e-9) return [cx / (3 * twiceArea), cy / (3 * twiceArea)]
    const sum = points.reduce((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0])
    return [sum[0] / points.length, sum[1] / points.length]
}

function pointInRing(point: [number, number], ring: SectionRing): boolean {
    const [px, py] = point
    const points = ring.vertices
    let inside = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
        const [xi, yi] = points[i]
        const [xj, yj] = points[j]
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}

interface GeometryHint {
    exteriorCount: number
    holes: number
    fillers: string[]
}

function holeSamplePoints(ring: SectionRing): Array<[number, number]> {
    const centroid = ringCentroid(ring)
    const points = ring.vertices.slice(0, -1)
    const step = Math.max(1, Math.floor(points.length / 8))
    const samples: Array<[number, number]> = [centroid]
    for (let i = 0; i < points.length; i += step) {
        samples.push([(centroid[0] + points[i][0]) / 2, (centroid[1] + points[i][1]) / 2])
    }
    return samples
}

const geometryHintsCache = new WeakMap<object, Record<string, GeometryHint>>()
const geometryHints = computed<Record<string, GeometryHint>>(() => {
    const data = result.value
    if (!data) return {}
    const cached = geometryHintsCache.get(data)
    if (cached) return cached
    const hints: Record<string, GeometryHint> = {}
    for (const object of objects.value) {
        const exteriors = object.rings.filter(ring => ring.role === 'EXTERIOR')
        const holes = object.rings.filter(ring => ring.role === 'HOLE')
        const fillers = new Set<string>()
        for (const hole of holes) {
            const samples = holeSamplePoints(hole)
            for (const other of objects.value) {
                if (other.objectCode === object.objectCode) continue
                const covered = other.rings.some(ring => ring.role === 'EXTERIOR'
                    && samples.some(point => pointInRing(point, ring)))
                if (covered) fillers.add(other.name)
            }
        }
        hints[object.objectCode] = { exteriorCount: exteriors.length, holes: holes.length, fillers: [...fillers] }
    }
    geometryHintsCache.set(data, hints)
    return hints
})

const hasInternalLens = computed(() => Object.values(geometryHints.value).some(hint => hint.holes > 0))

const selectedCode = computed(() =>
    linkStore.displayLayerCode
    ?? highlightedObjectCode.value
    ?? objects.value.find(obj => effectiveStates.value[obj.objectCode]?.visible !== false)?.objectCode
    ?? objects.value[0]?.objectCode
    ?? '')

function toggleHighlight(code: string) {
    linkStore.pin(code, 'ui')
}

function setVisible(code: string, visible: boolean) {
    if (code) sectionStore.setObjectVisible(code, visible)
}

function setOpacity(code: string, opacity: number) {
    if (code) sectionStore.setObjectOpacity(code, opacity)
}

function buildPathData(object: SectionObject, api: any): string {
    const paths: string[] = []
    for (const ring of object.rings) {
        const points = ring.vertices.map(([s, z]) => api.coord([s, z]))
        if (points.length < 3) continue
        paths.push(points
            .map((point: number[], index: number) => `${index === 0 ? 'M' : 'L'}${point[0].toFixed(1)} ${point[1].toFixed(1)}`)
            .join(' ') + ' Z')
    }
    return paths.join(' ')
}

function cursorMarkLineData() {
    const s = linkStore.effectiveS
    if (s == null) return []
    return [{
        xAxis: s,
        lineStyle: { color: '#f4c46b', type: 'dashed', width: 1.2 },
        label: {
            formatter: `s ${s.toFixed(1)} m`, color: '#f4c46b', fontSize: 9,
            position: 'insideEndTop',
        },
    }]
}

function mainCursorSeriesId(): string | null {
    if (corridorOnly.value) return corridorForDisplay.value ? '__corridor_holes__' : null
    return objects.value[0]?.objectCode ?? (corridorForDisplay.value ? '__corridor_holes__' : null)
}

function buildHighlightSeries(highlightedObject: SectionObject, zMin: number): echarts.CustomSeriesOption {
    return {
        id: '__section_highlight__',
        name: `${highlightedObject.name}（高亮）`,
        type: 'custom',
        silent: true,
        renderItem: (_params, api) => ({
            type: 'path',
            shape: { pathData: buildPathData(highlightedObject, api) },
            style: {
                fill: 'rgba(87, 222, 244, 0.10)',
                stroke: '#57def4',
                lineWidth: 2.4,
                shadowBlur: 10,
                shadowColor: 'rgba(87, 222, 244, 0.65)',
            },
        }),
        data: [highlightedObject.rings[0]?.vertices[0] ?? [0, zMin]],
        encode: { x: 0, y: 1 },
        clip: true,
        z: 4,
    } as echarts.CustomSeriesOption
}

function buildOption(): echarts.EChartsOption {
    const data = result.value
    const corridorData = corridorForDisplay.value
    const showRings = !corridorOnly.value && Boolean(data)
    // 底栏方案 A 主图较矮：高度 <140 px 使用紧凑网格（全屏读图恢复完整轴名/边距）
    const compact = (chartRef.value?.clientHeight ?? 200) < 140
    lastCompactLayout = compact
    // 保留对象序列顺序（ECharts 显示列表顺序与夹具口径稳定）；有效隐藏对象 pathData 置空、opacity=0
    const ringObjects = showRings ? objects.value : []
    const baseZ = showRings && data ? data.zRangeM : null
    const corridorBars = corridorData?.holes.flatMap((hole, holeIndex) => hole.segments.map((segment, layerIndex) => ({
        hole, holeIndex, segment, layerIndex,
    }))) ?? []
    const elevations = corridorBars.flatMap(bar => [bar.segment.topElevationM, bar.segment.bottomElevationM])
    const fallbackZ = elevations.length ? [Math.min(...elevations), Math.max(...elevations)] : [0, 1]
    const zMinBase = baseZ ? Math.min(baseZ[0], ...(elevations.length ? elevations : [baseZ[0]])) : fallbackZ[0]
    const zMaxBase = baseZ ? Math.max(baseZ[1], ...(elevations.length ? elevations : [baseZ[1]])) : fallbackZ[1]
    const zPad = Math.max(10, (zMaxBase - zMinBase) * 0.06)
    const lengthM = showRings && data ? data.lengthM : (corridorData?.lengthM ?? 0)
    const textColor = '#a9bed4'
    const lineColor = '#304760'
    const gridColor = '#16263a'
    const firstSeriesId = mainCursorSeriesId()

    const series: any[] = ringObjects.map((object, index) => {
        const state = effectiveStates.value[object.objectCode] ?? objectStates.value[object.objectCode]
        const effectiveVisible = effectiveStates.value[object.objectCode]?.visible !== false
        const highlighted = effectiveVisible && highlightedObjectCode.value === object.objectCode
        return {
            id: object.objectCode,
            name: object.name,
            type: 'custom',
            renderItem: (_params: any, api: any) => ({
                type: 'path',
                shape: { pathData: effectiveVisible ? buildPathData(object, api) : '' },
                style: {
                    fill: effectiveVisible ? object.colorHex : 'transparent',
                    opacity: effectiveVisible ? (state?.opacity ?? 1) * 0.92 : 0,
                    stroke: highlighted ? '#57def4' : 'rgba(111, 138, 166, 0.45)',
                    lineWidth: highlighted ? 1.6 : 0.6,
                },
            }),
            data: [object.rings[0]?.vertices[0] ?? [0, zMinBase]],
            encode: { x: 0, y: 1 },
            clip: true,
            z: 2,
            ...(index === 0 && object.objectCode === firstSeriesId
                ? { markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: cursorMarkLineData() } }
                : {}),
        }
    })

    // 高亮环叠层（F3）：仅存在高亮对象时出现，避免 fixture 序列口径变化
    const highlightedObject = showRings
        ? objects.value.find(obj => obj.objectCode === highlightedObjectCode.value
            && effectiveStates.value[obj.objectCode]?.visible !== false)
        : undefined
    if (highlightedObject) series.push(buildHighlightSeries(highlightedObject, zMinBase))

    // 走廊实测孔使用 Java 的 sM/offsetM 与真实标高
    const distances = corridorData?.holes.map(hole => hole.sM).sort((a, b) => a - b) ?? []
    const gaps = distances.slice(1).map((value, index) => value - distances[index])
    const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 100
    const barWidth = Math.min(36, Math.max(8, medianGap * 0.45))
    if (corridorBars.length && corridorData) {
        series.push({
            id: '__corridor_holes__', name: '走廊实测钻孔', type: 'custom', z: 6, clip: true,
            ...(firstSeriesId === '__corridor_holes__'
                ? { markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: cursorMarkLineData() } }
                : {}),
            renderItem: (_params: any, api: any) => {
                const bar = corridorBars[_params.dataIndex]
                if (!bar) return null
                const x0 = api.coord([bar.hole.sM - barWidth / 2, bar.segment.topElevationM])
                const x1 = api.coord([bar.hole.sM + barWidth / 2, bar.segment.bottomElevationM])
                return {
                    type: 'rect',
                    shape: { x: x0[0], y: x0[1], width: Math.max(2, x1[0] - x0[0]), height: Math.max(1, x1[1] - x0[1]) },
                    style: { fill: bar.segment.colorHex || '#b8c7bd', stroke: '#e8f0fa', lineWidth: 0.4, opacity: 0.96 },
                }
            },
            data: corridorBars.map(bar => [bar.hole.sM, bar.segment.topElevationM]),
            encode: { x: 0, y: 1 },
            tooltip: {
                formatter: (params: any) => {
                    const bar = corridorBars[params.dataIndex]
                    if (!bar) return ''
                    return `<b>${bar.hole.code}</b><br/>${bar.segment.layerName}<br/>里程 ${bar.hole.sM.toFixed(3)} m · 偏距 ${bar.hole.offsetM >= 0 ? '+' : ''}${bar.hole.offsetM.toFixed(3)} m<br/>顶标高 ${bar.segment.topElevationM.toFixed(3)} m · 底标高 ${bar.segment.bottomElevationM.toFixed(3)} m`
                },
            },
        })
        series.push({
            id: '__borehole_labels__', name: '孔号', type: 'custom', z: 7, silent: true,
            renderItem: (_params: any, api: any) => {
                const hole = corridorData.holes[_params.dataIndex]
                if (!hole) return null
                const point = api.coord([hole.sM, hole.collar.z])
                return {
                    type: 'text',
                    style: {
                        text: hole.code, x: point[0], y: point[1] - 5,
                        fill: '#e8f0fa', fontSize: 10, align: 'center', stroke: '#0d1726', lineWidth: 2,
                    },
                }
            },
            data: corridorData.holes.map(hole => [hole.sM, hole.collar.z]),
            encode: { x: 0, y: 1 },
        })
    }

    const xAxis: any = {
        type: 'value',
        min: 0,
        max: lengthM,
        axisLabel: { color: textColor, fontSize: compact ? 8 : 9, showMaxLabel: false },
        axisLine: { lineStyle: { color: lineColor } },
        splitLine: { lineStyle: { color: gridColor } },
    }
    const yAxis: any = {
        type: 'value',
        min: Math.floor(zMinBase - zPad),
        max: Math.ceil(zMaxBase + zPad),
        axisLabel: { color: textColor, fontSize: compact ? 8 : 9, showMaxLabel: false },
        axisLine: { show: true, lineStyle: { color: lineColor } },
        splitLine: { lineStyle: { color: gridColor } },
    }
    if (!compact) {
        xAxis.name = '沿线距离（m）'
        xAxis.nameLocation = 'middle'
        xAxis.nameGap = 20
        xAxis.nameTextStyle = { color: textColor, fontSize: 10 }
        yAxis.name = '真实标高（m）'
        yAxis.nameTextStyle = { color: textColor, fontSize: 10 }
    }

    return {
        animation: false,
        backgroundColor: 'transparent',
        tooltip: {
            trigger: 'item',
            appendToBody: true,
            confine: false,
            formatter: (params: any) => {
                const object = objects.value.find(obj => obj.objectCode === params.seriesId)
                if (!object) return ''
                const hint = geometryHints.value[object.objectCode]
                const lines = [
                    `<b>${object.name}</b>`,
                    `净面积 ${object.netAreaM2.toLocaleString('en-US', { minimumFractionDigits: 2 })} m²`,
                ]
                if (hint?.exteriorCount > 1) lines.push(`剖面由 ${hint.exteriorCount} 段组成（层位缺失处自然断开）`)
                if (hint?.holes) {
                    lines.push(hint.fillers.length
                        ? `内部夹层 ${hint.holes} 处：${hint.fillers.join('、')}（真实地层透镜，不是数据缺失）`
                        : `内部夹层 ${hint.holes} 处（源模型该处无其它地层充填）`)
                }
                return lines.join('<br/>')
            },
        },
        // 底栏压缩到 250 px 级别后主图高度较小：紧凑模式收紧网格，避免坐标轴吃掉绘图区
        grid: compact
            ? { left: 44, right: 10, top: 8, bottom: 16 }
            : { left: 56, right: 16, top: 24, bottom: 28 },
        xAxis,
        yAxis,
        series,
    }
}

function renderMainChart() {
    if (!chart) return
    try { chart.dispatchAction({ type: 'hideTip' }) } catch { /* 图表未就绪 */ }
    chart.setOption(buildOption(), true)
    scheduleMainCursor()
}

function scheduleMainRender() {
    // 主剖面图重建优先级最高，与三维填充/厚度重建错帧执行
    scheduleFrameTask('section-main-chart', () => {
        if (!chart) return
        renderMainChart()
    }, { priority: 0 })
}

/** 游标只更新第一条序列的 markLine，避免逐次重建全部 series */
function updateMainCursor() {
    if (!chart) return
    const seriesId = mainCursorSeriesId()
    if (!seriesId) return
    chart.setOption({
        series: [{
            id: seriesId,
            markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: cursorMarkLineData() },
        }],
    })
}

function scheduleMainCursor() {
    if (mainCursorFrame) return
    mainCursorFrame = requestAnimationFrame(() => {
        mainCursorFrame = 0
        updateMainCursor()
    })
}

function pixelToSection(offsetX: number, offsetY: number): [number, number] | null {
    if (!chart) return null
    try {
        const converted = chart.convertFromPixel({ gridIndex: 0 }, [offsetX, offsetY])
        if (!Array.isArray(converted)) return null
        const s = Number(converted[0])
        const z = Number(converted[1])
        if (!Number.isFinite(s) || !Number.isFinite(z)) return null
        return [s, z]
    } catch {
        return null
    }
}

/** 图中同层悬停：按 (s,z) 找包含该点的可见对象（不依赖 ECharts mouseover，重建后仍一致） */
function layerAtPoint(s: number, z: number): string | null {
    if (!result.value || corridorOnly.value) return null
    for (let i = objects.value.length - 1; i >= 0; i -= 1) {
        const object = objects.value[i]
        if (effectiveStates.value[object.objectCode]?.visible === false) continue
        const sample = linkStore.sampleAt(s, object.objectCode)
        if (sample.intervals.some(interval => z >= interval.bottom - 1e-6 && z <= interval.top + 1e-6)) {
            return object.objectCode
        }
    }
    return null
}

function schedulePointerHover() {
    if (hoverFrame) return
    hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0
        const pointer = pendingPointer
        if (!pointer) return
        linkStore.hoverSAt(pointer.s, 'chart')
        const code = layerAtPoint(pointer.s, pointer.z)
        if (code !== lastHoverCode) {
            lastHoverCode = code
            if (code) linkStore.hover(code, 'chart')
            else linkStore.hover(null, 'chart')
        }
    })
}

function clearPointerHover() {
    pendingPointer = null
    if (hoverFrame) { cancelAnimationFrame(hoverFrame); hoverFrame = 0 }
    if (lastHoverCode) {
        lastHoverCode = null
        linkStore.hover(null, 'chart')
    }
    linkStore.hoverSAt(null, 'chart')
}

function exportPng() {
    if (!chart) { ElMessage.warning('图表尚未就绪'); return }
    chart.resize()
    const link = document.createElement('a')
    link.href = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#0d1726' })
    link.download = `section-BB-${Date.now()}.png`
    link.click()
    ElMessage.success('剖面 PNG 已导出（环、钻孔与坐标轴）')
}

function toggleFullscreen() {
    fullscreen.value = !fullscreen.value
}

// ==================== 选层厚度曲线 ====================

let thicknessChart: echarts.ECharts | null = null
let thicknessObserver: ResizeObserver | null = null
const thicknessData = ref<LayerThicknessSeries | null>(null)
let thicknessCode: string | null = null
let thicknessFrame = 0
let thicknessCursorFrame = 0
let thicknessRebuildPending = false

const thicknessStatusText = computed(() => {
    const data = thicknessData.value
    if (!data) return readout.value.hasResult ? '未选择图层' : '等待剖面响应'
    let noHit = 0
    let errors = 0
    let zero = 0
    for (const status of data.status) {
        if (status === 'no-hit' || status === 'missing') noHit += 1
        else if (status === 'topology-error') errors += 1
        else if (status === 'zero') zero += 1
    }
    if (errors) return `拓扑异常断线 ${errors} 站`
    if (noHit === data.status.length) return '该层在此范围无相交'
    if (zero === data.status.length) return '零厚'
    const parts = [`${data.stations} 站`]
    if (noHit) parts.push(`无交 ${noHit} 站`)
    if (zero) parts.push(`零厚 ${zero} 站`)
    return parts.join(' · ')
})
const thicknessStatusWarn = computed(() => {
    const data = thicknessData.value
    if (!data) return false
    return data.status.some(status => status === 'topology-error' || status === 'missing')
})

function buildThicknessOption(): echarts.EChartsOption {
    const data = thicknessData.value
    const lengthM = result.value?.lengthM ?? 0
    const textColor = '#a9bed4'
    const lineColor = '#304760'
    const gridColor = '#16263a'
    if (!data) {
        return {
            animation: false,
            backgroundColor: 'transparent',
            grid: { left: 46, right: 12, top: 6, bottom: 16 },
            xAxis: { type: 'value', min: 0, max: Math.max(lengthM, 1), axisLabel: { show: false }, axisLine: { lineStyle: { color: lineColor } }, splitLine: { show: false } },
            yAxis: { type: 'value', axisLabel: { show: false }, axisLine: { show: false }, splitLine: { show: false } },
            series: [],
        }
    }
    const points = data.s.map((s, index) => [s, data.thickness[index]])
    return {
        animation: false,
        backgroundColor: 'transparent',
        tooltip: {
            trigger: 'axis',
            appendToBody: true,
            confine: false,
            backgroundColor: '#0d1726',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 10 },
            formatter: (params: any) => {
                const item = Array.isArray(params) ? params[0] : params
                if (!item) return ''
                const s = Number(Array.isArray(item.value) ? item.value[0] : item.axisValue)
                if (!Number.isFinite(s)) return ''
                const sample = linkStore.sampleAt(s, thicknessCode)
                if (sample.status === 'no-hit' || sample.status === 'missing') {
                    return `<b>s = ${s.toFixed(2)} m</b><br/>${sample.reason ?? '无相交'}`
                }
                if (sample.status === 'topology-error') return `<b>s = ${s.toFixed(2)} m</b><br/>${sample.reason}`
                const lines = [`<b>s = ${s.toFixed(2)} m</b>`, `厚度合计 ${(sample.thicknessM ?? 0).toFixed(3)} m`]
                if (sample.segments.length > 1) {
                    sample.segments.forEach((seg, index) => lines.push(`分段 ${index + 1} 顶/底：${seg.top.toFixed(3)} / ${seg.bottom.toFixed(3)} m`))
                } else if (sample.segments[0]) {
                    lines.push(`顶 ${sample.segments[0].top.toFixed(3)} m · 底 ${sample.segments[0].bottom.toFixed(3)} m`)
                }
                return lines.join('<br/>')
            },
        },
        grid: { left: 46, right: 12, top: 4, bottom: 16 },
        xAxis: {
            type: 'value',
            min: 0,
            max: lengthM,
            axisLabel: { color: textColor, fontSize: 8, showMaxLabel: false },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: 'm',
            nameTextStyle: { color: textColor, fontSize: 8 },
            scale: true,
            axisLabel: { color: textColor, fontSize: 8 },
            axisLine: { show: true, lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series: [{
            id: '__thickness_curve__',
            name: '选层厚度（m）',
            type: 'line',
            data: points,
            connectNulls: false,
            showSymbol: false,
            lineStyle: { color: '#57def4', width: 1.5 },
            itemStyle: { color: '#57def4' },
            areaStyle: { color: 'rgba(87, 222, 244, 0.12)' },
            clip: true,
            markLine: {
                silent: true,
                symbol: ['none', 'none'],
                animation: false,
                data: cursorMarkLineData() as any,
            },
        }],
    }
}

function rebuildThickness() {
    const res = result.value
    const code = linkStore.selectedLayerCode
    const object = res?.objects.find(item => item.objectCode === code)
    const length = res?.lengthM ?? 0
    if (object && length > 0) {
        const widthPx = thicknessRef.value?.clientWidth ?? 360
        const stations = stationCountForWidth(widthPx)
        thicknessData.value = sampleLayerThicknessSeries(object, length, stations)
        thicknessCode = object.objectCode
    } else {
        thicknessData.value = null
        thicknessCode = code
    }
    if (thicknessChart) {
        try { thicknessChart.dispatchAction({ type: 'hideTip' }) } catch { /* 图表未就绪 */ }
        thicknessChart.setOption(buildThicknessOption(), true)
    }
    scheduleThicknessCursor()
}

function scheduleThicknessRebuild() {
    thicknessRebuildPending = true
    scheduleFrameTask('section-thickness', () => {
        thicknessRebuildPending = false
        rebuildThickness()
    }, { priority: 2 })
}

function updateThicknessCursor() {
    if (!thicknessChart) return
    if (!thicknessData.value) return
    thicknessChart.setOption({
        series: [{
            id: '__thickness_curve__',
            type: 'line',
            markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: cursorMarkLineData() as any },
        }],
    })
}

function scheduleThicknessCursor() {
    if (thicknessCursorFrame) return
    thicknessCursorFrame = requestAnimationFrame(() => {
        thicknessCursorFrame = 0
        updateThicknessCursor()
    })
}

function thicknessPixelToS(offsetX: number, offsetY: number): number | null {
    if (!thicknessChart) return null
    try {
        const converted = thicknessChart.convertFromPixel({ gridIndex: 0 }, [offsetX, offsetY])
        if (!Array.isArray(converted)) return null
        const s = Number(converted[0])
        return Number.isFinite(s) ? s : null
    } catch {
        return null
    }
}

// ==================== P6e 沉陷当前期 s–dz 细条（勘探线结果区叠加，单独标轴） ====================
// 规则：沉陷已开且有场、当前选层在场 manifest 可采样时才显示；保留选层厚度与扫掠趋势；
// 拖动中只显示最近匹配缓存或「待采样」，停稳后只取当前期新线（不每步扫掠再打四期请求）；
// 地质环与厚度仍标 Java 原始剖面（本细条只是模拟显示的 s–dz）。
const stripChartRef = ref<HTMLDivElement>()
let stripChart: echarts.ECharts | null = null
let stripObserver: ResizeObserver | null = null
let stripSyncTimer: ReturnType<typeof setTimeout> | null = null

const stripLayer = computed(() => linkStore.selectedLayerCode ?? '')
const settlementStripActive = computed(() => store.enabled
    && store.capability === 'ready'
    && Boolean(store.activeFieldId)
    && Boolean(stripLayer.value)
    && store.isLayerSampleable(stripLayer.value))

function stripLineNow() {
    return {
        a: { x: sectionStore.line.a.x, y: sectionStore.line.a.y },
        b: { x: sectionStore.line.b.x, y: sectionStore.line.b.y },
    }
}

const exactStripProfile = computed(() => {
    if (!settlementStripActive.value) return null
    // 依赖响应式状态：profile / 缓存条数 / 最后键变化都会重新求值
    void store.profile
    void store.profileCacheInfo.entries
    void store.profileCacheInfo.lastKey
    const line = stripLineNow()
    const p = store.profile
    if (p && p.layer === stripLayer.value && p.stageIndex === store.stageIndex
        && Math.abs(p.a.x - line.a.x) < 1e-6 && Math.abs(p.a.y - line.a.y) < 1e-6
        && Math.abs(p.b.x - line.b.x) < 1e-6 && Math.abs(p.b.y - line.b.y) < 1e-6) {
        return p
    }
    return store.cachedProfile(line, stripLayer.value, store.stageIndex)
})

const nearestStrip = computed(() => {
    if (!settlementStripActive.value) return null
    void store.profile
    void store.profileCacheInfo.entries
    void store.profileCacheInfo.lastKey
    return store.nearestCachedProfile(stripLineNow(), stripLayer.value, store.stageIndex)
})

const stripProfile = computed(() => exactStripProfile.value ?? nearestStrip.value?.profile ?? null)
const stripExact = computed(() => Boolean(exactStripProfile.value))
const stripState = computed<'ready' | 'cached' | 'pending' | 'sampling'>(() => {
    if (!settlementStripActive.value) return 'pending'
    if (stripExact.value) return 'ready'
    if (linkStore.dragLock) return nearestStrip.value ? 'cached' : 'pending'
    if (store.profileLoading) return 'sampling'
    if (nearestStrip.value) return 'cached'
    return 'pending'
})

function scheduleStripSync(delay = 260) {
    if (stripSyncTimer !== null) { clearTimeout(stripSyncTimer); stripSyncTimer = null }
    if (!settlementStripActive.value || linkStore.dragLock) return
    stripSyncTimer = setTimeout(() => {
        stripSyncTimer = null
        if (!settlementStripActive.value || linkStore.dragLock) return
        // 仅取当前期新线（prefetch:false），不每步扫掠/拖动打四期请求
        void store.syncProfileFor(stripLineNow(), {
            layer: stripLayer.value, stage: store.stageIndex, prefetch: false,
        })
    }, delay)
}

watch(
    () => [settlementStripActive.value, stripLayer.value, store.stageIndex, linkStore.dragLock,
        sectionStore.line.a.x, sectionStore.line.a.y, sectionStore.line.b.x, sectionStore.line.b.y] as const,
    (now, prev) => {
        const active = now[0]
        if (!active) {
            if (stripSyncTimer !== null) { clearTimeout(stripSyncTimer); stripSyncTimer = null }
            return
        }
        if (now[3]) {
            // 正在拖动勘探线：不请求新线，界面显示最近匹配缓存或「待采样」
            if (stripSyncTimer !== null) { clearTimeout(stripSyncTimer); stripSyncTimer = null }
            return
        }
        const lineChanged = !prev || prev[4] !== now[4] || prev[5] !== now[5] || prev[6] !== now[6] || prev[7] !== now[7]
        const contextChanged = !prev || prev[0] !== now[0] || prev[1] !== now[1] || prev[2] !== now[2]
        const dragEnded = Boolean(prev?.[3]) && !now[3]
        if (lineChanged || contextChanged || dragEnded) scheduleStripSync(lineChanged || dragEnded ? 260 : 60)
    },
)

function buildStripOption(): echarts.EChartsOption {
    const p = stripProfile.value
    const points = (p?.points ?? []).map((point: { s: number; dz: number }) => [point.s, normalizeStripDz(point.dz)])
    const values = points.map(point => point[1])
    const min = Math.min(0, ...values)
    const max = Math.max(0, ...values)
    const dim = !stripExact.value
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 32, right: 8, top: 4, bottom: 12 },
        tooltip: { show: false },
        xAxis: {
            type: 'value',
            min: 0,
            max: Math.max(p?.lengthM ?? sectionStore.lineLengthM, 1),
            axisLabel: { show: false },
            axisTick: { show: false },
            axisLine: { lineStyle: { color: '#304760' } },
            splitLine: { show: false },
        },
        yAxis: {
            type: 'value',
            min: Math.min(min * 1.1, -0.05),
            max: Math.max(max * 1.1, 0.05),
            axisLabel: {
                color: dim ? '#6f8aa6' : '#a9bed4', fontSize: 7,
                formatter: (value: number) => value.toFixed(1),
            },
            axisLine: { show: true, lineStyle: { color: '#304760' } },
            splitLine: { lineStyle: { color: '#16263a' } },
        },
        series: [{
            id: '__section_settlement_strip__',
            name: '沉陷 s–dz (m)',
            type: 'line',
            data: points,
            connectNulls: false,
            showSymbol: false,
            smooth: true,
            lineStyle: { color: dim ? '#8a7a5c' : '#f2c46d', width: 1.3, opacity: dim ? 0.7 : 1 },
            itemStyle: { color: '#f2c46d' },
            areaStyle: { color: dim ? 'rgba(242,196,109,0.08)' : 'rgba(242,196,109,0.2)' },
        }],
    }
}

function normalizeStripDz(value: number) {
    return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

function renderStripChart() {
    if (!settlementStripActive.value) {
        if (stripChart) { stripChart.dispose(); stripChart = null }
        stripObserver?.disconnect(); stripObserver = null
        return
    }
    if (!stripChartRef.value) return
    if (!stripChart) {
        stripChart = echarts.init(stripChartRef.value)
        stripObserver = new ResizeObserver(() => stripChart?.resize())
        stripObserver.observe(stripChartRef.value)
    }
    stripChart.setOption(buildStripOption(), true)
}

watch(
    () => [settlementStripActive.value, stripProfile.value, stripExact.value, stripState.value,
        store.stageIndex, stripLayer.value, sectionStore.lineLengthM] as const,
    async () => {
        await nextTick()
        renderStripChart()
    },
)

// ==================== 生命周期 ====================

watch(fullscreen, async () => {
    await nextTick()
    await new Promise(resolve => requestAnimationFrame(resolve))
    chart?.resize()
    thicknessChart?.resize()
    scheduleMainRender()
    scheduleMainCursor()
    scheduleThicknessCursor()
    scheduleThicknessRebuild()
})

watch(
    () => [result.value, sectionStore.corridor, sectionStore.ringSnapshotKey,
        sectionStore.corridorSnapshotKey, sectionStore.ringError, corridorOnly.value] as const,
    () => {
        scheduleMainRender()
        scheduleThicknessRebuild()
    },
)

watch(objectStates, () => { scheduleMainRender() }, { deep: true })
watch(effectiveStates, () => { scheduleMainRender() }, { deep: true })
watch(highlightedObjectCode, () => { scheduleMainRender() })
watch(() => linkStore.selectedLayerCode, () => { scheduleThicknessRebuild() })
watch(() => sectionStore.result?.lengthM, () => { scheduleThicknessRebuild() })
watch(
    () => [linkStore.effectiveS, linkStore.hoverS] as const,
    () => { scheduleMainCursor(); scheduleThicknessCursor() },
)
watch(() => sectionStore.sessionEpoch, () => {
    if (mainCursorFrame) { cancelAnimationFrame(mainCursorFrame); mainCursorFrame = 0 }
    cancelFrameTask('section-main-chart')
    cancelFrameTask('section-thickness')
    thicknessRebuildPending = false
    if (thicknessFrame) { cancelAnimationFrame(thicknessFrame); thicknessFrame = 0 }
    if (thicknessCursorFrame) { cancelAnimationFrame(thicknessCursorFrame); thicknessCursorFrame = 0 }
    if (hoverFrame) { cancelAnimationFrame(hoverFrame); hoverFrame = 0 }
    pendingPointer = null
    lastHoverCode = null
    try { chart?.dispatchAction({ type: 'hideTip' }) } catch { /* 图表已销毁 */ }
    try { thicknessChart?.dispatchAction({ type: 'hideTip' }) } catch { /* 图表已销毁 */ }
})

onMounted(async () => {
    if (chartRef.value) {
        chart = echarts.init(chartRef.value)
        chart.on('click', (params: any) => {
            const seriesId = params?.seriesId ? String(params.seriesId) : ''
            if (seriesId && seriesId !== '__section_highlight__' && seriesId !== '__corridor_holes__' && seriesId !== '__borehole_labels__') {
                linkStore.pin(seriesId, '2d')
            }
            const ox = Number(params?.event?.offsetX ?? params?.event?.zrX)
            const oy = Number(params?.event?.offsetY ?? params?.event?.zrY)
            if (Number.isFinite(ox) && Number.isFinite(oy)) {
                const converted = pixelToSection(ox, oy)
                if (converted) linkStore.seek(converted[0], 'chart')
            }
        })
        const zr = chart.getZr()
        zr.on('mousemove', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const converted = pixelToSection(ox, oy)
            if (!converted) return
            pendingPointer = { s: converted[0], z: converted[1] }
            schedulePointerHover()
        })
        zr.on('click', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const converted = pixelToSection(ox, oy)
            if (converted) linkStore.seek(converted[0], 'chart')
        })
        zr.on('globalout', () => { clearPointerHover() })
        resizeObserver = new ResizeObserver(() => {
            chart?.resize()
            // 高度跨过紧凑/完整网格阈值时重建一次，否则只更新游标
            const nowCompact = (chartRef.value?.clientHeight ?? 200) < 140
            if (lastCompactLayout !== null && lastCompactLayout !== nowCompact) scheduleMainRender()
            else scheduleMainCursor()
        })
        resizeObserver.observe(chartRef.value)
    }
    if (thicknessRef.value) {
        thicknessChart = echarts.init(thicknessRef.value)
        thicknessChart.on('click', (params: any) => {
            const ox = Number(params?.event?.offsetX ?? params?.event?.zrX)
            const oy = Number(params?.event?.offsetY ?? params?.event?.zrY)
            if (Number.isFinite(ox) && Number.isFinite(oy)) {
                const s = thicknessPixelToS(ox, oy)
                if (s != null) linkStore.seek(s, 'chart')
            } else if (Array.isArray(params?.value)) {
                linkStore.seek(Number(params.value[0]), 'chart')
            }
        })
        const zr = thicknessChart.getZr()
        zr.on('mousemove', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const s = thicknessPixelToS(ox, oy)
            if (s != null) linkStore.hoverSAt(s, 'chart')
        })
        zr.on('click', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const s = thicknessPixelToS(ox, oy)
            if (s != null) linkStore.seek(s, 'chart')
        })
        zr.on('globalout', () => { linkStore.hoverSAt(null, 'chart') })
        thicknessObserver = new ResizeObserver(() => {
            thicknessChart?.resize()
            scheduleThicknessRebuild()
        })
        thicknessObserver.observe(thicknessRef.value)
    }
    if (!result.value) await sectionStore.ensureLoaded()
    thicknessRebuildPending = false
    renderMainChart()
    rebuildThickness()
})

onUnmounted(() => {
    fullscreen.value = false
    objectsOpen.value = false
    if (stripSyncTimer !== null) { clearTimeout(stripSyncTimer); stripSyncTimer = null }
    stripObserver?.disconnect(); stripObserver = null
    stripChart?.dispose(); stripChart = null
    if (mainCursorFrame) cancelAnimationFrame(mainCursorFrame)
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    if (thicknessFrame) cancelAnimationFrame(thicknessFrame)
    if (thicknessCursorFrame) cancelAnimationFrame(thicknessCursorFrame)
    cancelFrameTask('section-main-chart')
    cancelFrameTask('section-thickness')
    resizeObserver?.disconnect()
    thicknessObserver?.disconnect()
    try { chart?.dispatchAction({ type: 'hideTip' }) } catch { /* ignore */ }
    try { thicknessChart?.dispatchAction({ type: 'hideTip' }) } catch { /* ignore */ }
    chart?.dispose()
    thicknessChart?.dispose()
    chart = null
    thicknessChart = null
})
</script>

<style scoped>
.section-profile {
    position: relative;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    display: grid;
    grid-template-columns: 168px minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr) auto;
    gap: 4px 10px;
    padding: 4px 8px 3px;
    min-height: 0;
    overflow: hidden;
}

.section-profile.fullscreen {
    position: fixed;
    inset: 0;
    z-index: 2400;
    padding: 16px;
    background: #0d1726;
}

.profile-head {
    grid-column: 1 / -1;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.profile-toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.line-meta { flex: 1; min-width: 0; color: #a9bed4; font: 10.5px Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 告警浮层：不参与网格高度，避免 stale 切换时图表 resize 抖动 */
.profile-alerts {
    position: absolute;
    top: 30px;
    right: 12px;
    z-index: 30;
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-width: min(520px, 70%);
    pointer-events: none;
}
.profile-alerts > * { pointer-events: auto; }
.profile-alert { padding: 3px 8px; box-shadow: 0 4px 16px rgba(0, 0, 0, .45); }
.profile-alert :deep(.el-alert__title) { font-size: 10px; line-height: 1.4; }
.profile-alert :deep(.el-alert__content) { display: flex; align-items: center; gap: 6px; }

.object-list {
    grid-column: 1;
    grid-row: 2;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 7px 8px;
    border-left: 2px solid #57def4;
    background: #0a111d;
    overflow-y: auto;
}

.list-head { color: #6f8aa6; font: 8px Bahnschrift; letter-spacing: .13em; margin-bottom: 5px; }

.object-item {
    display: flex; align-items: center; gap: 6px; padding: 4px 6px;
    border: 1px solid transparent; background: transparent; color: #a9bed4;
    font-size: 10.5px; cursor: pointer; text-align: left;
}
.object-item:hover { background: #111d2e; color: #e8f0fa; }
.object-item.highlighted { border-color: rgba(87, 222, 244, .55); background: rgba(87, 222, 244, .1); color: #e8f0fa; }
.object-item.hidden { opacity: .45; }
.color-chip { flex: none; width: 9px; height: 9px; border: 1px solid rgba(255, 255, 255, .25); }
.object-name { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.object-area { font: 8.5px Bahnschrift; color: #7c93ab; }

.item-controls { margin-top: 6px; padding-top: 6px; border-top: 1px solid #1e3149; }
.ctl-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 0; font-size: 9.5px; color: #a9bed4; }
.ctl-row .el-slider { flex: 1; min-width: 0; }
.ctl-note { margin-top: 4px; font-size: 8.5px; line-height: 1.5; color: #6f8aa6; }
.list-empty { margin: auto; color: #6f8aa6; font-size: 10px; text-align: center; line-height: 1.7; }
.geometry-note { margin: 6px 0; padding: 5px 6px; border-left: 2px solid #304760; background: #111d2e; color: #7c93ab; font-size: 8.5px; line-height: 1.5; }

.profile-body {
    grid-column: 2;
    grid-row: 2;
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
}
.main-column {
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-rows: minmax(0, 1fr) 70px;
    gap: 4px;
}
.profile-chart {
    min-width: 0;
    min-height: 0;
    height: 100%;
    background: #0b1420;
    border: 1px solid #1e3149;
}
.thickness-panel {
    position: relative;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: #0b1420;
    border: 1px solid #1e3149;
}
.thickness-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 1px 6px 0;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
}
.th-kicker { font: 8px Bahnschrift, sans-serif; letter-spacing: .12em; color: #57def4; }
.th-layer { font-size: 10px; color: #cfe0ef; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.th-status { font-size: 8.5px; color: #7c93ab; margin-left: auto; overflow: hidden; text-overflow: ellipsis; }
.th-status.warn { color: #f4c46b; }
.thickness-chart { flex: 1; min-height: 0; min-width: 0; width: 100%; }

/* P6e 沉陷当前期 s–dz 细条：叠加在厚度面板右侧，保留厚度曲线与扫掠趋势 */
.settlement-strip {
    position: absolute; right: 5px; top: 11px; width: min(360px, 38%);
    height: calc(100% - 14px); z-index: 6; display: flex; flex-direction: column;
    background: rgba(10, 17, 29, 0.88); border: 1px solid #304760; border-radius: 2px;
    pointer-events: none; overflow: hidden;
}
.ss-head {
    flex: none; display: flex; align-items: baseline; gap: 5px; padding: 1px 5px 0;
    white-space: nowrap; overflow: hidden;
}
.ss-head span { font: 7.5px Bahnschrift, sans-serif; letter-spacing: .1em; color: #f2c46d; }
.ss-head b { font-size: 8.5px; color: #cfe0ef; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.ss-head i { margin-left: auto; font-style: normal; font-size: 7.5px; color: #7c93ab; }
.ss-chart { flex: 1; min-height: 0; min-width: 0; width: 100%; }

.profile-readout {
    grid-column: 1 / -1;
    grid-row: 3;
    flex: none;
    min-height: 20px;
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 12px;
    padding: 1px 8px;
    background: #0a111d;
    border: 1px solid #1e3149;
    color: #7c93ab;
    font: 9px Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
}
.profile-readout b { color: #cfe0ef; font-weight: 500; }
.profile-readout .ro-strong { color: #f4c46b; }
.profile-readout .ro-notice { color: #f4c46b; overflow: hidden; text-overflow: ellipsis; }
.ro-segments { color: #a9bed4; overflow: hidden; text-overflow: ellipsis; }
.ro-full-note { color: #7c93ab; }

.profile-toolbar :deep(.el-tag) { background: rgba(87, 222, 244, .1); border-color: rgba(87, 222, 244, .4); color: #57def4; }
.profile-toolbar :deep(.el-button) { height: 22px; padding: 0 8px; background: #111d2e; border-color: #304760; color: #a9bed4; }
.profile-toolbar :deep(.el-button:hover) { border-color: #57def4; color: #e8f0fa; background: #16263a; }
.object-list :deep(.el-slider__bar) { background-color: #57def4; }
.object-list :deep(.el-switch.is-checked .el-switch__core) { background-color: #2ec9e6; border-color: #2ec9e6; }
.object-list :deep(.el-button) { background: #111d2e; border-color: #304760; color: #a9bed4; }
.object-list :deep(.el-button:hover) { border-color: #57def4; color: #e8f0fa; }

/* 1280×800：压窄（隐藏对象列，图例功能仍在 1920 使用），主图占满宽度，厚度条约 60 px */
@media (max-width: 1499px) {
    .section-profile { grid-template-columns: minmax(0, 1fr); padding: 2px 6px 2px; gap: 2px 0; }
    .object-list { display: none; }
    .profile-body { grid-column: 1; }
    .main-column { grid-template-rows: minmax(0, 1fr) 60px; gap: 3px; }
    .profile-readout { min-height: 18px; gap: 8px; font-size: 8px; padding: 0 4px; }
    .line-meta { font-size: 9px; }
    .profile-toolbar { gap: 5px; }
    .profile-toolbar :deep(.el-button) { height: 20px; padding: 0 6px; }
    .thickness-head { padding: 0 5px; }
    .settlement-strip { width: 34%; right: 4px; top: 9px; height: calc(100% - 11px); }
    .ss-head i { display: none; }
    .ro-full-note { display: none; }
}
@media (max-width: 1499px) and (max-height: 900px) {
    .profile-head { gap: 2px; }
    .profile-toolbar :deep(.el-tag) { display: none; }
}
.section-profile.objects-open { grid-template-columns: minmax(0, 1fr); }
.section-profile.objects-open .profile-body { grid-column: 1; }
.object-list.floating {
    display: flex; position: fixed; inset: auto 16px 40px auto; z-index: 1100;
    width: min(320px, 90vw); max-height: calc(100vh - 108px); box-shadow: 0 10px 36px #0009;
}
.object-list.floating > * { flex-shrink: 0; }
.objects-close {
    position: sticky; top: 0; z-index: 2; margin-bottom: 8px; padding: 7px;
    color: #57def4; background: #111d2e; border: 1px solid #304760; cursor: pointer;
}
</style>
