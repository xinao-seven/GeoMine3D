<template>
    <div ref="panelRef" class="section-profile" :class="{ fullscreen }"
        :data-object-count="objects.length" :data-ring-count="ringCount"
        :data-hole-count="visibleCorridor?.holeCount ?? 0" :data-segment-count="visibleCorridor?.segmentCount ?? 0">
        <div class="profile-head">
            <div class="profile-toolbar">
                <el-tag size="small" type="info">Java 正式版本分析</el-tag>
                <span class="line-meta">A({{ sectionStore.line.a.x.toFixed(3) }}, {{ sectionStore.line.a.y.toFixed(3) }}) →
                    B({{ sectionStore.line.b.x.toFixed(3) }}, {{ sectionStore.line.b.y.toFixed(3) }}) · {{ sectionStore.lineLengthM.toFixed(2) }} m · ±{{ sectionStore.line.corridorHalfWidthM }} m</span>
                <el-button size="small" @click="exportPng">导出 PNG</el-button>
                <el-button size="small" @click="toggleFullscreen">{{ fullscreen ? '返回同屏' : '全屏读图' }}</el-button>
            </div>
            <el-alert v-if="sectionStore.stale" title="新线计算中，当前显示上一剖线结果" type="warning" :closable="false" show-icon />
            <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon>
                <el-button v-if="sectionStore.corridorError" size="small" @click="sectionStore.retryCorridor()">重试走廊</el-button>
            </el-alert>
        </div>
        <aside class="object-list">
            <span class="list-head">SECTION OBJECTS</span>
            <template v-if="objects.length">
                <button v-for="obj in objects" :key="obj.objectCode" class="object-item"
                    :class="{ highlighted: highlightedObjectCode === obj.objectCode, hidden: !objectStates[obj.objectCode]?.visible }"
                    @click="toggleHighlight(obj.objectCode)">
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
                    <p class="ctl-note">点击对象行或图中区域高亮（再次点击取消），三维填充面同步；反向点击三维填充面也会高亮这里。</p>
                </div>
            </template>
            <div v-else class="list-empty">
                <template v-if="loading">剖面数据加载中…</template>
                <template v-else-if="loadError">{{ loadError }}</template>
                <template v-else>暂无剖面环数据<br />在工具箱「剖面填充」中启用后加载</template>
            </div>
            <p v-if="hasInternalLens" class="geometry-note">
                图中细窄的内部夹层是真实地层透镜（由其它地层充填），不是数据缺失；层位断开表示该层在此缺失。
            </p>
            <SectionBookmarkPanel />
        </aside>
        <div ref="chartRef" class="profile-chart"></div>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts'
import { storeToRefs } from 'pinia'
import { useSectionStore } from '@/stores/sectionStore'
import type { SectionObject, SectionRing } from '@/types'
import SectionBookmarkPanel from './SectionBookmarkPanel.vue'

/**
 * 二维剖面轮廓图（ECharts）。
 *
 * 与三维填充面共用 sectionStore 里的同一份 SectionResult 环数据：
 * - 环的绕向已由后端 DTO 归一（外环逆时针、洞顺时针），这里把同一对象的
 *   全部环拼成一条复合 SVG path，用非零环绕规则让洞自然透出；
 * - 坐标直接取后端全精度 `vertices`（与三维重建同源）；
 * - 按对象显隐/透明度/高亮直接读 store，与三维侧双向同步。
 */
const sectionStore = useSectionStore()
const { result, objects, corridor, loading, loadError, objectStates, highlightedObjectCode } = storeToRefs(sectionStore)
const panelRef = ref<HTMLDivElement>()
const fullscreen = ref(false)
const ringCount = computed(() => objects.value.reduce((sum, object) => sum + object.rings.length, 0))
const visibleCorridor = computed(() => {
    const data = corridor.value
    const line = sectionStore.line
    if (!data || Math.abs(data.a.x - line.a.x) > 1e-6 || Math.abs(data.a.y - line.a.y) > 1e-6
        || Math.abs(data.b.x - line.b.x) > 1e-6 || Math.abs(data.b.y - line.b.y) > 1e-6
        || data.corridorHalfWidthM !== line.corridorHalfWidthM) return null
    return data
})
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

/** 环的平面面积质心；退化时退回顶点平均。用于判断洞环被哪个对象充填。 */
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
    if (Math.abs(twiceArea) > 1e-9) {
        return [cx / (3 * twiceArea), cy / (3 * twiceArea)]
    }
    const sum = points.reduce((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0])
    return [sum[0] / points.length, sum[1] / points.length]
}

