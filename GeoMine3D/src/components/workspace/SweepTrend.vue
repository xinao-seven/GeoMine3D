<template>
    <div class="sweep-trend"
        :data-point-count="trend.pointCount" :data-metric="series.metric"
        :data-layer="series.layerCode ?? ''" :data-series-key="series.seriesKey"
        :data-applied-d="appliedDText" :data-target-d="targetDText"
        :data-points="pointsSignature">
        <div class="st-head">
            <div class="st-title">
                <span class="st-kicker">SWEEP TREND</span>
                <b>扫掠 d–{{ series.label }}</b>
            </div>
            <el-select :model-value="store.trendMetric" size="small" class="st-metric"
                data-testid="trend-metric-select" @change="onMetric">
                <el-option label="选层净面积 m²" value="layer" />
                <el-option label="全剖面净面积 m²" value="full" />
                <el-option label="走廊孔数 孔" value="holes" />
            </el-select>
        </div>
        <div class="st-body">
            <div ref="chartRef" class="sweep-trend-chart" data-testid="sweep-trend-chart"></div>
            <div v-if="!series.pointCount" class="st-empty">
                <b>d = {{ targetDText }} m</b>
                <p>拖动整线或播放扫掠累积趋势；当前仅显示目标位置。</p>
            </div>
            <div v-else-if="!series.valid.length" class="st-empty subtle">
                <b>当前量纲在已算点上缺数</b>
                <p>缺层/跳步保留缺口，切回其它图层或量纲查看。</p>
            </div>
        </div>
        <div class="st-foot">
            <span>点 {{ series.pointCount }} · 有效 {{ series.valid.length }}</span>
            <span v-if="series.first && series.latest" class="st-range">
                {{ series.first.d.toFixed(0) }} → {{ series.latest.d.toFixed(0) }} m
            </span>
            <span>目标 {{ targetDText }} · 已算 {{ appliedDText }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 扫掠趋势图（P6d）：横轴为有符号偏移 d（m），纵轴一次只用一种量纲
 * （选层净面积 m² / 全剖面净面积 m² / 走廊孔数 孔）。
 *
 * - 只累计真实响应：环与走廊各自写点，缺层/跳步/失败处为 null 断线；
 * - 换层、换量纲直接读每点摘要，不重发剖面请求；
 * - 点击实点暂停播放并回到该平面；目标位置用虚线、已算点用实心点区分；
 * - 游标/目标变化只局部更新 markLine，不重建整条 series。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useAnalysisLinkStore, type TrendMetric } from '@/stores/analysisLinkStore'

const store = useAnalysisLinkStore()
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null
let cursorFrame = 0
let attachEpoch = 0

const series = computed(() => store.trendSeries)
const trend = computed(() => store.trendSummary)
const appliedD = computed(() => store.appliedRing?.d ?? store.appliedCorridor?.d ?? null)
const targetD = computed(() => store.target.position)
const appliedDText = computed(() => (appliedD.value == null ? '—' : formatD(appliedD.value)))
const targetDText = computed(() => formatD(targetD.value))
const pointsSignature = computed(() => series.value.entries
    .filter(entry => entry.value != null)
    .map(entry => `${entry.d.toFixed(2)}:${Number(entry.value).toFixed(3)}`)
    .join('|'))

function formatD(value: number) {
    if (!Number.isFinite(value)) return '—'
    const sign = value > 1e-9 ? '+' : ''
    return `${sign}${Number(value.toFixed(2))}`
}

