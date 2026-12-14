<template>
    <section ref="rootRef" class="stat-panel" data-testid="statistics-panel"
        :data-source="store.source" :data-unit="store.unit" :data-bin-count="store.binCount"
        :data-loading="store.loading ? '1' : '0'"
        :data-assets-count="valueAttr(kpis.strataObjects)"
        :data-layers-count="valueAttr(kpis.strataLayers)"
        :data-boreholes-count="valueAttr(kpis.boreholes)"
        :data-segments-count="valueAttr(kpis.segments)"
        :data-thickness-valid="store.thickness.validCount"
        :data-thickness-missing="store.thickness.missingCount"
        :data-thickness-bin-total="store.thickness.binTotal"
        :data-thickness-min="valueAttr(store.thickness.min)"
        :data-thickness-max="valueAttr(store.thickness.max)"
        :data-thickness-bins="JSON.stringify(store.thickness.bins)"
        :data-elevation-valid="store.elevation.validCount"
        :data-elevation-missing="store.elevation.missingCount"
        :data-elevation-bin-total="store.elevation.binTotal"
        :data-elevation-min="valueAttr(store.elevation.min)"
        :data-elevation-max="valueAttr(store.elevation.max)"
        :data-elevation-bins="JSON.stringify(store.elevation.bins)"
        :data-context-key="store.version?.id || ''">
        <div class="sp-scroll">
            <div v-if="store.loading" class="sp-loading" data-testid="stat-loading">
                <span class="spinner"></span>
                <span>正在读取当前版本资产与钻孔快照…</span>
            </div>

            <div v-if="store.error" class="sp-alerts">
                <div v-if="store.assetsError" class="sp-alert" data-testid="stat-assets-error">
                    <b>地层资产读取失败</b><span>{{ store.assetsError }}</span>
                </div>
                <div v-if="store.boreholesError" class="sp-alert" data-testid="stat-boreholes-error">
                    <b>钻孔快照读取失败</b><span>{{ store.boreholesError }}</span>
                </div>
                <button type="button" class="sp-retry" data-testid="stat-retry" @click="store.load()">同源重试</button>
            </div>

            <!-- 4 KPI -->
            <div id="stat-section-kpi" class="sp-kpi-grid"
                :class="{ focus: store.activeNav === 'kpi' || store.activeNav === 'overview' }">
                <article class="sp-kpi" data-testid="stat-kpi-strata" data-kpi="strataObjects"
                    :data-value="valueAttr(kpis.strataObjects)">
                    <span>地层对象</span>
                    <b>{{ display(kpis.strataObjects) }}<small v-if="kpis.strataObjects !== null">个</small></b>
                    <small>当前版本地层类资产；辅助资产不计入</small>
                </article>
                <article class="sp-kpi" data-testid="stat-kpi-layers" data-kpi="strataLayers"
                    :data-value="valueAttr(kpis.strataLayers)">
                    <span>地层数</span>
                    <b>{{ display(kpis.strataLayers) }}<small v-if="kpis.strataLayers !== null">层</small></b>
                    <small>按目录地层名称去重（有正式层位编码用编码）</small>
                </article>
                <article class="sp-kpi" data-testid="stat-kpi-boreholes" data-kpi="boreholes"
                    :data-value="valueAttr(kpis.boreholes)" :data-source="store.source">
                    <span>钻孔</span>
                    <b>{{ display(kpis.boreholes) }}<small v-if="kpis.boreholes !== null">孔</small></b>
                    <small>{{ store.sourceLabel }} · {{ store.source === 'SNAPSHOT' ? '冻结接口默认 12/268' : '工作台全量 182/3268' }}</small>
                </article>
                <article class="sp-kpi" data-testid="stat-kpi-segments" data-kpi="segments"
                    :data-value="valueAttr(kpis.segments)" :data-source="store.source">
                    <span>层段</span>
                    <b>{{ display(kpis.segments) }}<small v-if="kpis.segments !== null">段</small></b>
                    <small>{{ store.sourceLabel }}；与钻孔 KPI 同一快照，不混用</small>
                </article>
            </div>

            <!-- 两张直方图 -->
            <div class="sp-chart-grid">
                <article id="stat-section-thickness" class="sp-chart-card"
                    :class="{ focus: store.activeNav === 'thickness' }" data-testid="stat-thickness-card">
                    <header class="sp-chart-head">
                        <div>
                            <span>THICKNESS · 层厚</span>
                            <b>bottomDepthM − topDepthM</b>
                        </div>
                        <div class="sp-chart-meta">
                            <span data-testid="stat-thickness-valid">有效 {{ store.thickness.validCount }}</span>
                            <span data-testid="stat-thickness-missing" class="missing">缺失 {{ store.thickness.missingCount }}</span>
                            <span>分箱合计 {{ store.thickness.binTotal }}</span>
                        </div>
                    </header>
                    <div ref="thicknessRef" class="sp-chart" data-testid="stat-thickness-chart"></div>
                    <div v-if="!store.thickness.validCount && !store.boreholesLoading && !store.boreholesError"
                        class="sp-empty" data-testid="stat-thickness-empty">当前快照没有有效层厚样本</div>
                </article>

                <article id="stat-section-elevation" class="sp-chart-card"
                    :class="{ focus: store.activeNav === 'elevation' }" data-testid="stat-elevation-card">
                    <header class="sp-chart-head">
                        <div>
                            <span>COLLAR ELEVATION · 孔口高程</span>
                            <b>collarZM（真实标高）</b>
                        </div>
                        <div class="sp-chart-meta">
                            <span data-testid="stat-elevation-valid">有效 {{ store.elevation.validCount }}</span>
                            <span data-testid="stat-elevation-missing" class="missing">缺失 {{ store.elevation.missingCount }}</span>
                            <span>分箱合计 {{ store.elevation.binTotal }}</span>
                        </div>
                    </header>
                    <div ref="elevationRef" class="sp-chart" data-testid="stat-elevation-chart"></div>
                    <div v-if="!store.elevation.validCount && !store.boreholesLoading && !store.boreholesError"
                        class="sp-empty" data-testid="stat-elevation-empty">当前快照没有有效孔口高程样本</div>
                </article>
            </div>

            <!-- 数据口径 -->
            <div id="stat-section-source" class="sp-source-card"
                :class="{ focus: store.activeNav === 'source' }" data-testid="stat-source-card">
                <div>
                    <span class="sp-source-kicker">SOURCE / 数据来源</span>
                    <b>{{ store.sourceLabel }} · {{ store.unit === 'cm' ? '厘米' : '米' }} · {{ store.binCount }} 箱</b>
                </div>
                <p>
                    {{ store.sourceHint }}。项目 {{ contextProject }} · 版本 {{ store.version?.id || '—' }}；
                    包清单 {{ short(store.version?.packageManifestSha256) }}；孔快照 {{ short(store.version?.boreholeSnapshotSha256) }}。
                    全部指标由前端基于 Java 同版本响应聚合，不调用 Python 业务接口。
                </p>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 工作台统计面板（P6，底部结果区）。
 *
 * 4 个 KPI + 层厚/孔口高程两张 ECharts 直方图；数据/分箱/单位由 statisticsStore
 * 提供，右列 StatisticsControls 控制。根节点带 data-* 口径，便于与 Java 同版 API
 * 独立复算核对（分箱合计必须等于有效样本数）。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useStatisticsStore } from '@/stores/statisticsStore'