/** 射线法判断点是否在环内（顶点为 [s, z] 全精度坐标）。 */
function pointInRing(point: [number, number], ring: SectionRing): boolean {
    const [px, py] = point
    const points = ring.vertices
    let inside = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
        const [xi, yi] = points[i]
        const [xj, yj] = points[j]
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
            inside = !inside
        }
    }
    return inside
}

interface GeometryHint {
    /** 外轮廓段数：>1 表示该层沿剖面尖灭/缺失后重新出现 */
    exteriorCount: number
    /** 内部洞环数量 */
    holes: number
    /** 覆盖洞区域的其它对象名称（真实夹层的充填物） */
    fillers: string[]
}

/** 洞环内的一组采样点：质心 + 质心到边界的若干中点，兼容凹多边形。 */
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

/**
 * 把后端的 EXTERIOR/HOLE 技术口径翻译成用户可读的夹层说明。
 * 例：U04F3 泥岩的 1 个 HOLE 正好由 C22 局部煤2-2 的透镜环覆盖，
 * 说明它是真实夹层而不是数据缺口。
 */
const geometryHints = computed<Record<string, GeometryHint>>(() => {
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
        hints[object.objectCode] = {
            exteriorCount: exteriors.length,
            holes: holes.length,
            fillers: [...fillers],
        }
    }
    return hints
})

/** 当前剖面是否含真实内部夹层（用于面板的一句说明）。 */
const hasInternalLens = computed(() => Object.values(geometryHints.value).some(hint => hint.holes > 0))

/** 侧栏当前操作的对象（默认取高亮对象，否则第一个可见对象） */
const selectedCode = computed(() =>
    highlightedObjectCode.value
    ?? objects.value.find(obj => objectStates.value[obj.objectCode]?.visible)?.objectCode
    ?? objects.value[0]?.objectCode
    ?? '')

function toggleHighlight(code: string) {
    // 记录来源为二维侧：三维点击会记为 '3d'，双向联动取证时据此区分
    sectionStore.setHighlighted(code, '2d')
}

function setVisible(code: string, visible: boolean) {
    if (code) sectionStore.setObjectVisible(code, visible)
}

function setOpacity(code: string, opacity: number) {
    if (code) sectionStore.setObjectOpacity(code, opacity)
}

/** 把一个对象的全部环拼成复合 path（M…Z 重复子路径，洞靠非零环绕规则透出） */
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

