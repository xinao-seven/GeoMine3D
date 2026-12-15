<template>
    <section class="settlement-profile" :data-field="store.fieldName" :data-layer="profile?.layer || store.layerCode"
        :data-stage-index="store.stageIndex" :data-stage-label="store.stageLabel"
        :data-hover-s="store.hoverS ?? ''" :data-profile-stage="profile?.stageIndex ?? ''"
        :data-profile-line="store.profileLineKey" data-testid="settlement-profile-panel">
        <header class="sp-head">
            <div class="sp-title">
                <span>SETTLEMENT PROFILE</span>
                <b>{{ profile?.fieldName || store.fieldName || '—' }} · {{ profile?.stageLabel || store.stageLabel || '—' }}</b>
            </div>
            <div class="sp-meta">
                <span data-testid="settlement-profile-layer">当前层 {{ profile?.layer || store.layerCode }}</span>
                <span>当前线 {{ lineLengthText }}</span>
                <span class="sp-sim-tag" data-testid="settlement-profile-declaration">模拟数据 · 非实测</span>
                <button v-if="profile" type="button" title="清除曲线" @click="store.clearProfile()">×</button>
            </div>
        </header>

        <div class="sp-body-grid">
            <!-- 左：当前层、当前线的 s–dz（m，向下为负） -->
            <div class="sp-left">
                <div class="sp-panel-head">
                    <span class="sp-kicker">s–dz · 当前层 / 当前线</span>
                    <b>{{ layerLabel }}</b>
                    <span class="sp-mini" data-testid="settlement-profile-min">沿线最小 dz
                        {{ profile ? formatDz(profile.minDzM) : '—' }} m</span>
                </div>
                <div class="sp-chart-wrap">
                    <div ref="chartRef" class="sp-chart" data-testid="settlement-profile-chart"></div>
                    <div v-if="showSampling" class="sp-sampling" data-testid="settlement-profile-sampling">
                        本期采样中…
                    </div>
                    <div v-else-if="store.profileError" class="sp-sampling sp-error">{{ store.profileError }}</div>
                    <div v-else-if="!profile" class="sp-sampling">
                        {{ store.enabled ? '本期采样中…' : '开启沉陷对比后自动按当前勘探线采样' }}
                    </div>
                </div>
                <div class="sp-foot-line">
                    <span>向下为负 · 沿线里程 s (m)</span>
                    <span v-if="hoverReadout" data-testid="settlement-profile-hover" class="sp-hover-readout">
                        s {{ hoverReadout.s.toFixed(1) }} m · dz {{ formatDz(hoverReadout.dz) }} m
                    </span>
                    <span v-else class="sp-hover-readout">沿线悬停与三维共用 s</span>
                </div>
            </div>

            <!-- 右：月 → 全场最大绝对下沉量（m，非负）；点月份暂停并定位 -->
            <div class="sp-right">
                <div class="sp-panel-head">
                    <span class="sp-kicker">月 → 全场最大 |dz| (m)</span>
                    <b data-testid="settlement-month-current">{{ currentStageLabel }}</b>
                </div>
                <div ref="timelineRef" class="sp-timeline-chart" data-testid="settlement-month-chart"></div>
                <div class="sp-month-row" role="group" aria-label="沉陷月份定位">
                    <button v-for="stage in stages" :key="stage.index" type="button"
                        class="sp-month-chip" :class="{ on: stage.index === store.stageIndex }"
                        :data-testid="`settlement-month-chip-${stage.index}`" :data-stage-index="stage.index"
                        :aria-pressed="stage.index === store.stageIndex"
                        :title="`${stage.months} 月 · 全场最大 |dz| ${stage.maxSubsidenceM.toFixed(3)} m`"
                        @click="selectMonth(stage.index)">
                        <span>{{ stage.months }} 月</span>
                        <b>{{ stage.maxSubsidenceM.toFixed(3) }}</b>
                    </button>
                </div>
                <div class="sp-right-foot">
                    <span>当前 {{ store.stageLabel || '—' }} · 全场最大 |dz|
                        <b data-testid="settlement-month-max">{{ store.stageMaxSubsidenceM.toFixed(3) }} m</b></span>
                    <span v-if="store.playing" class="sp-playing">播放中</span>
                </div>
            </div>
        </div>
        <footer class="sp-declare">模拟数据 · 非实测 · {{ store.declaration }} · 倍率 {{ store.exaggeration }}× / 着色
            {{ colorText }} / 基线{{ store.baselineCompare ? '开' : '关' }}仅改显示</footer>
    </section>
