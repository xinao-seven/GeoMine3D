<template>
    <section class="stat-view mine-view" data-testid="stat-view-mine" data-view="mine">
        <div class="view-grid">
            <!-- 矿区与版本 -->
            <article class="sv-card version-card" data-testid="mine-version-card">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">MINE / VERSION</span>
                        <h3>矿区与版本</h3>
                    </div>
                    <span class="sv-tag" data-testid="mine-ready-tag">{{ version?.state || '—' }}</span>
                </header>
                <div v-if="store.metaLoading && !project" class="sv-placeholder">正在读取项目与版本元数据…</div>
                <template v-else>
                    <div class="sv-hero">
                        <strong data-testid="mine-project-name">{{ project?.name || '—' }}</strong>
                        <span>{{ project?.crsKey || version?.crsKey || '—' }} · 竖向 {{ zScaleText }}×</span>
                    </div>
                    <dl class="sv-kv">
                        <div><dt>项目 ID</dt><dd data-testid="mine-project-id">{{ project?.id || '—' }}</dd></div>
                        <div><dt>版本 ID</dt><dd data-testid="mine-version-id">{{ version?.id || '—' }}</dd></div>
                        <div><dt>版本号</dt><dd data-testid="mine-version-no">{{ version?.versionNo ?? '—' }}</dd></div>
                        <div><dt>状态</dt><dd>{{ version?.state || '—' }}</dd></div>
                        <div class="wide"><dt>工程原点 / m</dt>
                            <dd data-testid="mine-origin">
                                <template v-if="origin">
                                    X {{ fmt3(origin.x) }} · Y {{ fmt3(origin.y) }} · Z {{ fmt3(origin.z) }}
                                </template>
                                <template v-else>坐标缺失</template>
                            </dd>
                        </div>
                        <div><dt>显示倍率</dt><dd data-testid="mine-zscale">{{ zScaleText }}×</dd></div>
                        <div><dt>目录哈希</dt><dd class="mono" :title="version?.catalogSha256 || ''">{{ short(version?.catalogSha256) }}</dd></div>
                        <div><dt>孔快照哈希</dt><dd class="mono" :title="version?.boreholeSnapshotSha256 || ''">{{ short(version?.boreholeSnapshotSha256) }}</dd></div>
                    </dl>
                    <p class="sv-note" data-testid="mine-source-version">
                        当前模型 {{ version?.id || '—' }} · {{ store.sourceLabel }}来自版本 {{ store.sourceVersion || '—' }}
                    </p>
                </template>
            </article>

            <!-- 资源总数 -->
            <article class="sv-card resource-card" data-testid="mine-resource-card">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">RESOURCE TOTALS</span>
                        <h3>资源总数</h3>
                    </div>
                    <span class="sv-tag">{{ store.sourceLabel }}</span>
                </header>
                <div class="resource-grid">
                    <button type="button" class="resource-item" data-target="strata" data-testid="mine-count-strata"
                        @click="go('strata')">
                        <span>地层对象</span>
                        <b>{{ display(kpis.strataObjects, store.assetsLoading) }}<small>个</small></b>
                        <em>/assets · 过滤辅助资产</em>
                    </button>
                    <button type="button" class="resource-item" data-target="strata" data-testid="mine-count-layers"
                        @click="go('strata')">
                        <span>层位去重</span>
                        <b>{{ display(kpis.strataLayers, store.assetsLoading) }}<small>层</small></b>
                        <em>/assets · 正式编码优先</em>
                    </button>
                    <button type="button" class="resource-item" data-target="holes" data-testid="mine-count-boreholes"
                        @click="go('holes')">
                        <span>钻孔</span>
                        <b>{{ display(kpis.boreholes, store.boreholesLoading) }}<small>孔</small></b>
                        <em>/boreholes · {{ store.source }}</em>
                    </button>
                    <button type="button" class="resource-item" data-target="holes" data-testid="mine-count-segments"
                        @click="go('holes')">
                        <span>层段</span>
                        <b>{{ display(kpis.segments, store.boreholesLoading) }}<small>段</small></b>
                        <em>/boreholes · {{ store.source }}</em>
                    </button>
                    <button type="button" class="resource-item" data-target="engineering" data-testid="mine-count-roadways"
                        @click="go('engineering')">
                        <span>巷道资产</span>
                        <b>{{ display(kpis.roadways, store.auxiliaryLoading) }}<small>份</small></b>
                        <em>/auxiliary-models · roadway</em>
                    </button>
                    <button type="button" class="resource-item" data-target="engineering" data-testid="mine-count-workingfaces"
                        @click="go('engineering')">
                        <span>工作面资产</span>
                        <b>{{ display(kpis.workingFaces, store.auxiliaryLoading) }}<small>份</small></b>
                        <em>/auxiliary-models · workingFace</em>
                    </button>
                    <button type="button" class="resource-item" data-target="engineering" data-testid="mine-count-settlement"
                        @click="go('engineering')">
                        <span>沉陷场</span>
                        <b>{{ display(kpis.settlementFields, store.settlementLoading) }}<small>场</small></b>
                        <em>/settlement-fields · 模拟</em>
                    </button>
                </div>
                <p v-if="store.assetsError || store.boreholesError || store.auxiliaryError || store.settlementError"
                    class="sv-inline-error">部分资源读取失败，对应项目显示缺失；“重试”只重取失败端点。</p>
            </article>

            <!-- 孔位分布 -->
            <article class="sv-card scatter-card" data-testid="mine-scatter-card">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">COLLAR POSITIONS · IE</span>
                        <h3>孔位分布</h3>
                    </div>
                    <div class="sv-meta-inline">
                        <span data-testid="mine-xy-valid">有效 {{ holes.xy.validCount }} / 缺坐标 {{ holes.xy.missingCount }}</span>
                        <span>{{ store.sourceLabel }}</span>
                    </div>
                </header>
                <div v-if="store.boreholesLoading && !store.boreholes" class="sv-placeholder">正在读取孔位…</div>
                <div v-else-if="store.boreholesError" class="sv-placeholder error">孔位读取失败：{{ store.boreholesError }}</div>
                <template v-else>
                    <div class="scatter-range" data-testid="mine-xy-range">
                        <span>X {{ rangeText(holes.xy.xMin, holes.xy.xMax) }} m</span>
                        <span>Y {{ rangeText(holes.xy.yMin, holes.xy.yMax) }} m</span>
                        <span class="note">孔位范围不代表井田边界</span>
                    </div>
                    <div v-show="holes.xy.validCount > 0" ref="chartRef" class="scatter-chart"
                        data-testid="mine-scatter-chart"></div>
                    <div v-if="!holes.xy.validCount" class="sv-empty" data-testid="mine-scatter-empty">
                        当前来源没有有效孔位坐标（缺坐标 {{ holes.xy.missingCount }} 孔），无法绘制散点。
                    </div>
                    <p class="sv-note">点击散点转到「钻孔与层段」并定位同一来源的孔；坐标单位 m。</p>
                </template>
            </article>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计视图 1/4 · 矿区概况（方案 §2 mine 卡片）。
 * 只读 statisticsStore 聚合结果；孔位散点点击后转到 holes 并选中同源孔。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useStatisticsStore, type StatisticsViewId } from '@/stores/statisticsStore'