function buildOption(): echarts.EChartsOption {
    const data = result.value
    if (!data) return { backgroundColor: 'transparent' }

    const [baseZMin, baseZMax] = data.zRangeM
    const corridorData = visibleCorridor.value
    const holeBars = corridorData?.holes.flatMap((hole, holeIndex) => hole.segments.map((segment, layerIndex) => ({
        hole, holeIndex, segment, layerIndex,
    }))) ?? []
    const elevations = holeBars.flatMap(bar => [bar.segment.topElevationM, bar.segment.bottomElevationM])
    const zMin = elevations.length ? Math.min(baseZMin, ...elevations) : baseZMin
    const zMax = elevations.length ? Math.max(baseZMax, ...elevations) : baseZMax
    const zPad = Math.max(10, (zMax - zMin) * 0.06)
    const textColor = '#a9bed4'
    const lineColor = '#304760'
    const gridColor = '#16263a'

    const series: echarts.CustomSeriesOption[] = objects.value.map(object => {
        const state = objectStates.value[object.objectCode]
        const highlighted = highlightedObjectCode.value === object.objectCode
        return {
            id: object.objectCode,
            name: object.name,
            type: 'custom',
            renderItem: (_params, api) => ({
                type: 'path',
                shape: { pathData: buildPathData(object, api) },
                style: {
                    fill: object.colorHex,
                    opacity: (state?.visible ?? true) ? (state?.opacity ?? 1) * 0.92 : 0,
                    stroke: highlighted ? '#57def4' : 'rgba(111, 138, 166, 0.45)',
                    lineWidth: highlighted ? 1.6 : 0.6,
                },
            }),
            // 复合 path 只需要一个触发坐标点
            data: [object.rings[0]?.vertices[0] ?? [0, zMin]],
            encode: { x: 0, y: 1 },
            clip: true,
            z: 2,
        }
    })

    // 高亮环叠层（F3）：三维点击某个对象后，二维图用高亮描边把“对应的环”
    // 单独画一遍。与基础填充分离，避免半透明对象挡住描边，也便于自动化断言。
    const highlightedObject = objects.value.find(obj => obj.objectCode === highlightedObjectCode.value)
    if (highlightedObject) {
        series.push({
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
        })
    }

    // 走廊实测孔使用 Java 的 sM/offsetM 与真实标高，不在浏览器重投影。
    const distances = corridorData?.holes.map(hole => hole.sM).sort((a, b) => a - b) ?? []
    const gaps = distances.slice(1).map((value, index) => value - distances[index])
    const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 100
    const barWidth = Math.min(36, Math.max(8, medianGap * 0.45))
    if (holeBars.length) {
        series.push({
            id: '__corridor_holes__', name: '走廊实测钻孔', type: 'custom', z: 6, clip: true,
            renderItem: (_params, api) => {
                const bar = holeBars[_params.dataIndex]
                if (!bar) return null
                const x0 = api.coord([bar.hole.sM - barWidth / 2, bar.segment.topElevationM])
                const x1 = api.coord([bar.hole.sM + barWidth / 2, bar.segment.bottomElevationM])
                return {
                    type: 'rect',
                    shape: { x: x0[0], y: x0[1], width: Math.max(2, x1[0] - x0[0]), height: Math.max(1, x1[1] - x0[1]) },
                    style: { fill: bar.segment.colorHex || '#b8c7bd', stroke: '#e8f0fa', lineWidth: 0.4, opacity: 0.96 },
                }
            },
            data: holeBars.map(bar => [bar.hole.sM, bar.segment.topElevationM]),
            encode: { x: 0, y: 1 },
            tooltip: { formatter: (params: any) => {
                const bar = holeBars[params.dataIndex]
                if (!bar) return ''
                return `<b>${bar.hole.code}</b><br/>${bar.segment.layerName}<br/>里程 ${bar.hole.sM.toFixed(3)} m · 偏距 ${bar.hole.offsetM >= 0 ? '+' : ''}${bar.hole.offsetM.toFixed(3)} m<br/>顶标高 ${bar.segment.topElevationM.toFixed(3)} m · 底标高 ${bar.segment.bottomElevationM.toFixed(3)} m<br/>来源 ${bar.segment.sourceRef}`
            } },
        })
        series.push({
            id: '__borehole_labels__', name: '孔号', type: 'custom', z: 7, silent: true,
            renderItem: (_params, api) => {
                const hole = corridorData!.holes[_params.dataIndex]
                if (!hole) return null
                const point = api.coord([hole.sM, hole.collar.z])
                return { type: 'text', style: { text: hole.code, x: point[0], y: point[1] - 5,
                    fill: '#e8f0fa', fontSize: 10, align: 'center', stroke: '#0d1726', lineWidth: 2 } }
            },
            data: corridorData!.holes.map(hole => [hole.sM, hole.collar.z]), encode: { x: 0, y: 1 },
        })
    }

    return {
        animation: false,
        backgroundColor: 'transparent',
        tooltip: {
            trigger: 'item',
            // 同屏时底部分析区只有 ~300px 高，ECharts 默认会把提示框限制在图表内导致
            // 末行被裁掉；挂到 body 上才能完整显示“内部夹层”说明。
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
                if (hint?.exteriorCount > 1) {
                    lines.push(`剖面由 ${hint.exteriorCount} 段组成（层位缺失处自然断开）`)
                }
                if (hint?.holes) {
                    // 不再写“含洞”这类技术词：告诉业主这是哪种夹层、由什么充填。
                    lines.push(hint.fillers.length
                        ? `内部夹层 ${hint.holes} 处：${hint.fillers.join('、')}（真实地层透镜，不是数据缺失）`
                        : `内部夹层 ${hint.holes} 处（源模型该处无其它地层充填）`)
                }
                return lines.join('<br/>')
            },
        },
        grid: { left: 62, right: 24, top: 34, bottom: 40 },
        xAxis: {
            type: 'value',
            name: '沿线距离（m）',
            nameLocation: 'middle',
            nameGap: 28,
            nameTextStyle: { color: textColor, fontSize: 11 },
            min: 0,
            max: data.lengthM,
            axisLabel: { color: textColor, fontSize: 11, showMaxLabel: false },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: '真实标高（m）',
            nameTextStyle: { color: textColor, fontSize: 11 },
            min: Math.floor(zMin - zPad),
            max: Math.ceil(zMax + zPad),
            axisLabel: { color: textColor, fontSize: 11, showMaxLabel: false },
            axisLine: { show: true, lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series,
    }
}

function renderChart() {
    if (!chart) return
    chart.setOption(buildOption(), true)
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

/** 全屏读图时 Esc 返回同屏；捕获阶段拦截，避免同时触发场景工具退出。 */
function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && fullscreen.value) {
        event.stopPropagation()
        fullscreen.value = false
    }
}

watch(fullscreen, async () => {
    await new Promise(resolve => requestAnimationFrame(resolve))
    chart?.resize()
})