</template>

<script setup lang="ts">
/**
 * 沉陷剖面曲线（底部结果区，P4 + P6e）。
 *
 * 左：当前层、当前线的 s–dz（m，向下为负），按 Java `/settlement-fields/{id}/profile`
 *    （ax/ay/bx/by、stage 索引、layer、samples=201）自动取样；缓存键 = 场哈希 + 线 + 层 + 期，
 *    当前期优先、空闲预取其余三期；无匹配曲线显示「本期采样中」。
 * 右：月 → 全场最大绝对下沉量（m，非负）；阶段标记随播放/GPU 变形/右栏同步，
 *    点月份（图或下方月份）暂停并定位到该期。
 * 沿线悬停与三维共用 s（settlementStore.hoverS）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useSectionStore } from '@/stores/sectionStore'
import { useSettlementStore } from '@/stores/settlementStore'
import type { SettlementStageInfo } from '@/api/settlement'

const store = useSettlementStore()
const sectionStore = useSectionStore()
const profile = computed(() => store.profile)
const stages = computed(() => store.stages)

const chartRef = ref<HTMLDivElement | null>(null)
const timelineRef = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null
let timeline: echarts.ECharts | null = null
let observer: ResizeObserver | null = null
let timelineObserver: ResizeObserver | null = null

const lineLengthText = computed(() => {
    const line = store.lastLine ?? sectionStore.line
    const length = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y)
    return `${length.toFixed(1)} m`
})
const layerLabel = computed(() => {
    const layer = profile.value?.layer || store.layerCode
    return `${layer} · 阶段 ${profile.value?.stageLabel || store.stageLabel || '—'}`
})
const showSampling = computed(() => Boolean(store.enabled && store.profileLoading))
const currentStageLabel = computed(() => store.stageLabel || '—')
const colorText = computed(() => store.colorMode === 'dz' ? '|dz|' : store.colorMode === 'magnitude' ? '合位移' : '地层原色')
const hoverReadout = computed(() => {
    const s = store.hoverS
    const p = profile.value
    if (s == null || !p || !p.points.length) return null
    const clamped = Math.min(p.lengthM, Math.max(0, s))
    const dz = interpolateDz(p.points, clamped)
    return dz == null ? null : { s: clamped, dz }
})

function interpolateDz(points: Array<{ s: number; dz: number }>, s: number): number | null {
    if (!points.length) return null
    if (s <= points[0].s) return normalizeDz(points[0].dz)
    if (s >= points[points.length - 1].s) return normalizeDz(points[points.length - 1].dz)
    // profile 点按 s 等距/单调，二分近似线性插值
    let lo = 0
    let hi = points.length - 1
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (points[mid].s <= s) lo = mid
        else hi = mid
    }
    const a = points[lo]
    const b = points[hi]
    if (b.s === a.s) return normalizeDz(a.dz)
    const t = (s - a.s) / (b.s - a.s)
    return normalizeDz(a.dz + (b.dz - a.dz) * t)
}

/** 零期负零统一显示 0 */
function normalizeDz(value: number) {
    return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

function formatDz(value: number | null | undefined) {
    if (value == null || !Number.isFinite(value)) return '—'
    const normalized = normalizeDz(value)
    return normalized === 0 ? '0.000' : normalized.toFixed(3)
}

function selectMonth(stageIndex: number) {
    // 点月份：暂停播放并定位阶段（同步 GPU 变形与右栏数值）
    if (store.playing) store.setPlaying(false)
    store.setStage(stageIndex)
}

function buildProfileOption(): echarts.EChartsOption {
    const p = profile.value
    const textColor = '#9fb0c6'
    const gridColor = 'rgba(120,150,180,0.15)'
    const points = (p?.points ?? []).map((point: { s: number; dz: number }) => [point.s, normalizeDz(point.dz)])
    const values = points.map(point => point[1])
    const min = Math.min(0, ...values)
    const max = Math.max(0, ...values)
    const hover = store.hoverS
    const markLineData: any[] = []
    if (hover != null && p) {
        markLineData.push({
            xAxis: Math.min(p.lengthM, Math.max(0, hover)),
            lineStyle: { color: '#57def4', type: 'dashed', width: 1.1 },
            label: { formatter: `s ${hover.toFixed(1)}`, color: '#57def4', fontSize: 8, position: 'insideEndTop' },
        })
    }
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 50, right: 16, top: 16, bottom: 32 },
        tooltip: {
            trigger: 'axis',
            backgroundColor: '#0d1726',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 10 },
            valueFormatter: (value: unknown) => `${formatDz(Number(value))} m`,
        },
        xAxis: {
            type: 'value',
            name: '沿线里程 s (m) · 向左为 A → 右为 B',
            nameLocation: 'middle',
            nameGap: 22,
            nameTextStyle: { color: textColor, fontSize: 9 },
            min: 0,
            max: Math.max(p?.lengthM ?? 1, 1),
            axisLabel: { color: textColor, fontSize: 8 },
            axisLine: { lineStyle: { color: '#304760' } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: 'dz (m, 向下为负)',
            nameTextStyle: { color: textColor, fontSize: 8 },
            axisLabel: { color: textColor, fontSize: 8, formatter: (value: number) => value.toFixed(1) },
            min: Math.min(min * 1.08, -0.1),
            max: Math.max(max * 1.08, 0.1),
            axisLine: { show: true, lineStyle: { color: '#304760' } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series: [{
            id: '__settlement_profile__',
            name: `${p?.stageLabel ?? ''} · 模拟下沉`,
            type: 'line',
            showSymbol: false,
            smooth: true,
            connectNulls: false,
            lineStyle: { color: '#f2c46d', width: 2 },
            itemStyle: { color: '#f2c46d' },
            areaStyle: {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: 'rgba(242,196,109,0.05)' },
                    { offset: 1, color: 'rgba(242,196,109,0.32)' },
                ]),
            },
            data: points,
            ...(markLineData.length ? {
                markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: markLineData },
            } : {}),
        }],
    }
}

