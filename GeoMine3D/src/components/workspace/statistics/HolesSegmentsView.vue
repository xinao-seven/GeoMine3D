<template>
    <section class="stat-view holes-view" data-testid="stat-view-holes" data-view="holes"
        :data-source="store.source" :data-filter-active="filterActive ? '1' : '0'"
        :data-filter-hit="filtered.hitCount" :data-filter-total="filtered.totalCount">
        <div class="holes-head">
            <div>
                <span class="sv-kicker">BOREHOLES / SEGMENTS</span>
                <h3>钻孔与层段</h3>
            </div>
            <div class="holes-source-note" data-testid="holes-source-version">
                当前模型 {{ store.version?.id || '—' }} · {{ store.sourceLabel }}来自版本 {{ store.sourceVersion || '—' }}
            </div>
        </div>

        <!-- 钻探规模 KPI -->
        <div class="kpi-row" data-testid="holes-kpi">
            <article class="kpi-card" data-testid="holes-kpi-holes">
                <span>钻孔数</span>
                <b>{{ display(holes.count, store.boreholesLoading) }}<small>孔</small></b>
                <em>{{ store.sourceLabel }} · {{ store.source }}</em>
            </article>
            <article class="kpi-card" data-testid="holes-kpi-segments">
                <span>层段数</span>
                <b>{{ display(holes.segmentCount, store.boreholesLoading) }}<small>段</small></b>
                <em>全部层段（含零厚）</em>
            </article>
            <article class="kpi-card" data-testid="holes-kpi-total-depth">
                <span>总进尺</span>
                <b>{{ displayNum(holes.depth.sum, 2, store.boreholesLoading) }}<small>m</small></b>
                <em>有效孔深 {{ holes.depth.validCount }} 孔 · 缺失 {{ holes.depth.missingCount }} 孔</em>
            </article>
            <article class="kpi-card" data-testid="holes-kpi-depth-stats">
                <span>孔深均值 / 范围</span>
                <b>{{ displayNum(holes.depth.mean, 3, store.boreholesLoading) }}<small>m</small></b>
                <em>均值 · {{ rangeText(holes.depth.min, holes.depth.max) }} m</em>
            </article>
            <article class="kpi-card compact" data-testid="holes-kpi-incomplete"
                :data-incomplete-count="holes.incompleteHoles.length">
                <span>数据不全</span>
                <b>{{ display(holes.incompleteHoles.length, store.boreholesLoading) }}<small>孔</small></b>
                <em :title="holes.incompleteHoles.join('、')">
                    {{ holes.incompleteHoles.length ? holes.incompleteHoles.join('、') : '缺 segments 的孔单列' }}
                </em>
            </article>
        </div>

        <!-- 两张直方图 -->
        <div class="chart-grid">
            <article class="sv-card chart-card" :class="{ selected: store.selectedBinInfo?.kind === 'elevation' }"
                data-testid="stat-elevation-card" :data-selected-bin="selectedElevationIndex">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">COLLAR ELEVATION · 每孔 1 样本</span>
                        <h3>孔口高程分布</h3>
                    </div>
                    <div class="chart-meta">
                        <span data-testid="stat-elevation-valid">有效 {{ holes.collar.validCount }}</span>
                        <span data-testid="stat-elevation-missing" class="warn">缺失 {{ holes.collar.missingCount }}</span>
                        <span data-testid="stat-elevation-mean">均值 {{ fmt(holes.elevationHistogram.mean, 3) }} {{ unitLabel }}</span>
                        <span data-testid="stat-elevation-range">范围 {{ rangeText(holes.elevationHistogram.min, holes.elevationHistogram.max) }} {{ unitLabel }}</span>
                    </div>
                </header>
                <div class="chart-box">
                    <div ref="elevationRef" class="hist-chart" data-testid="stat-elevation-chart"></div>
                    <div v-if="store.boreholesLoading && !store.boreholes" class="sv-placeholder chart-overlay">正在读取孔口高程…</div>
                    <div v-else-if="store.boreholesError" class="sv-placeholder error chart-overlay">孔口高程读取失败：{{ store.boreholesError }}</div>
                    <div v-else-if="!holes.elevationHistogram.validCount" class="sv-empty" data-testid="stat-elevation-empty">
                        当前来源没有有效孔口高程样本（缺失 {{ holes.collar.missingCount }} 孔）。
                    </div>
                </div>
                <div v-if="store.selectedBinInfo?.kind === 'elevation'" class="bin-filter-banner">
                    已选箱：{{ store.selectedBinInfo.label }} {{ unitLabel }}
                    <button type="button" data-testid="elevation-clear-filter" @click="store.clearBinFilter()">清除筛选</button>
                </div>
            </article>

            <article class="sv-card chart-card" :class="{ selected: store.selectedBinInfo?.kind === 'thickness' }"
                data-testid="stat-thickness-card" :data-selected-bin="selectedThicknessIndex">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">THICKNESS · bottomDepthM − topDepthM</span>
                        <h3>层厚分布</h3>
                    </div>
                    <div class="chart-meta">
                        <span data-testid="stat-thickness-valid">有效 {{ holes.thickness.validCount }}</span>
                        <span data-testid="stat-thickness-missing" class="warn">缺失 {{ holes.thickness.missingCount }}</span>
                        <span data-testid="stat-thickness-negative" class="bad">负厚异常 {{ holes.thickness.negativeCount }}</span>
                        <span data-testid="stat-thickness-zero">零厚 {{ holes.thickness.zeroCount }}</span>
                        <span data-testid="stat-thickness-mean">均值 {{ fmt(holes.thicknessHistogram.mean, 3) }} {{ unitLabel }}</span>
                        <span data-testid="stat-thickness-range">范围 {{ rangeText(holes.thicknessHistogram.min, holes.thicknessHistogram.max) }} {{ unitLabel }}</span>
                    </div>
                </header>
                <div class="chart-box">
                    <div ref="thicknessRef" class="hist-chart" data-testid="stat-thickness-chart"></div>
                    <div v-if="store.boreholesLoading && !store.boreholes" class="sv-placeholder chart-overlay">正在读取层段…</div>
                    <div v-else-if="store.boreholesError" class="sv-placeholder error chart-overlay">层厚读取失败：{{ store.boreholesError }}</div>
                    <div v-else-if="!holes.thicknessHistogram.validCount" class="sv-empty" data-testid="stat-thickness-empty">
                        当前来源没有有效层厚样本（缺失 {{ holes.thickness.missingCount }} 段）。
                    </div>
                </div>
                <div v-if="store.selectedBinInfo?.kind === 'thickness'" class="bin-filter-banner">
                    已选箱：{{ store.selectedBinInfo.label }} {{ unitLabel }}
                    <button type="button" data-testid="thickness-clear-filter" @click="store.clearBinFilter()">清除筛选</button>
                </div>
            </article>
        </div>

        <!-- 孔表与分层 -->
        <article class="sv-card table-card" data-testid="holes-table-card">
            <header class="sv-card-head">
                <div>
                    <span class="sv-kicker">HOLE TABLE · 按 code 排序</span>
                    <h3>孔表与分层</h3>
                </div>
                <div class="table-meta">
                    <span data-testid="holes-filter-status" class="filter-status" :class="{ active: filterActive }">
                        {{ filterActive ? `命中 ${filtered.hitCount} / 总数 ${filtered.totalCount}` : `全部 ${filtered.totalCount} 孔` }}
                    </span>
                    <span v-if="filterActive && store.selectedBinInfo" class="filter-detail">
                        {{ store.selectedBinInfo.kind === 'elevation' ? '孔口高程' : '层厚' }} · {{ store.selectedBinInfo.label }} {{ unitLabel }}
                    </span>
                    <button v-if="filterActive" type="button" class="clear-filter" data-testid="holes-clear-filter"
                        @click="store.clearBinFilter()">清除选箱</button>
                    <span class="unit-hint">表内深度/厚度固定 m · 图轴单位 {{ unitLabel }}</span>
                </div>
            </header>

            <div v-if="store.boreholesLoading && !store.boreholes" class="sv-placeholder">正在读取钻孔层段…</div>
            <div v-else-if="store.boreholesError" class="sv-placeholder error">钻孔读取失败：{{ store.boreholesError }}</div>
            <div v-else class="table-scroll">
                <table class="hole-table" data-testid="holes-table">
                    <thead>
                        <tr>
                            <th></th>
                            <th>孔号</th>
                            <th>X / m</th>
                            <th>Y / m</th>
                            <th>孔口高程 / m</th>
                            <th>孔深 / m</th>
                            <th>段数</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-if="!displayRows.length" class="empty-row" data-testid="holes-table-empty">
                            <td colspan="7">
                                {{ filterActive ? '当前选中箱没有命中钻孔，清除筛选查看全部。' : '当前来源没有钻孔数据。' }}
                            </td>
                        </tr>
                        <template v-for="row in displayRows" :key="row.id">
                            <tr class="hole-row" data-testid="hole-row" :data-hole-code="row.code"
                                :data-selected="store.selectedHoleCode === row.code ? '1' : '0'"
                                :class="{ selected: store.selectedHoleCode === row.code, incomplete: row.segmentsIncomplete }"
                                @click="store.selectHole(row.code)">
                                <td>
                                    <button type="button" class="expand-btn" :aria-expanded="isExpanded(row.code)"
                                        :data-testid="`hole-expand-${row.code}`"
                                        @click.stop="toggle(row.code)">{{ isExpanded(row.code) ? '▾' : '▸' }}</button>
                                </td>
                                <td class="code">{{ row.code }}</td>
                                <td>{{ fmtCoord(row.xM) }}</td>
                                <td>{{ fmtCoord(row.yM) }}</td>
                                <td>{{ row.collarZM === null ? '—' : row.collarZM.toFixed(2) }}</td>
                                <td>{{ row.totalDepthM === null ? '—' : row.totalDepthM.toFixed(2) }}</td>
                                <td>
                                    <template v-if="row.segmentsIncomplete">—<small class="incomplete-tag">数据不全</small></template>
                                    <template v-else-if="filterActive && store.selectedBinInfo?.kind === 'thickness'">
                                        {{ row.segmentCount }}<small> / {{ row.totalSegmentCount }}</small>
                                    </template>
                                    <template v-else>{{ row.segmentCount }}</template>
                                </td>
                            </tr>
                            <tr v-if="isExpanded(row.code)" class="segments-row"
                                :data-testid="`hole-segments-${row.code}`">
                                <td colspan="7">
                                    <div v-if="!row.segments.length" class="seg-empty">该孔没有层段记录（数据不全）。</div>
                                    <table v-else class="seg-table">
                                        <thead>
                                            <tr>
                                                <th>序</th>
                                                <th>原始层名</th>
                                                <th>层编码</th>
                                                <th>顶深 / m</th>
                                                <th>底深 / m</th>
                                                <th>厚度 / m</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            <tr v-for="seg in row.segments" :key="seg.id" data-testid="hole-segment"
                                                :class="{ negative: seg.negativeThickness, zero: seg.zeroThickness }">
                                                <td>{{ seg.sequenceNo ?? '—' }}</td>
                                                <td>{{ seg.layerName }}</td>
                                                <td>{{ seg.assetCode || '—' }}</td>
                                                <td>{{ seg.topDepthM === null ? '—' : seg.topDepthM.toFixed(2) }}</td>
                                                <td>{{ seg.bottomDepthM === null ? '—' : seg.bottomDepthM.toFixed(2) }}</td>
                                                <td>
                                                    <template v-if="seg.missingThickness">—（缺失）</template>
                                                    <template v-else-if="seg.negativeThickness">
                                                        <span class="bad">异常</span> {{ seg.thicknessM?.toFixed(2) }}
                                                    </template>
                                                    <template v-else-if="seg.zeroThickness">0.00（零厚）</template>
                                                    <template v-else>{{ seg.thicknessM?.toFixed(2) }}</template>
                                                </td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </td>
                            </tr>
                        </template>
                    </tbody>
                </table>
            </div>
        </article>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计视图 2/4 · 钻孔与层段（方案 §2 holes 卡片）。
 * 默认全量实测 182 孔 / 3268 段，可切冻结快照；两图点箱筛选下方孔表，
 * 卡片/分箱总数不变；工程表固定米。
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useStatisticsStore } from '@/stores/statisticsStore'
import type { HistogramResult, HoleRow } from '@/analysis/statistics'