import { getWorkContext } from '@/api/workContext'

const store = useStatisticsStore()
const rootRef = ref<HTMLElement>()
const thicknessRef = ref<HTMLDivElement>()
const elevationRef = ref<HTMLDivElement>()
let thicknessChart: echarts.ECharts | null = null
let elevationChart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

const kpis = computed(() => store.kpis)
const contextProject = computed(() => {
    void store.contextKey
    return getWorkContext().projectId || '—'
})

function display(value: number | null) {
    return value === null ? '—' : String(value)
}
function valueAttr(value: number | null) {
    return value === null ? '' : String(value)
}
function short(hash?: string | null) {
    return hash ? `${hash.slice(0, 12)}…` : '—'
}

function chartOption(hist: typeof store.thickness, title: string, color: string): echarts.EChartsOption {
    const unitLabel = hist.unit === 'cm' ? 'cm' : 'm'
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 46, right: 16, top: 24, bottom: 34 },
        tooltip: {
            trigger: 'axis',
            backgroundColor: '#0e1a29',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 11 },
            formatter: (params: any) => {
                const item = Array.isArray(params) ? params[0] : params
                const bin = hist.bins[item?.dataIndex ?? -1]
                return bin ? `${title}<br/>${bin.label} ${unitLabel}<br/>样本 ${bin.count}` : title
            },
        },
        xAxis: {
            type: 'category',
            data: hist.bins.map(bin => bin.label),
            axisLabel: { color: '#7c93ab', fontSize: 9, interval: 0, rotate: hist.bins.length > 6 ? 24 : 0 },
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
            data: hist.counts,
            itemStyle: { color, opacity: 0.86, borderRadius: [1, 1, 0, 0] },
        }],
    }
}

function renderCharts() {
    if (thicknessRef.value) {
        if (!thicknessChart) thicknessChart = echarts.init(thicknessRef.value)
        thicknessChart.setOption(chartOption(store.thickness, '层段数', '#57def4'), true)
    }
    if (elevationRef.value) {
        if (!elevationChart) elevationChart = echarts.init(elevationRef.value)
        elevationChart.setOption(chartOption(store.elevation, '孔数', '#9b8cff'), true)
    }
}