function buildTimelineOption(): echarts.EChartsOption {
    const textColor = '#9fb0c6'
    const gridColor = 'rgba(120,150,180,0.15)'
    const list = stages.value.map((stage: SettlementStageInfo) => ({
        value: [stage.months, Math.abs(stage.maxSubsidenceM)],
        stageIndex: stage.index,
        months: stage.months,
        stageLabel: stage.label,
    }))
    const active = store.stageIndex
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 40, right: 12, top: 14, bottom: 24 },
        tooltip: {
            trigger: 'item',
            backgroundColor: '#0d1726',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 10 },
            formatter: (params: any) => {
                const months = params?.data?.months ?? params?.value?.[0]
                const value = Number(params?.value?.[1] ?? 0)
                return `<b>${months} 月</b><br/>全场最大 |dz| ${value.toFixed(3)} m<br/>点击暂停并定位该期`
            },
        },
        xAxis: {
            type: 'value',
            name: '月',
            nameGap: 12,
            nameTextStyle: { color: textColor, fontSize: 8 },
            min: 0,
            max: Math.max(12, ...stages.value.map((stage: SettlementStageInfo) => stage.months)),
            interval: 3,
            axisLabel: { color: textColor, fontSize: 8 },
            axisLine: { lineStyle: { color: '#304760' } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: '|dz| (m)',
            nameTextStyle: { color: textColor, fontSize: 8 },
            min: 0,
            axisLabel: { color: textColor, fontSize: 8, formatter: (value: number) => value.toFixed(1) },
            axisLine: { show: true, lineStyle: { color: '#304760' } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series: [
            {
                id: '__settlement_months_line__',
                name: '全场最大 |dz|',
                type: 'line',
                data: list,
                connectNulls: false,
                showSymbol: false,
                lineStyle: { color: '#57def4', width: 1.6 },
                itemStyle: { color: '#57def4' },
            },
            {
                id: '__settlement_months_points__',
                name: '月份',
                type: 'scatter',
                z: 5,
                data: list.map((item: any) => ({
                    ...item,
                    symbolSize: item.stageIndex === active ? 11 : 7,
                    itemStyle: {
                        color: item.stageIndex === active ? '#f4c46b' : '#57def4',
                        borderColor: '#0d1726',
                        borderWidth: 1.5,
                    },
                })),
                emphasis: { scale: 1.4 },
            },
        ],
    }
}

function renderProfile() {
    if (!chart) return
    chart.setOption(buildProfileOption(), true)
}

function renderTimeline() {
    if (!timeline) return
    timeline.setOption(buildTimelineOption(), true)
}

function updateProfileCursor() {
    if (!chart) return
    const p = profile.value
    if (!p) return
    const hover = store.hoverS
    const data = hover == null ? [] : [{
        xAxis: Math.min(p.lengthM, Math.max(0, hover)),
        lineStyle: { color: '#57def4', type: 'dashed', width: 1.1 },
        label: { formatter: `s ${hover.toFixed(1)}`, color: '#57def4', fontSize: 8, position: 'insideEndTop' },
    }]
    chart.setOption({
        series: [{
            id: '__settlement_profile__',
            type: 'line',
            markLine: { silent: true, symbol: ['none', 'none'], animation: false, data },
        }],
    })
}

function pixelToS(offsetX: number, offsetY: number): number | null {
    if (!chart) return null
    try {
        const converted = chart.convertFromPixel({ gridIndex: 0 }, [offsetX, offsetY])
        if (!Array.isArray(converted)) return null
        const s = Number(converted[0])
        if (!Number.isFinite(s)) return null
        const length = profile.value?.lengthM ?? sectionStore.lineLengthM
        return Math.min(length, Math.max(0, s))
    } catch {
        return null
    }
}

function timelineStageAt(offsetX: number, offsetY: number): number | null {
    if (!timeline || !stages.value.length) return null
    try {
        const converted = timeline.convertFromPixel({ gridIndex: 0 }, [offsetX, offsetY])
        if (!Array.isArray(converted)) return null
        const months = Number(converted[0])
        if (!Number.isFinite(months)) return null
        let best = stages.value[0]
        let bestDist = Infinity
        for (const stage of stages.value) {
            const dist = Math.abs(stage.months - months)
            if (dist < bestDist) { bestDist = dist; best = stage }
        }
        return best.index
    } catch {
        return null
    }
}

function mountCharts() {
    if (chartRef.value && !chart) {
        chart = echarts.init(chartRef.value)
        const zr = chart.getZr()
        zr.on('mousemove', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const s = pixelToS(ox, oy)
            if (s != null) store.setHoverS(s, 'chart')
        })
        zr.on('globalout', () => {
            if (store.hoverOrigin === 'chart') store.setHoverS(null, 'chart')
        })
        zr.on('click', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const s = pixelToS(ox, oy)
            if (s != null) store.setHoverS(s, 'chart')
        })
        observer = new ResizeObserver(() => chart?.resize())
        observer.observe(chartRef.value)
    }
    if (timelineRef.value && !timeline) {
        timeline = echarts.init(timelineRef.value)
        timeline.on('click', (params: any) => {
            const index = params?.data?.stageIndex ?? params?.data?.index
            if (Number.isFinite(Number(index))) selectMonth(Number(index))
        })
        const zr = timeline.getZr()
        zr.on('click', (event: any) => {
            const ox = Number(event?.offsetX)
            const oy = Number(event?.offsetY)
            if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
            const index = timelineStageAt(ox, oy)
            if (index != null) selectMonth(index)
        })
        timelineObserver = new ResizeObserver(() => timeline?.resize())
        timelineObserver.observe(timelineRef.value)
    }
    renderProfile()
    renderTimeline()
}

