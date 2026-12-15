<template>
    <section class="clip-result-panel" data-testid="clip-result-panel"
        :data-axis="engAxisLabel" :data-keep-side="keepLabel"
        :data-target-eng="targetEngText" :data-applied-eng="appliedEngText"
        :data-applied-layers="appliedLayersAttr" :data-sample-count="samples.length"
        :data-building="building ? '1' : '0'" :data-cap-enabled="capEnabled ? '1' : '0'"
        :data-cap-loops="appliedLoopsAttr" :data-cap-triangles="appliedTrianglesAttr"
        :data-samples="samplesSignature">
        <!-- 左：工程位置 m → 相交层数 阶梯采样点 -->
        <div class="clip-chart-wrap">
            <div class="clip-chart-head">
                <span class="cc-kicker">CLIP SAMPLES</span>
                <b>工程位置 m → 相交层数</b>
                <span class="cc-state" :class="{ building, off: !capEnabled }">{{ statusText }}</span>
            </div>
            <div ref="chartRef" class="clip-samples-chart" data-testid="clip-samples-chart"></div>
            <div v-if="!samples.length" class="clip-chart-empty">
                <template v-if="!capEnabled">封口关闭：仅报剖切位置，不记录相交层数（不写 0）</template>
                <template v-else-if="building">正在构建本次封口…完成后落实采样点</template>
                <template v-else>移动滑块或播放扫掠，封口完成后在这里形成阶梯采样点</template>
            </div>
        </div>

        <!-- 右：轴 / 保留侧 / 坐标 / 封口环数与三角数 -->
        <aside class="clip-side">
            <div class="clip-kv-grid">
                <div class="res-card" data-testid="clip-axis-card">
                    <span>活动轴</span><b>{{ engAxisLabel }} 轴（工程）</b>
                </div>
                <div class="res-card" data-testid="clip-keep-card">
                    <span>保留侧</span><b>{{ keepLabel }}</b>
                </div>
                <div class="res-card" data-testid="clip-position-card">
                    <span>坐标 / m</span>
                    <b>{{ positionValueText }}</b>
                    <small v-if="building && targetEngText !== appliedEngText">目标 {{ targetEngText }} · 构建中</small>
                </div>
                <div class="res-card" data-testid="clip-cap-card">
                    <span>封口环数 / 三角数</span>
                    <b>{{ capCountsText }}</b>
                    <small>{{ capStateHint }}</small>
                </div>
            </div>
            <p class="clip-note">
                阶梯点仅在 AxialCapManager 完成本次构建后写入；切轴、改可见集合或竖向倍率会使旧采样失效。
                轴切不调用竖直勘探线 API，三角数不用于推算面积。
            </p>
        </aside>
    </section>
</template>