onMounted(async () => {
    window.addEventListener('keydown', onKeydown, true)
    if (chartRef.value) {
        chart = echarts.init(chartRef.value)
        // 点击图中对象 → 高亮同步到三维（来源记为二维侧）
        chart.on('click', (params: any) => {
            if (params?.seriesId && params.seriesId !== '__section_highlight__') {
                sectionStore.setHighlighted(String(params.seriesId), '2d')
            }
        })
        resizeObserver = new ResizeObserver(() => chart?.resize())
        resizeObserver.observe(chartRef.value)
    }
    // 打开剖面页签即可看图，不强依赖三维开关
    if (!result.value) await sectionStore.ensureLoaded()
    renderChart()
})

onUnmounted(() => {
    window.removeEventListener('keydown', onKeydown, true)
    resizeObserver?.disconnect()
    chart?.dispose()
    chart = null
})

// 环数据 / 显隐 / 透明度 / 高亮任一变化都整图重绘（27 环量级，开销可忽略）
watch(
    () => [result.value, corridor.value, objectStates.value, highlightedObjectCode.value] as const,
    () => { renderChart() },
    { deep: true },
)
</script>

<style scoped>
.section-profile {
    width: 100%;
    height: 100%;
    display: grid;
    grid-template-columns: 210px minmax(300px, 1fr);
    /* 首行放工具栏/状态，第二行才是对象列表与图；告警多少不影响列布局 */
    grid-template-rows: auto minmax(0, 1fr);
    gap: 8px 14px;
    margin: 0 auto;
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
    gap: 6px;
    min-width: 0;
}

.profile-toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
}

.line-meta { flex: 1; color: #a9bed4; font: 11px Consolas, monospace; }

.object-list {
    grid-column: 1;
    grid-row: 2;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 10px 12px;
    border-left: 2px solid #57def4;
    background: #0a111d;
    overflow-y: auto;
}

.list-head {
    color: #6f8aa6;
    font: 8px Bahnschrift;
    letter-spacing: .13em;
    margin-bottom: 8px;
}

.object-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid transparent;
    background: transparent;
    color: #a9bed4;
    font-size: 11px;
    cursor: pointer;
    text-align: left;
}

.object-item:hover {
    background: #111d2e;
    color: #e8f0fa;
}

.object-item.highlighted {
    border-color: rgba(87, 222, 244, .55);
    background: rgba(87, 222, 244, .1);
    color: #e8f0fa;
}

.object-item.hidden {
    opacity: .45;
}

.color-chip {
    flex: none;
    width: 10px;
    height: 10px;
    border: 1px solid rgba(255, 255, 255, .25);
}

.object-name {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.object-area {
    font: 9px Bahnschrift;
    color: #7c93ab;
}

.item-controls {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid #1e3149;
}

.ctl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 0;
    font-size: 10px;
    color: #a9bed4;
}

.ctl-row .el-slider {
    flex: 1;
    min-width: 0;
}

.ctl-note {
    margin-top: 8px;
    font-size: 9px;
    line-height: 1.6;
    color: #6f8aa6;
}

.list-empty {
    margin: auto;
    color: #6f8aa6;
    font-size: 11px;
    text-align: center;
    line-height: 1.8;
}

/* 对“层内看起来空了一段”的一句解释：真实夹层/尖灭，不是数据缺失 */
.geometry-note {
    margin: 8px 0 10px;
    padding: 6px 8px;
    border-left: 2px solid #304760;
    background: #111d2e;
    color: #7c93ab;
    font-size: 9px;
    line-height: 1.6;
}

.profile-chart {
    grid-column: 2;
    grid-row: 2;
    min-width: 0;
    height: 100%;
    background: #0b1420;
    border: 1px solid #1e3149;
}

/* V2 深色主题：工具栏与 Element Plus 控件统一到工作台配色 */
.profile-toolbar :deep(.el-tag) {
    background: rgba(87, 222, 244, .1);
    border-color: rgba(87, 222, 244, .4);
    color: #57def4;
}

.profile-toolbar :deep(.el-button) {
    background: #111d2e;
    border-color: #304760;
    color: #a9bed4;
}

.profile-toolbar :deep(.el-button:hover) {
    border-color: #57def4;
    color: #e8f0fa;
    background: #16263a;
}

.object-list :deep(.el-slider__bar) { background-color: #57def4; }
.object-list :deep(.el-switch.is-checked .el-switch__core) { background-color: #2ec9e6; border-color: #2ec9e6; }
.object-list :deep(.el-button) { background: #111d2e; border-color: #304760; color: #a9bed4; }
.object-list :deep(.el-button:hover) { border-color: #57def4; color: #e8f0fa; }
</style>