const store = useStatisticsStore()
const elevationRef = ref<HTMLDivElement>()
const thicknessRef = ref<HTMLDivElement>()
let elevationChart: echarts.ECharts | null = null
let thicknessChart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null
const expanded = reactive<Record<string, boolean>>({})

const holes = computed(() => store.holes)
const filtered = computed(() => store.filteredHoleResult)
const filterActive = computed(() => filtered.value.active && Boolean(store.selectedBinInfo))
const displayRows = computed<HoleRow[]>(() =>
    [...filtered.value.rows].sort((a, b) => a.code.localeCompare(b.code)))
const unitLabel = computed(() => store.unit === 'cm' ? 'cm' : 'm')
const selectedElevationIndex = computed(() =>
    store.selectedBinInfo?.kind === 'elevation' ? String(store.selectedBinInfo.binIndex) : '')
const selectedThicknessIndex = computed(() =>
    store.selectedBinInfo?.kind === 'thickness' ? String(store.selectedBinInfo.binIndex) : '')

function display(value: number | null, loading: boolean) {
    if (loading && value === null) return '…'
    return value === null ? '—' : String(value)
}
function displayNum(value: number | null, digits: number, loading: boolean) {
    if (loading && value === null) return '…'
    return value === null ? '—' : value.toFixed(digits)
}
function fmt(value: number | null, digits: number) {
    return value === null ? '—' : value.toFixed(digits)
}
function fmtCoord(value: number | null) {
    return value === null ? '—' : value.toFixed(2)
}
function rangeText(min: number | null, max: number | null) {
    return min === null || max === null ? '—' : `${min.toFixed(2)}–${max.toFixed(2)}`
}
function isExpanded(code: string) {
    return Boolean(expanded[code])
}
function toggle(code: string) {
    expanded[code] = !expanded[code]
}