<script setup lang="ts">
/**
 * 三轴剖切底栏结果（P6e）。
 *
 * - 左：ECharts 阶梯采样点（工程位置 m → 相交层数），只画 AxialCapManager 已完成构建的实点；
 * - 右：轴、保留侧、坐标、封口环数与三角数；
 * - 滑块/播放共用 target（toolState.clipHeight），构建中不写 0；
 * - 点击实点暂停播放并回切到该平面；封口关闭仅报位置。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { storeToRefs } from 'pinia'
import { useSceneStore } from '@/stores'
import { clipWorldToEngineering, type ClipSample } from '@/stores/sceneStore'
import { useAnimationStore } from '@/stores/animationStore'

const sceneStore = useSceneStore()
const animationStore = useAnimationStore()
const { toolState, verticalScale, coordinateOrigin, clipCapEnabled, clipSamples, clipApplied, clipPending } = storeToRefs(sceneStore)

const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let observer: ResizeObserver | null = null

const samples = computed<ClipSample[]>(() => clipSamples.value ?? [])
const capEnabled = computed(() => Boolean(clipCapEnabled.value))
const building = computed(() => Boolean(clipPending.value))

const ENG_AXIS: Record<'x' | 'y' | 'z', 'x' | 'y' | 'z'> = { x: 'x', y: 'z', z: 'y' }
const engAxis = computed<'x' | 'y' | 'z'>(() => ENG_AXIS[toolState.value.clipAxis] ?? 'x')
const engAxisLabel = computed(() => engAxis.value.toUpperCase())

const targetEng = computed(() => clipWorldToEngineering(
    toolState.value.clipAxis, toolState.value.clipHeight, coordinateOrigin.value, verticalScale.value || 1,
))
const appliedEng = computed(() => clipApplied.value?.engPosition ?? null)
const targetEngText = computed(() => formatEng(targetEng.value))
const appliedEngText = computed(() => (appliedEng.value == null ? '' : formatEng(appliedEng.value)))
const positionValueText = computed(() => {
    if (appliedEng.value != null) return `${formatEng(appliedEng.value)}`
    if (building.value) return `构建中 · 目标 ${formatEng(targetEng.value)}`
    return formatEng(targetEng.value)
})

const keepLabel = computed(() => {
    const lower = toolState.value.clipKeepLower
    if (toolState.value.clipAxis === 'z') return lower ? '正向 ≥' : '负向 ≤'
    return lower ? '负向 ≤' : '正向 ≥'
})

const appliedLayersAttr = computed(() => {
    if (!capEnabled.value) return ''
    const value = clipApplied.value?.layerCount
    return value == null ? '' : String(value)
})
const appliedLoopsAttr = computed(() => {
    if (!capEnabled.value) return ''
    const value = clipApplied.value?.loopCount
    return value == null ? '' : String(value)
})
const appliedTrianglesAttr = computed(() => {
    if (!capEnabled.value) return ''
    const value = clipApplied.value?.triangleCount
    return value == null ? '' : String(value)
})

const capCountsText = computed(() => {
    if (!capEnabled.value) return '封口关闭 · 仅报位置'
    if (clipApplied.value?.loopCount == null || clipApplied.value?.triangleCount == null) {
        return building.value ? '构建中…' : '待构建'
    }
    return `${clipApplied.value.loopCount} 环 / ${clipApplied.value.triangleCount} 三角`
})

const capStateHint = computed(() => {
    if (!capEnabled.value) return '位置实时上报，不写层数/三角数 0'
    if (building.value && clipApplied.value == null) return '等待本次构建完成，不写 0'
    if (building.value) return `目标 ${targetEngText.value} 构建中，暂保留上次完成值`
    if (clipApplied.value?.triangleCount === 0) return '本次构建已完成：当前平面与地层无相交'
    return `构建 #${clipApplied.value?.buildId ?? 0} · ${clipApplied.value?.layerCount ?? 0} 层`
})

const statusText = computed(() => {
    if (!capEnabled.value) return '仅报位置'
    if (building.value) return '构建中…'
    if (!samples.value.length) return '暂无实点'
    return `${samples.value.length} 个实点`
})

const samplesSignature = computed(() => samples.value
    .map(item => `${item.engPosition.toFixed(3)}:${item.layerCount}`).join('|'))

function formatEng(value: number) {
    if (!Number.isFinite(value)) return '—'
    const precision = engAxis.value === 'z' ? 3 : 3
    return value.toFixed(precision)
}

function formatAxisNumber(value: number) {
    return Math.abs(value) >= 10000
        ? value.toLocaleString('en-US', { maximumFractionDigits: 1 })
        : value.toFixed(1)
}

function buildOption(): echarts.EChartsOption {
    const list = samples.value
    const target = targetEng.value
    const min = list.length ? Math.min(...list.map(item => item.engPosition), target) : target - 100
    const max = list.length ? Math.max(...list.map(item => item.engPosition), target) : target + 100
    const pad = Math.max(1, (max - min) * 0.08)
    const textColor = '#a9bed4'
    const gridColor = '#16263a'
    const lineColor = '#304760'
    const maxLayers = Math.max(1, ...list.map(item => item.layerCount))
    const yMax = Math.max(1, Math.ceil(maxLayers * 1.25))
    // 阶梯线：按工程位置排序，区间保持当前层数（step: end）
    const stepData = list.map(item => [item.engPosition, item.layerCount])
    const pointData = list.map(item => ({
        value: [item.engPosition, item.layerCount],
        sample: item,
        itemStyle: {
            color: '#57def4',
            borderColor: '#0d1726',
            borderWidth: 1.5,
        },
        symbolSize: 9,
    }))
    const markLines: any[] = []
    if (capEnabled.value) {
        markLines.push({
            xAxis: target,
            lineStyle: { color: '#f4c46b', type: 'dashed', width: 1.2 },
            label: {
                formatter: `目标 ${formatEng(target)}`, color: '#f4c46b', fontSize: 8,
                position: 'insideEndTop',
            },
        })
        if (appliedEng.value != null && Math.abs(appliedEng.value - target) > 1e-6) {
            markLines.push({
                xAxis: appliedEng.value,
                lineStyle: { color: '#57def4', type: 'solid', width: 1 },
                label: {
                    formatter: `已算 ${formatEng(appliedEng.value)}`, color: '#57def4', fontSize: 8,
                    position: 'insideEndBottom',
                },
            })
        }
    }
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
                const sample: ClipSample | undefined = params?.data?.sample
                if (sample) {
                    return `<b>工程位置 ${formatEng(sample.engPosition)} m</b><br/>` +
                        `相交层数 ${sample.layerCount} · 封口 ${sample.loopCount} 环 / ${sample.triangleCount} 三角<br/>` +
                        `点击实点：暂停并回切到该位置`
                }
                if (Array.isArray(params?.value)) {
                    const x = Number(params.value[0])
                    const found = list.find(item => Math.abs(item.engPosition - x) < 0.5)
                    if (found) {
                        return `<b>工程位置 ${formatEng(found.engPosition)} m</b><br/>相交层数 ${found.layerCount}`
                    }
                }
                return ''
            },
        },
        grid: { left: 44, right: 14, top: 12, bottom: 22 },
        xAxis: {
            type: 'value',
            name: '工程位置 / m',
            nameGap: 12,
            nameTextStyle: { color: textColor, fontSize: 8 },
            min: min - pad,
            max: max + pad,
            axisLabel: { color: textColor, fontSize: 8, formatter: (v: number) => formatAxisNumber(v) },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: '相交层数',
            nameTextStyle: { color: textColor, fontSize: 8 },
            min: 0,
            max: yMax,
            minInterval: 1,
            axisLabel: { color: textColor, fontSize: 8 },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series: [
            {
                id: '__clip_samples_step__',
                name: '相交层数',
                type: 'line',
                step: 'end',
                data: stepData,
                showSymbol: false,
                lineStyle: { color: '#57def4', width: 1.6 },
                itemStyle: { color: '#57def4' },
                clip: true,
                markLine: {
                    silent: true, symbol: ['none', 'none'], animation: false,
                    data: markLines,
                },
            },
            {
                id: '__clip_samples_points__',
                name: '实点',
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
}

function mountChart() {
    if (chart || !chartRef.value) return
    chart = echarts.init(chartRef.value)
    chart.on('click', (params: any) => {
        const sample: ClipSample | undefined = params?.data?.sample
        if (sample) {
            seekSample(sample)
            return
        }
        // 点击阶梯线附近：吸附最近实点（点击实点暂停并回切）
        if (Array.isArray(params?.value)) {
            const x = Number(params.value[0])
            const nearest = nearestSample(x)
            if (nearest) seekSample(nearest)
        }
    })
    const zr = chart.getZr()
    zr.on('click', (event: any) => {
        const ox = Number(event?.offsetX)
        const oy = Number(event?.offsetY)
        if (!Number.isFinite(ox) || !Number.isFinite(oy)) return
        try {
            const converted = chart?.convertFromPixel({ gridIndex: 0 }, [ox, oy])
            if (!Array.isArray(converted)) return
            const nearest = nearestSample(Number(converted[0]))
            if (nearest) seekSample(nearest)
        } catch { /* 图表未就绪 */ }
    })
    observer = new ResizeObserver(() => { chart?.resize() })
    observer.observe(chartRef.value)
    renderChart()
}