const store = useStatisticsStore()
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

const project = computed(() => store.project)
const version = computed(() => store.version)
const kpis = computed(() => store.kpis)
const holes = computed(() => store.holes)
const origin = computed(() => version.value?.originM ?? null)
const zScaleText = computed(() => {
    const value = Number(version.value?.displayZScale)
    return Number.isFinite(value) ? String(value) : '—'
})

function display(value: number | null, loading: boolean) {
    if (loading && value === null) return '…'
    return value === null ? '—' : String(value)
}
function fmt3(value: number) {
    return Number.isFinite(value) ? value.toFixed(3) : '—'
}
function short(hash?: string | null) {
    return hash ? `${hash.slice(0, 12)}…` : '—'
}
function rangeText(min: number | null, max: number | null) {
    if (min === null || max === null) return '—'
    return `${min.toFixed(2)}–${max.toFixed(2)}`
}
function go(view: StatisticsViewId) {
    store.setActiveView(view)
}

function equalAspectGrid(el: HTMLDivElement, xMin: number, xMax: number, yMin: number, yMax: number) {
    const width = Math.max(el.clientWidth || 0, 320)
    const height = Math.max(el.clientHeight || 0, 220)
    const pad = { left: 64, right: 22, top: 18, bottom: 42 }
    const availW = Math.max(80, width - pad.left - pad.right)
    const availH = Math.max(80, height - pad.top - pad.bottom)
    const xSpan = Math.max(xMax - xMin, 1e-6)
    const ySpan = Math.max(yMax - yMin, 1e-6)
    const dataAspect = xSpan / ySpan
    let plotW = availW
    let plotH = availH
    if (availW / availH > dataAspect) plotW = availH * dataAspect
    else plotH = availW / dataAspect
    return {
        left: Math.round(pad.left + (availW - plotW) / 2),
        top: Math.round(pad.top + (availH - plotH) / 2),
        width: Math.max(60, Math.round(plotW)),
        height: Math.max(60, Math.round(plotH)),
    }
}