const renderSignature = computed(() => JSON.stringify({
    t: [store.thickness.validCount, store.thickness.binTotal, store.thickness.unit, store.thickness.bins.map(b => [b.label, b.count])],
    e: [store.elevation.validCount, store.elevation.binTotal, store.elevation.unit, store.elevation.bins.map(b => [b.label, b.count])],
}))
watch(renderSignature, async () => { await nextTick(); renderCharts() })

onMounted(() => {
    renderCharts()
    if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
        resizeObserver = new ResizeObserver(() => {
            thicknessChart?.resize()
            elevationChart?.resize()
        })
        resizeObserver.observe(rootRef.value)
    }
    const target = store.activeNav === 'overview' ? 'stat-section-kpi' : `stat-section-${store.activeNav}`
    document.getElementById(target)?.scrollIntoView({ block: 'nearest' })
})

onUnmounted(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
    thicknessChart?.dispose()
    elevationChart?.dispose()
    thicknessChart = null
    elevationChart = null
})
</script>

<style scoped>
.stat-panel { height: 100%; min-height: 0; display: flex; flex-direction: column; background: #0d1726; }
.sp-scroll { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 9px; }
.sp-loading { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border: 1px solid #1e3149; background: rgba(87, 222, 244, .06); color: #57def4; font-size: 10px; }
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(87, 222, 244, .25); border-top-color: #57def4; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.sp-alerts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.sp-alert { display: flex; flex-direction: column; gap: 2px; padding: 6px 9px; border: 1px solid #6b5a38; background: rgba(244, 196, 107, .08); color: #f4c46b; font-size: 9.5px; }
.sp-alert b { color: #ffd98a; font-size: 10.5px; font-weight: 500; }
.sp-alert span { color: #c9ab6e; }
.sp-retry { height: 26px; padding: 0 10px; border: 1px solid #304760; background: transparent; color: #a9bed4; font-size: 10px; cursor: pointer; }
.sp-retry:hover { border-color: #57def4; color: #e8f0fa; }

.sp-kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; border-radius: 3px; }
.sp-kpi { padding: 8px 10px; border: 1px solid #1e3149; background: #111d2e; border-left: 2px solid #57def4; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.sp-kpi span { color: #7c93ab; font-size: 9.5px; }
.sp-kpi b { color: #e8f0fa; font: 600 20px/1.15 Bahnschrift, 'Noto Sans SC', sans-serif; }
.sp-kpi b small { margin-left: 2px; font-size: 10px; font-weight: 400; color: #7c93ab; }
.sp-kpi > small { color: #6f8aa6; font-size: 9px; line-height: 1.45; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-kpi-grid.focus .sp-kpi { border-color: #304760; }
.sp-kpi-grid.focus .sp-kpi:first-child { box-shadow: inset 0 -2px rgba(87, 222, 244, .25); }

.sp-chart-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; min-height: 178px; flex: 1; }
.sp-chart-card { position: relative; min-width: 0; min-height: 178px; display: flex; flex-direction: column; border: 1px solid #1e3149; border-radius: 3px; background: #0a111d; }
.sp-chart-card.focus { border-color: rgba(87, 222, 244, .5); box-shadow: 0 0 0 1px rgba(87, 222, 244, .15); }
.sp-chart-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 6px 9px 2px; }
.sp-chart-head > div:first-child { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.sp-chart-head span { color: #6f8aa6; font: 8px Bahnschrift, sans-serif; letter-spacing: .1em; }
.sp-chart-head b { color: #cfe0ef; font-size: 10px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-chart-meta { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px 8px; color: #8fa6bd; font-size: 9px; white-space: nowrap; }
.sp-chart-meta .missing { color: #f4c46b; }
.sp-chart { flex: 1; min-height: 136px; width: 100%; }
.sp-empty { position: absolute; inset: 42px 0 0; display: grid; place-items: center; color: #6f8aa6; font-size: 10px; pointer-events: none; }

.sp-source-card { display: flex; align-items: center; gap: 14px; padding: 7px 10px; border: 1px solid #1e3149; background: #111d2e; border-radius: 3px; }
.sp-source-card.focus { border-color: rgba(87, 222, 244, .5); }
.sp-source-card > div { display: flex; flex-direction: column; gap: 2px; min-width: 170px; }
.sp-source-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; }
.sp-source-card b { color: #cfe0ef; font-size: 10px; font-weight: 500; }
.sp-source-card p { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.55; }

@media (max-width: 1280px) {
    .sp-kpi b { font-size: 17px; }
    .sp-chart-grid { min-height: 160px; }
}
</style>