function nearestSample(engX: number): ClipSample | null {
    if (!samples.value.length || !Number.isFinite(engX)) return null
    let best: ClipSample | null = null
    let bestDist = Infinity
    for (const item of samples.value) {
        const dist = Math.abs(item.engPosition - engX)
        if (dist < bestDist) { bestDist = dist; best = item }
    }
    return best
}

/** 点击实点：暂停播放并回切到该平面（滑块/播放共用 target 线） */
function seekSample(sample: ClipSample) {
    if (animationStore.sweep.playing && animationStore.sweep.target === 'clip') {
        animationStore.setPlaying(false)
    }
    if (animationStore.sweep.target === 'clip') animationStore.setCurrent(sample.worldPosition)
    sceneStore.setClipHeight(sample.worldPosition)
}

watch([() => samplesSignature.value, () => targetEng.value, () => appliedEng.value,
    () => building.value, () => capEnabled.value, () => toolState.value.clipAxis], async () => {
    await nextTick()
    renderChart()
})

onMounted(() => {
    mountChart()
})

onUnmounted(() => {
    observer?.disconnect()
    observer = null
    chart?.dispose()
    chart = null
})
</script>

<style scoped>
.clip-result-panel {
    flex: 1; min-width: 0; min-height: 0; display: grid;
    grid-template-columns: minmax(0, 1fr) 292px; gap: 10px; padding: 6px 10px 4px;
    color: #e8f0fa;
}
.clip-chart-wrap {
    position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column;
    background: #0b1420; border: 1px solid #1e3149; border-radius: 3px; overflow: hidden;
}
.clip-chart-head {
    flex: none; display: flex; align-items: baseline; gap: 8px; padding: 4px 8px 0; min-width: 0;
    white-space: nowrap; overflow: hidden;
}
.cc-kicker { font: 8px Bahnschrift, sans-serif; letter-spacing: .13em; color: #57def4; }
.clip-chart-head b { font-size: 10.5px; color: #cfe0ef; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.cc-state { margin-left: auto; font-size: 8.5px; color: #60d5a2; }
.cc-state.building { color: #f4c46b; }
.cc-state.off { color: #7c93ab; }
.clip-samples-chart { flex: 1; min-height: 0; min-width: 0; width: 100%; }
.clip-chart-empty {
    position: absolute; left: 46px; right: 14px; top: 50%; transform: translateY(-45%);
    text-align: center; color: #6f8aa6; font-size: 10px; pointer-events: none; line-height: 1.5;
}
.clip-side { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 6px; overflow: hidden; }
.clip-kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.res-card { padding: 6px 8px; background: #111d2e; border-left: 2px solid #57def4; min-width: 0; }
.res-card > span { color: #7c93ab; font-size: 8.5px; letter-spacing: .06em; }
.res-card > b { display: block; margin-top: 2px; color: #e8f0fa; font-size: 11px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.res-card > small { display: block; margin-top: 2px; color: #6f8aa6; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.clip-note { margin: 0; color: #6f8aa6; font-size: 8.5px; line-height: 1.5; }
@media (max-width: 1499px) {
    .clip-result-panel { grid-template-columns: minmax(0, 1fr) 232px; gap: 6px; padding: 3px 6px 2px; }
    .clip-chart-head b { font-size: 9.5px; }
    .clip-side { gap: 4px; }
    .clip-kv-grid { gap: 4px; }
    .res-card { padding: 3px 5px; }
    .res-card > b { font-size: 10px; }
    .clip-note { font-size: 8px; line-height: 1.4; }
}
</style>