function bindResize(el: HTMLDivElement) {
    if (typeof ResizeObserver === 'undefined') return
    if (!resizeObserver) {
        resizeObserver = new ResizeObserver(() => { renderChart() })
    }
    resizeObserver.disconnect()
    resizeObserver.observe(el)
}

function renderChart() {
    const el = chartRef.value
    if (!el) return
    const points = holes.value.xy.points
    if (!points.length) {
        chart?.clear()
        return
    }
    if (!chart) {
        chart = echarts.init(el)
        chart.on('click', (params: any) => {
            const item = Array.isArray(params?.value) ? params.value : null
            const code = item?.[2] ? String(item[2]) : String(params?.data?.code ?? '')
            if (!code) return
            // 点孔转 holes 定位同一来源的孔：先清选箱，避免目标孔被旧筛选隐藏。
            store.clearBinFilter()
            store.selectHole(code)
            store.setActiveView('holes')
        })
    }
    bindResize(el)
    const xValues = points.map(point => point.xM)
    const yValues = points.map(point => point.yM)
    const rawXMin = Math.min(...xValues)
    const rawXMax = Math.max(...xValues)
    const rawYMin = Math.min(...yValues)
    const rawYMax = Math.max(...yValues)
    const xPad = rawXMax - rawXMin > 1e-9 ? (rawXMax - rawXMin) * 0.03 : 1
    const yPad = rawYMax - rawYMin > 1e-9 ? (rawYMax - rawYMin) * 0.03 : 1
    const xMin = rawXMin - xPad
    const xMax = rawXMax + xPad
    const yMin = rawYMin - yPad
    const yMax = rawYMax + yPad
    chart.setOption({
        animation: false,
        backgroundColor: 'transparent',
        grid: equalAspectGrid(el, xMin, xMax, yMin, yMax),
        tooltip: {
            trigger: 'item',
            backgroundColor: '#0e1a29',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 11 },
            formatter: (params: any) => {
                const value = params?.value ?? []
                return `${value[2] || ''}<br/>X ${Number(value[0]).toFixed(2)} m<br/>Y ${Number(value[1]).toFixed(2)} m`
            },
        },
        xAxis: {
            type: 'value',
            min: xMin,
            max: xMax,
            name: 'X / m',
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            axisLabel: { color: '#7c93ab', fontSize: 9, formatter: (v: number) => v.toFixed(0) },
            splitLine: { lineStyle: { color: 'rgba(48,71,96,.4)' } },
            axisLine: { lineStyle: { color: '#304760' } },
        },
        yAxis: {
            type: 'value',
            min: yMin,
            max: yMax,
            name: 'Y / m',
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            axisLabel: { color: '#7c93ab', fontSize: 9, formatter: (v: number) => v.toFixed(0) },
            splitLine: { lineStyle: { color: 'rgba(48,71,96,.4)' } },
            axisLine: { lineStyle: { color: '#304760' } },
        },
        series: [{
            name: '钻孔',
            type: 'scatter',
            symbolSize: 6,
            itemStyle: { color: '#57def4', opacity: 0.82 },
            emphasis: { scale: 1.8, itemStyle: { color: '#ffd36b' } },
            data: points.map(point => [point.xM, point.yM, point.code]),
        }],
    }, true)
}