function formatValue(value: number | null | undefined) {
    if (value == null || !Number.isFinite(value)) return '—'
    return series.value.metric === 'holes'
        ? `${Math.round(value)} 孔`
        : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function buildData() {
    const entries = series.value.entries
    const lineData = entries.map(entry => [entry.d, entry.value])
    const applied = appliedD.value
    const pointData = entries
        .filter(entry => typeof entry.value === 'number' && Number.isFinite(entry.value))
        .map(entry => {
            const isApplied = applied != null && Math.abs(entry.d - applied) <= 1e-3
            const broken = entry.point.ringError || entry.point.corridorError
            return {
                value: [entry.d, entry.value],
                d: entry.d,
                itemStyle: {
                    color: isApplied ? '#57def4' : (broken ? '#e07b6a' : '#a9bed4'),
                    borderColor: '#0d1726',
                    borderWidth: 1,
                },
                symbolSize: isApplied ? 10 : 7,
            }
        })
    return { lineData, pointData }
}

function markLineData() {
    const data: Record<string, unknown>[] = []
    data.push({
        xAxis: targetD.value,
        lineStyle: { color: '#f4c46b', type: 'dashed', width: 1.2 },
        label: { formatter: `目标 ${targetDText.value}`, color: '#f4c46b', fontSize: 9, position: 'insideEndTop' },
    })
    if (appliedD.value != null) {
        data.push({
            xAxis: appliedD.value,
            lineStyle: { color: '#57def4', type: 'solid', width: 1 },
            label: { formatter: `● 已算 ${appliedDText.value}`, color: '#57def4', fontSize: 9, position: 'insideEndBottom' },
        })
    }
    return data
}

function buildOption(): echarts.EChartsOption {
    const { lineData, pointData } = buildData()
    const textColor = '#a9bed4'
    const gridColor = '#16263a'
    const lineColor = '#304760'
    const unit = series.value.metric === 'holes' ? '孔' : 'm²'
    return {
        animation: false,
        backgroundColor: 'transparent',
        tooltip: {
            trigger: 'item',
            appendToBody: true,
            confine: false,
            backgroundColor: '#0d1726',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 10 },
            formatter: (params: any) => {
                const value = Array.isArray(params.value) ? params.value : []
                const d = Number(params.data?.d ?? value[0])
                const y = Number(value[1])
                if (!Number.isFinite(d) || !Number.isFinite(y)) return ''
                const layerName = series.value.layerName
                const lines = [
                    `<b>d = ${formatD(d)} m</b>`,
                    `${series.value.label}${layerName ? ` · ${layerName}` : ''}：${formatValue(y)} ${unit}`,
                ]
                return lines.join('<br/>')
            },
        },
        grid: { left: 58, right: 20, top: 26, bottom: 30 },
        xAxis: {
            type: 'value',
            name: 'd / m',
            nameGap: 18,
            nameTextStyle: { color: textColor, fontSize: 10 },
            axisLabel: { color: textColor, fontSize: 9, formatter: (v: number) => formatD(v) },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: unit,
            nameTextStyle: { color: textColor, fontSize: 10 },
            scale: true,
            axisLabel: { color: textColor, fontSize: 9 },
            axisLine: { show: true, lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series: [
            {
                id: '__trend_line__',
                name: series.value.label,
                type: 'line',
                data: lineData,
                connectNulls: false,
                showSymbol: false,
                lineStyle: { color: '#57def4', width: 1.6 },
                itemStyle: { color: '#57def4' },
                clip: true,
                markLine: {
                    silent: true,
                    symbol: ['none', 'none'],
                    animation: false,
                    data: markLineData() as any,
                },
            },
            {
                id: '__trend_points__',
                name: '已算点',
                type: 'scatter',
                data: pointData as any,
                z: 5,
                emphasis: { scale: 1.4 },
            },
        ],
    }
}

function renderChart() {
    if (!chart) return
    chart.setOption(buildOption(), true)
    scheduleCursorUpdate()
}

function updateCursorLine() {
    if (!chart) return
    chart.setOption({
        series: [{ id: '__trend_line__', markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: markLineData() as any } }],
    })
}

function scheduleCursorUpdate() {
    if (cursorFrame) return
    cursorFrame = requestAnimationFrame(() => {
        cursorFrame = 0
        updateCursorLine()
    })
}

function dataFromClick(params: any): number | null {
    if (!params) return null
    if (params.seriesId === '__trend_points__') {
        const d = Number(params.data?.d ?? params.value?.[0])
        return Number.isFinite(d) ? d : null
    }
    if (params.seriesId === '__trend_line__') {
        const d = Number(Array.isArray(params.value) ? params.value[0] : NaN)
        return Number.isFinite(d) ? d : null
    }
    return null
}

function onMetric(value: string | number | boolean) {
    const metric = String(value) as TrendMetric
    store.setMetric(metric, 'ui')
}

watch(
    () => [series.value.seriesKey, series.value.metric, series.value.layerCode, pointsSignature.value] as const,
    () => { renderChart() },
)

watch(
    () => [targetD.value, appliedD.value, series.value.metric] as const,
    () => { scheduleCursorUpdate() },
)

watch(() => store.sessionEpoch, () => {
    // 代次切换（基准线/关工具/切版本）：取消待执行游标更新，隐藏旧提示
    if (cursorFrame) { cancelAnimationFrame(cursorFrame); cursorFrame = 0 }
    chart?.dispatchAction({ type: 'hideTip' })
})

onMounted(() => {
    if (!chartRef.value) return
    chart = echarts.init(chartRef.value)
    attachEpoch = store.sessionEpoch
    chart.on('click', (params: any) => {
        if (store.sessionEpoch !== attachEpoch) return
        const d = dataFromClick(params)
        if (d != null) store.selectTrendPoint(d, 'trend')
    })
    resizeObserver = new ResizeObserver(() => {
        chart?.resize()
        scheduleCursorUpdate()
    })
    resizeObserver.observe(chartRef.value)
    renderChart()
})

onUnmounted(() => {
    if (cursorFrame) cancelAnimationFrame(cursorFrame)
    resizeObserver?.disconnect()
    chart?.dispose()
    chart = null
})
</script>

<style scoped>
.sweep-trend {
    height: 100%; min-width: 0; min-height: 0;
    display: flex; flex-direction: column; gap: 4px;
    padding: 5px 6px; box-sizing: border-box;
    background: #0b1420; border: 1px solid #1e3149;
}
.st-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.st-title { display: flex; flex-direction: column; min-width: 0; }
.st-kicker { font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.st-title b { font-size: 10.5px; color: #cfe0ef; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-metric { width: 132px; flex: none; }
.st-metric :deep(.el-select__wrapper) { min-height: 22px; padding: 0 6px; background: #111d2e; box-shadow: 0 0 0 1px #304760 inset; }
.st-metric :deep(.el-select__selected-item) { font-size: 10px; color: #cfe0ef; }
.st-body { position: relative; flex: 1; min-height: 0; min-width: 0; }
.sweep-trend-chart { width: 100%; height: 100%; min-height: 0; }
.st-empty {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 4px; text-align: center; background: rgba(11, 20, 32, .72); color: #7c93ab; font-size: 10px; padding: 8px;
    pointer-events: none;
}
.st-empty b { color: #f4c46b; font: 11px Consolas, monospace; }
.st-empty p { margin: 0; line-height: 1.5; max-width: 240px; font-size: 9px; }
.st-empty.subtle b { color: #a9bed4; }
.st-foot {
    flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px;
    color: #7c93ab; font: 9px Consolas, monospace; white-space: nowrap; overflow: hidden;
}
.st-foot span { overflow: hidden; text-overflow: ellipsis; }
.st-range { color: #6f8aa6; }
@media (max-width: 1499px) {
    .sweep-trend { padding: 4px 3px; }
    .st-foot { font-size: 8px; gap: 4px; }
    .st-metric { width: 106px; }
}
</style>
