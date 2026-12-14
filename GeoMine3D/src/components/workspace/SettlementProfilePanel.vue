<template>
    <section class="settlement-profile">
        <header class="sp-head">
            <div class="sp-title">
                <span>SETTLEMENT PROFILE</span>
                <b>{{ profile?.fieldName || store.fieldName || '—' }} · {{ profile?.stageLabel || store.stageLabel || '—' }}</b>
            </div>
            <div class="sp-meta">
                <span>{{ profile?.layer || store.layerCode }}</span>
                <span>{{ store.isSimulated ? '模拟数据 · 非实测' : '数据' }}</span>
                <button v-if="profile" type="button" title="清除曲线" @click="store.clearProfile()">×</button>
            </div>
        </header>

        <div v-if="store.profileLoading" class="sp-state">正在按当前勘探线采样…</div>
        <div v-else-if="store.profileError" class="sp-state sp-error">{{ store.profileError }}</div>
        <div v-else-if="!profile" class="sp-state">
            尚未采样。请在右侧「沉陷对比 → 沉陷曲线」按当前勘探线提取下沉曲线。
        </div>
        <template v-else>
            <div class="sp-summary">
                <div class="sp-sum"><span>下沉方向</span><b>{{ profile.directionLabel }}</b></div>
                <div class="sp-sum"><span>阶段</span><b>{{ profile.stageLabel }}（第 {{ profile.stageIndex }} 期）</b></div>
                <div class="sp-sum"><span>里程范围</span><b>0 ~ {{ profile.lengthM.toFixed(1) }} m</b></div>
                <div class="sp-sum"><span>沿线最小 dz</span><b>{{ profile.minDzM.toFixed(3) }} m</b></div>
                <div class="sp-sum sp-source"><span>来源</span><b>{{ profile.source }}</b></div>
            </div>
            <div ref="chartRef" class="sp-chart"></div>
        </template>
    </section>
</template>

<script setup lang="ts">
/**
 * 沉陷剖面曲线（底部结果区）。
 *
 * 曲线由 Java `/settlement-fields/{fieldId}/profile` 按当前勘探线端点采样：
 * 横轴是沿线里程 s（m），纵轴是竖向位移 dz（m，负值下沉）。
 * 图题固定标注阶段、方向、里程与来源，避免被误读为实测成果。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useSectionStore } from '@/stores/sectionStore'
import { useSettlementStore } from '@/stores/settlementStore'

const store = useSettlementStore()
const sectionStore = useSectionStore()
const profile = computed(() => store.profile)
const chartRef = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null
let observer: ResizeObserver | null = null
let refreshTimer: number | null = null

function render() {
    if (!profile.value || !chartRef.value) return
    if (!chart) {
        chart = echarts.init(chartRef.value, undefined, { renderer: 'canvas' })
        observer = new ResizeObserver(() => chart?.resize())
        observer.observe(chartRef.value)
    }
    const points = profile.value.points
    const values = points.map(point => point.dz)
    const min = Math.min(0, ...values)
    const max = Math.max(0, ...values)
    chart.setOption({
        backgroundColor: 'transparent',
        grid: { left: 58, right: 24, top: 22, bottom: 42 },
        tooltip: {
            trigger: 'axis',
            valueFormatter: (value: unknown) => `${Number(value).toFixed(3)} m`,
        },
        xAxis: {
            type: 'value',
            name: '沿线里程 s (m)',
            nameLocation: 'middle',
            nameGap: 26,
            min: 0,
            max: Math.max(profile.value.lengthM, 1),
            axisLabel: { color: '#9fb0c6' },
            nameTextStyle: { color: '#9fb0c6' },
            splitLine: { lineStyle: { color: 'rgba(120,150,180,0.15)' } },
        },
        yAxis: {
            type: 'value',
            name: '竖向位移 dz (m)',
            nameTextStyle: { color: '#9fb0c6' },
            axisLabel: { color: '#9fb0c6', formatter: (value: number) => value.toFixed(1) },
            min: Math.min(min * 1.08, -0.1),
            max: Math.max(max * 1.08, 0.1),
            splitLine: { lineStyle: { color: 'rgba(120,150,180,0.15)' } },
        },
        series: [{
            name: `${profile.value.stageLabel} · 模拟下沉`,
            type: 'line',
            showSymbol: false,
            smooth: true,
            lineStyle: { color: '#f2c46d', width: 2 },
            areaStyle: {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: 'rgba(242,196,109,0.05)' },
                    { offset: 1, color: 'rgba(242,196,109,0.32)' },
                ]),
            },
            data: points.map(point => [point.s, point.dz]),
        }],
    }, true)
}

watch(
    () => [profile.value, store.profileLoading, store.profileError] as const,
    async () => {
        if (!profile.value) {
            chart?.dispose()
            chart = null
            observer?.disconnect()
            observer = null
            return
        }
        await nextTick()
        render()
    },
    { deep: false },
)

// 阶段或勘探线变化后，若曲线已存在则自动重采样（拖动时节流，避免每个像素发一次请求）。
watch(
    () => [store.enabled, store.stageIndex, sectionStore.line.a.x, sectionStore.line.a.y,
        sectionStore.line.b.x, sectionStore.line.b.y] as const,
    () => {
        if (!store.enabled || !store.profile) return
        if (refreshTimer !== null) window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(() => {
            refreshTimer = null
            const line = sectionStore.line
            void store.requestProfile({ a: { x: line.a.x, y: line.a.y }, b: { x: line.b.x, y: line.b.y } })
        }, 400)
    },
)

onBeforeUnmount(() => {
    if (refreshTimer !== null) window.clearTimeout(refreshTimer)
    observer?.disconnect()
    chart?.dispose()
    chart = null
})
</script>

<style scoped>
.settlement-profile { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; overflow: hidden; }
.sp-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 12px; border-bottom: 1px solid #1e3149; }
.sp-title { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.sp-title span { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.sp-title b { font-size: 11.5px; color: #f2c46d; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-meta { display: flex; align-items: center; gap: 10px; color: #7c93ab; font-size: 9.5px; white-space: nowrap; }
.sp-meta button { border: 1px solid #304760; background: transparent; color: #8fa6bd; width: 20px; height: 20px; cursor: pointer; line-height: 1; }
.sp-summary { flex: none; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 1px; background: #1e3149; border-bottom: 1px solid #1e3149; }
.sp-sum { background: #111d2e; padding: 6px 9px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sp-sum span { color: #6f8aa6; font-size: 8.5px; letter-spacing: .08em; }
.sp-sum b { color: #cfe0ef; font-size: 10px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-sum.sp-source b { color: #f2c46d; }
.sp-chart { flex: 1; min-height: 130px; width: 100%; }
.sp-state { flex: 1; display: grid; place-items: center; padding: 18px; color: #8fa6bd; font-size: 11px; text-align: center; }
.sp-error { color: #ff8d7a; }
@media (max-width: 1440px) {
    .sp-summary { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .sp-sum.sp-source { grid-column: span 3; }
}
</style>