watch(
    () => [profile.value, store.profileLoading, store.profileError, store.layerCode, store.stageIndex] as const,
    async () => {
        await nextTick()
        if (!chart) mountCharts()
        renderProfile()
    },
    { deep: false },
)

watch(
    () => [store.stageIndex, store.stages, store.playing] as const,
    async () => {
        await nextTick()
        if (!timeline) mountCharts()
        renderTimeline()
    },
    { deep: true },
)

watch(
    () => [store.hoverS, store.hoverOrigin] as const,
    () => {
        updateProfileCursor()
    },
)

onMounted(async () => {
    await nextTick()
    mountCharts()
    if (store.enabled) {
        const line = store.lastLine ?? {
            a: { x: sectionStore.line.a.x, y: sectionStore.line.a.y },
            b: { x: sectionStore.line.b.x, y: sectionStore.line.b.y },
        }
        void store.syncProfileFor(line, { prefetch: true })
    }
})

onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
    timelineObserver?.disconnect()
    timelineObserver = null
    chart?.dispose()
    chart = null
    timeline?.dispose()
    timeline = null
    if (store.hoverOrigin === 'chart') store.setHoverS(null, 'chart')
})
</script>

<style scoped>
.settlement-profile {
    flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column;
    background: #0d1726; color: #e8f0fa; overflow: hidden;
}
.sp-head {
    flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 5px 10px; border-bottom: 1px solid #1e3149;
}
.sp-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.sp-title span { font: 8.5px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.sp-title b { font-size: 11px; color: #f2c46d; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-meta { display: flex; align-items: center; gap: 10px; color: #7c93ab; font-size: 9px; white-space: nowrap; }
.sp-meta .sp-sim-tag { color: #f4c46b; border: 1px solid #6b5a38; padding: 0 5px; border-radius: 8px; }
.sp-meta button { border: 1px solid #304760; background: transparent; color: #8fa6bd; width: 18px; height: 18px; cursor: pointer; line-height: 1; }
.sp-body-grid {
    flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1.9fr) minmax(0, 1fr);
    gap: 6px; padding: 5px 8px 2px; min-width: 0;
}
.sp-left, .sp-right {
    min-width: 0; min-height: 0; display: flex; flex-direction: column;
    background: #0b1420; border: 1px solid #1e3149; border-radius: 3px; overflow: hidden;
}
.sp-panel-head {
    flex: none; display: flex; align-items: baseline; gap: 7px; padding: 2px 7px 0;
    min-width: 0; white-space: nowrap; overflow: hidden;
}
.sp-kicker { font: 8px Bahnschrift, sans-serif; letter-spacing: .1em; color: #57def4; }
.sp-panel-head b { font-size: 10px; color: #cfe0ef; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.sp-mini { margin-left: auto; font-size: 8.5px; color: #7c93ab; }
.sp-chart-wrap { position: relative; flex: 1; min-height: 0; min-width: 0; }
.sp-chart { width: 100%; height: 100%; min-height: 0; }
.sp-sampling {
    position: absolute; inset: 0; display: grid; place-items: center;
    color: #f4c46b; font-size: 10.5px; background: rgba(13, 23, 38, 0.45); pointer-events: none;
}
.sp-sampling.sp-error { color: #ff8d7a; }
.sp-foot-line {
    flex: none; display: flex; justify-content: space-between; gap: 8px; padding: 0 7px 2px;
    color: #6f8aa6; font-size: 8.5px; white-space: nowrap; overflow: hidden;
}
.sp-hover-readout { color: #57def4; }
.sp-timeline-chart { flex: 1; min-height: 0; min-width: 0; width: 100%; }
.sp-month-row { flex: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3px; padding: 0 5px 3px; }
.sp-month-chip {
    display: flex; flex-direction: column; align-items: center; gap: 1px; padding: 2px 1px;
    border: 1px solid #1e3149; background: #111d2e; color: #8fa6bd; cursor: pointer; border-radius: 2px;
    line-height: 1.2;
}
.sp-month-chip span { font-size: 8px; }
.sp-month-chip b { font: 9px Bahnschrift, sans-serif; color: #cfe0ef; }
.sp-month-chip.on { border-color: #f4c46b; background: rgba(244, 196, 107, 0.14); color: #f4c46b; }
.sp-month-chip.on b { color: #f4c46b; }
.sp-right-foot {
    flex: none; display: flex; align-items: center; justify-content: space-between; gap: 6px;
    padding: 0 7px 2px; color: #7c93ab; font-size: 8.5px; white-space: nowrap; overflow: hidden;
}
.sp-right-foot b { color: #f2c46d; font-weight: 500; font-family: Consolas, monospace; }
.sp-playing { color: #60d5a2; }
.sp-declare {
    flex: none; padding: 1px 8px 3px; color: #b9a887; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
@media (max-width: 1499px) {
    .sp-head { padding: 3px 6px; }
    .sp-meta { gap: 6px; font-size: 8px; }
    .sp-meta .sp-sim-tag { display: none; }
    .sp-body-grid { gap: 4px; padding: 3px 5px 1px; }
    .sp-month-chip span { font-size: 7.5px; }
    .sp-month-chip b { font-size: 8px; }
    .sp-declare { font-size: 8px; }
}
</style>