function buildOption(hist: HistogramResult, title: string, color: string, kind: 'elevation' | 'thickness'): echarts.EChartsOption {
    const selectedIndex = store.selectedBinInfo?.kind === kind ? store.selectedBinInfo.binIndex : -1
    const unit = hist.unit === 'cm' ? 'cm' : 'm'
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 46, right: 14, top: 26, bottom: 44 },
        tooltip: {
            trigger: 'axis',
            backgroundColor: '#0e1a29',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 11 },
            formatter: (params: any) => {
                const item = Array.isArray(params) ? params[0] : params
                const bin = hist.bins[item?.dataIndex ?? -1]
                return bin ? `${title}<br/>${bin.label} ${unit}<br/>样本 ${bin.count}` : title
            },
        },
        xAxis: {
            type: 'category',
            name: `${kind === 'elevation' ? '孔口高程' : '层厚'} / ${unit}`,
            nameLocation: 'middle',
            nameGap: 28,
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            data: hist.bins.map(bin => bin.label),
            axisLabel: { color: '#7c93ab', fontSize: 9, interval: 0, rotate: hist.bins.length > 6 ? 26 : 0 },
            axisLine: { lineStyle: { color: '#304760' } },
            axisTick: { show: false },
        },
        yAxis: {
            type: 'value',
            name: title,
            minInterval: 1,
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            axisLabel: { color: '#7c93ab', fontSize: 9 },
            splitLine: { lineStyle: { color: 'rgba(48,71,96,.55)' } },
        },
        series: [{
            name: title,
            type: 'bar',
            barMaxWidth: 26,
            data: hist.counts.map((count, index) => ({
                value: count,
                itemStyle: {
                    color: index === selectedIndex ? '#ffd36b' : color,
                    opacity: index === selectedIndex ? 1 : 0.86,
                    borderRadius: [1, 1, 0, 0],
                },
            })),
        }],
    }
}