const signature = computed(() => JSON.stringify({
    source: store.source,
    points: holes.value.xy.points.map(point => [point.code, point.xM, point.yM]),
    loading: store.boreholesLoading,
    error: store.boreholesError,
}))

watch(signature, async () => {
    await nextTick()
    renderChart()
})

onMounted(() => {
    void nextTick(() => renderChart())
})

onUnmounted(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
    chart?.dispose()
    chart = null
})
</script>

<style scoped>
.stat-view { height: 100%; min-height: 0; overflow: auto; padding: 12px; }
.view-grid { display: grid; grid-template-columns: minmax(280px, 1.05fr) minmax(320px, 1.25fr); gap: 12px; align-content: start; }
.sv-card { border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.scatter-card { grid-column: 1 / -1; min-height: 360px; }
.sv-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sv-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.sv-card-head h3 { margin-top: 3px; font-size: 14px; font-weight: 600; color: #e8f0fa; }
.sv-tag { color: #57def4; border: 1px solid rgba(87, 222, 244, .32); background: rgba(87, 222, 244, .08); padding: 2px 7px; border-radius: 2px; font: 9px Bahnschrift, sans-serif; }
.sv-hero { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-left: 2px solid #57def4; background: #111d2e; }
.sv-hero strong { color: #e8f0fa; font-size: 16px; font-weight: 600; }
.sv-hero span { color: #8fa6bd; font-size: 10px; }
.sv-kv { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; border: 1px solid #1e3149; background: #1e3149; }
.sv-kv > div { display: flex; flex-direction: column; gap: 3px; padding: 7px 9px; background: #0a111d; min-width: 0; }
.sv-kv > div.wide { grid-column: 1 / -1; }
.sv-kv dt { color: #6f8aa6; font-size: 9px; }
.sv-kv dd { margin: 0; color: #cfe0ef; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-kv dd.mono { font-family: Consolas, monospace; font-size: 10px; }
.sv-note { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.55; }
.sv-note.error { color: #f4c46b; }
.sv-placeholder { display: grid; place-items: center; min-height: 120px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; }
.sv-placeholder.error { color: #f4c46b; }
.sv-empty { display: grid; place-items: center; min-height: 160px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; padding: 16px; text-align: center; }
.resource-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.resource-item { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; padding: 9px 10px; border: 1px solid #1e3149; border-left: 2px solid #57def4; background: #111d2e; color: #a9bed4; text-align: left; cursor: pointer; min-width: 0; }
.resource-item:hover { border-color: #57def4; background: #16263a; }
.resource-item span { color: #7c93ab; font-size: 9.5px; }
.resource-item b { color: #e8f0fa; font: 600 19px/1.1 Bahnschrift, 'Noto Sans SC', sans-serif; }
.resource-item b small { margin-left: 3px; font-size: 9px; font-weight: 400; color: #7c93ab; }
.resource-item em { font-style: normal; color: #6f8aa6; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.sv-inline-error { margin: 0; color: #f4c46b; font-size: 9px; line-height: 1.5; }
.scatter-range { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; color: #a9bed4; font: 10px Consolas, monospace; }
.scatter-range .note { color: #6f8aa6; font: 9px 'Noto Sans SC', sans-serif; }
.scatter-chart { flex: 1; min-height: 250px; width: 100%; }
.sv-meta-inline { display: flex; gap: 10px; color: #7c93ab; font-size: 9px; white-space: nowrap; }
@media (max-width: 1440px) {
    .view-grid { grid-template-columns: 1fr; }
    .scatter-card { grid-column: auto; min-height: 300px; }
}
</style>