function renderCharts() {
    if (elevationRef.value) {
        if (!elevationChart) {
            elevationChart = echarts.init(elevationRef.value)
            elevationChart.on('click', (params: any) => {
                if (typeof params?.dataIndex === 'number') store.selectBin('elevation', params.dataIndex)
            })
        }
        elevationChart.setOption(buildOption(holes.value.elevationHistogram, '孔数', '#9b8cff', 'elevation'), true)
    }
    if (thicknessRef.value) {
        if (!thicknessChart) {
            thicknessChart = echarts.init(thicknessRef.value)
            thicknessChart.on('click', (params: any) => {
                if (typeof params?.dataIndex === 'number') store.selectBin('thickness', params.dataIndex)
            })
        }
        thicknessChart.setOption(buildOption(holes.value.thicknessHistogram, '层段数', '#57def4', 'thickness'), true)
    }
}

const renderSignature = computed(() => JSON.stringify({
    source: store.source,
    unit: store.unit,
    binCount: store.binCount,
    loading: store.boreholesLoading,
    error: store.boreholesError,
    selected: store.selectedBinInfo ? [store.selectedBinInfo.kind, store.selectedBinInfo.binIndex] : null,
    elevation: [holes.value.elevationHistogram.validCount, holes.value.elevationHistogram.missingCount, holes.value.elevationHistogram.bins.map(b => [b.label, b.count])],
    thickness: [holes.value.thicknessHistogram.validCount, holes.value.thicknessHistogram.missingCount, holes.value.thicknessHistogram.bins.map(b => [b.label, b.count])],
}))

watch(renderSignature, async () => {
    await nextTick()
    renderCharts()
})

function scrollToSelectedHole() {
    const code = store.selectedHoleCode
    if (!code) return
    if (filterActive.value && !filtered.value.rows.some(row => row.code === code)) {
        store.clearBinFilter()
    }
    void nextTick(() => {
        const row = document.querySelector(`[data-testid="hole-row"][data-hole-code="${CSS.escape(code)}"]`)
        row?.scrollIntoView({ block: 'nearest' })
    })
}

watch(() => store.selectedHoleCode, () => { scrollToSelectedHole() })

// 来源切换清空展开状态，图/表/标题一起换源。
watch(() => store.source, () => {
    for (const key of Object.keys(expanded)) delete expanded[key]
})

onMounted(() => {
    renderCharts()
    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
            elevationChart?.resize()
            thicknessChart?.resize()
        })
        if (elevationRef.value) resizeObserver.observe(elevationRef.value)
        if (thicknessRef.value) resizeObserver.observe(thicknessRef.value)
    }
    scrollToSelectedHole()
})

onUnmounted(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
    elevationChart?.dispose()
    thicknessChart?.dispose()
    elevationChart = null
    thicknessChart = null
})
</script>

<style scoped>
.stat-view { height: 100%; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.holes-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.sv-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.holes-head h3 { margin-top: 2px; font-size: 15px; font-weight: 600; color: #e8f0fa; }
.holes-source-note { color: #8fa6bd; font-size: 10px; border: 1px solid #1e3149; background: #0a111d; padding: 4px 9px; }
.kpi-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.kpi-card { padding: 9px 11px; border: 1px solid #1e3149; border-left: 2px solid #57def4; background: #111d2e; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.kpi-card span { color: #7c93ab; font-size: 9.5px; }
.kpi-card b { color: #e8f0fa; font: 600 19px/1.15 Bahnschrift, 'Noto Sans SC', sans-serif; }
.kpi-card b small { margin-left: 3px; font-size: 9px; font-weight: 400; color: #7c93ab; }
.kpi-card em { font-style: normal; color: #6f8aa6; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chart-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; min-height: 230px; }
.sv-card { border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.chart-card { position: relative; min-height: 230px; }
.chart-card.selected { border-color: rgba(255, 211, 107, .55); box-shadow: 0 0 0 1px rgba(255, 211, 107, .15); }
.sv-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sv-card-head h3 { margin-top: 2px; font-size: 12.5px; font-weight: 600; color: #e8f0fa; }
.chart-meta { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 3px 8px; color: #8fa6bd; font-size: 9px; white-space: nowrap; max-width: 62%; }
.chart-meta .warn { color: #f4c46b; }
.chart-meta .bad { color: #ff8d8d; }
.chart-box { position: relative; flex: 1; min-height: 150px; display: flex; flex-direction: column; }
.hist-chart { flex: 1; min-height: 150px; width: 100%; }
.sv-placeholder { display: grid; place-items: center; min-height: 130px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; }
.sv-placeholder.error { color: #f4c46b; }
.chart-overlay { position: absolute; inset: 0; min-height: 0; z-index: 2; background: #0d1726; }
.sv-empty { position: absolute; inset: 0; z-index: 2; display: grid; place-items: center; color: #7c93ab; font-size: 10px; pointer-events: none; padding: 12px; text-align: center; background: #0d1726; }
.bin-filter-banner { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border: 1px solid rgba(255, 211, 107, .35); background: rgba(255, 211, 107, .07); color: #ffd98a; font-size: 9.5px; }
.bin-filter-banner button, .clear-filter { margin-left: auto; border: 1px solid #304760; background: transparent; color: #cfe0ef; font-size: 9.5px; padding: 3px 8px; cursor: pointer; }
.bin-filter-banner button:hover, .clear-filter:hover { border-color: #57def4; color: #fff; }
.table-card { flex: 1; min-height: 260px; }
.table-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; font-size: 9.5px; color: #7c93ab; }
.filter-status { color: #cfe0ef; }
.filter-status.active { color: #ffd98a; }
.unit-hint { color: #6f8aa6; }
.table-scroll { flex: 1; min-height: 0; overflow: auto; border: 1px solid #1e3149; }
.hole-table, .seg-table { width: 100%; border-collapse: collapse; font-size: 10px; }
.hole-table th { position: sticky; top: 0; z-index: 1; background: #0a111d; text-align: left; padding: 6px 8px; color: #6f8aa6; font-weight: 500; border-bottom: 1px solid #1e3149; white-space: nowrap; }
.hole-table td { padding: 5px 8px; color: #a9bed4; border-bottom: 1px solid #16263a; font-family: Consolas, monospace; white-space: nowrap; }
.hole-row { cursor: pointer; }
.empty-row td { padding: 18px 10px; text-align: center; color: #7c93ab; font-family: 'Noto Sans SC', sans-serif; }
.hole-row:hover td { background: #111d2e; }
.hole-row.selected td { background: rgba(87, 222, 244, .1); color: #e8f0fa; box-shadow: inset 2px 0 #57def4; }
.hole-row.incomplete td { color: #f4c46b; }
.expand-btn { width: 20px; height: 20px; border: 1px solid #304760; background: transparent; color: #a9bed4; cursor: pointer; font-size: 10px; line-height: 1; }
.expand-btn:hover { border-color: #57def4; color: #fff; }
.code { color: #57def4; font-weight: 500; }
.incomplete-tag { margin-left: 4px; color: #f4c46b; font-size: 8px; font-family: 'Noto Sans SC', sans-serif; }
.segments-row > td { padding: 8px 10px 10px 30px; background: #0a111d; }
.seg-table th { text-align: left; padding: 4px 7px; color: #6f8aa6; font-weight: 500; border-bottom: 1px solid #1e3149; }
.seg-table td { padding: 4px 7px; color: #a9bed4; border-bottom: 1px dashed #16263a; font-family: Consolas, monospace; }
.seg-table tr.negative td { color: #ff8d8d; background: rgba(255, 100, 100, .06); }
.seg-table tr.zero td { color: #f4c46b; }
.seg-empty { color: #f4c46b; font-size: 10px; padding: 4px; }
.bad { color: #ff8d8d; }
@media (max-width: 1500px) {
    .kpi-row { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .chart-grid { min-height: 200px; }
}
@media (max-width: 1180px) {
    .chart-grid { grid-template-columns: 1fr; }
}
</style>
