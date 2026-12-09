<template>
    <section class="virtual-borehole">
        <!-- 左：接口结果摘要 + 煤3-1 关键三项 + 来源追溯 -->
        <aside class="vb-brief">
            <div class="vb-source">
                <span class="vb-badge">JAVA VIRTUAL-BOREHOLE</span>
                <strong>{{ store.sourceInfo.label }}</strong>
                <small>
                    project {{ store.sourceInfo.projectId || '—' }} / version
                    {{ store.result?.modelVersionId || '—' }} ·
                    {{ store.result?.crsKey || '—' }}
                </small>
            </div>

            <div class="vb-point">
                <span>取样点 · 剖面线中点</span>
                <div>
                    <b>X</b><em>{{ formatPoint(store.point.x) }}</em>
                    <b>Y</b><em>{{ formatPoint(store.point.y) }}</em>
                </div>
                <button type="button" :disabled="store.loading" @click="resample">
                    {{ store.loading ? '查询中…' : '重新取样' }}
                </button>
            </div>

            <template v-if="keyLayer">
                <div class="vb-key">
                    <span>关键层 · {{ keyLayer.layerName }}</span>
                    <div class="vb-key-metrics">
                        <div data-metric="top"><b>{{ formatLayerValue(keyLayer.topDepthM) }}</b><small>顶深 / m</small></div>
                        <div data-metric="bottom"><b>{{ formatLayerValue(keyLayer.bottomDepthM) }}</b><small>底深 / m</small></div>
                        <div data-metric="thickness"><b>{{ formatLayerValue(keyLayer.thicknessM) }}</b><small>厚度 / m</small></div>
                    </div>
                    <small class="vb-key-meta">
                        样本 {{ keyLayer.sampleCount }} · 贡献邻孔 {{ keyLayer.contributingNeighborCount }} ·
                        来源 {{ keyLayer.sources.length }} 段
                    </small>
                </div>
            </template>

            <div v-if="store.result" class="vb-trace">
                <span>来源可追溯</span>
                <code v-for="(ref, index) in traceRefs" :key="index" :title="ref">{{ ref }}</code>
                <small>
                    IDW power={{ store.result.power }} · maxNeighbors={{ store.result.maxNeighbors }} ·
                    最近 {{ store.result.nearestDistanceM.toFixed(2) }} m
                </small>
            </div>

            <p v-else-if="store.error" class="vb-error">{{ store.error }}</p>
            <p v-else-if="unavailableMessage" class="vb-error">{{ unavailableMessage }}</p>
            <p v-else class="vb-loading">{{ store.loading ? '正在调用 Java 虚拟孔接口…' : '等待剖面线取样' }}</p>
        </aside>

        <!-- 中：最近 8 邻孔（距离） -->
        <aside class="vb-neighbors">
            <span class="vb-list-head">
                最近 {{ store.result?.usedNeighbors ?? 0 }} 邻孔 · 距离
            </span>
            <div v-for="(neighbor, index) in neighbors" :key="neighbor.boreholeId" class="neighbor-row">
                <b class="neighbor-code">{{ neighbor.code }}</b>
                <div class="neighbor-bar">
                    <i :style="{ width: neighborBarWidth(neighbor.distanceM) }"></i>
                    <span class="neighbor-distance">{{ neighbor.distanceM.toFixed(2) }} m</span>
                </div>
                <small v-if="index === 0" class="neighbor-nearest">最近</small>
            </div>
            <div v-if="!neighbors.length" class="vb-list-empty">—</div>
        </aside>

        <!-- 右：层段厚度柱状图（ECharts） -->
        <div class="vb-chart-wrap">
            <div ref="chartRef" class="vb-chart"></div>
            <div class="vb-chart-note">
                层段厚度对比（m）· 颜色取 Java 层段 colorHex · 煤3-1 以青色描边标出
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { storeToRefs } from 'pinia'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { hasVirtualBoreholeProviderOverride } from '@/api/virtualBorehole'
import type { VirtualBoreholeLayer } from '@/types'

/**
 * 虚拟钻孔面板（论文图 5-7）。
 *
 * 数据链路：剖面线（sectionStore.line）→ 中点取样 → Java W4-03 虚拟孔接口
 * → 最近 8 邻孔 / 煤3-1 顶底厚 / 逐层 sourceRef → ECharts 层段厚度柱状图。
 * 拖动剖面线后自动重新取样，保证图 5-7 与图 5-4/5-5 使用同一条线与同一版本。
 */
const store = useVirtualBoreholeStore()
const sectionStore = useSectionStore()
const neighbors = computed(() => store.result?.neighbors ?? [])
const { line } = storeToRefs(sectionStore)

/** fixture 模式且未注入 provider 时的说明（不伪造 Java 插值结果） */
const unavailableMessage = computed(() => {
    if (store.sourceInfo.source === 'java' || hasVirtualBoreholeProviderOverride()) return ''
    return '当前为冻结夹具模式：虚拟钻孔需要 Java W4-03 接口（npm run dev:java）。'
})

const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null
let followTimer: ReturnType<typeof setTimeout> | null = null

/** 煤3-1 关键层（论文口径 104.80 / 108.04 / 3.23 m） */
const keyLayer = computed<VirtualBoreholeLayer | null>(() => {
    const layers = store.result?.layers ?? []
    return layers.find(layer => layer.layerName === '煤3-1')
        ?? layers.find(layer => layer.layerName.includes('煤3-1'))
        ?? layers.find(layer => layer.layerName.includes('煤3') && layer.thicknessM > 0)
        ?? null
})

/** 按顶深排序后的层段（柱状图从上到下与钻孔深度一致） */
const sortedLayers = computed<VirtualBoreholeLayer[]>(() =>
    [...(store.result?.layers ?? [])].sort((a, b) => a.topDepthM - b.topDepthM))

/** 追溯字段：煤3-1 的第一段来源 + 最近邻孔来源 + 算法版本 */
const traceRefs = computed(() => {
    const refs: string[] = []
    const firstSource = keyLayer.value?.sources[0]?.sourceRef
    if (firstSource) refs.push(firstSource)
    const nearest = store.result?.neighbors[0]?.sourceRef
    if (nearest) refs.push(nearest)
    if (store.result?.algorithmVersion) refs.push(`algorithm:${store.result.algorithmVersion}`)
    return refs
})

function formatPoint(value: number) {
    return value.toFixed(3)
}

function formatLayerValue(value: number) {
    return value.toFixed(2)
}

/** 邻孔距离条按最远邻孔归一化，保留直观对比 */
function neighborBarWidth(distanceM: number) {
    const values = neighbors.value.map(item => item.distanceM)
    const max = values.length ? Math.max(...values) : 1
    return `${Math.max(3, (distanceM / max) * 100)}%`
}

function buildOption(): echarts.EChartsOption {
    const layers = sortedLayers.value
    const keyName = keyLayer.value?.layerName
    return {
        animation: false,
        backgroundColor: 'transparent',
        title: {
            text: '虚拟孔层段厚度（m）',
            left: 10,
            top: 2,
            textStyle: { color: '#b3beb5', fontSize: 11, fontWeight: 'normal' },
        },
        tooltip: {
            trigger: 'axis',
            axisPointer: { type: 'shadow' },
            formatter: (params: any) => {
                const item = Array.isArray(params) ? params[0] : params
                const layer: VirtualBoreholeLayer | undefined = item?.data?.layer
                if (!layer) return ''
                return `<b>${layer.layerName}</b><br/>` +
                    `顶深 ${layer.topDepthM.toFixed(2)} m<br/>` +
                    `底深 ${layer.bottomDepthM.toFixed(2)} m<br/>` +
                    `厚度 ${layer.thicknessM.toFixed(2)} m<br/>` +
                    `样本 ${layer.sampleCount} · 贡献邻孔 ${layer.contributingNeighborCount}`
            },
        },
        grid: { left: 104, right: 66, top: 34, bottom: 24 },
        xAxis: {
            type: 'value',
            name: '厚度 / m',
            nameTextStyle: { color: '#8a938b', fontSize: 9 },
            axisLabel: { color: '#8a938b', fontSize: 9 },
            axisLine: { lineStyle: { color: '#354038' } },
            splitLine: { lineStyle: { color: '#242c25' } },
        },
        yAxis: {
            type: 'category',
            inverse: true,
            data: layers.map(layer => layer.layerName),
            axisLabel: {
                color: '#b3beb5',
                fontSize: 9,
                width: 88,
                overflow: 'truncate',
            },
            axisLine: { lineStyle: { color: '#354038' } },
            axisTick: { show: false },
            splitLine: { show: false },
        },
        series: [{
            type: 'bar',
            barMaxWidth: 12,
            data: layers.map(layer => ({
                value: Number(layer.thicknessM.toFixed(2)),
                layer,
                itemStyle: {
                    color: layer.colorHex || '#8a938b',
                    borderColor: layer.layerName === keyName ? '#00e5ff' : 'rgba(255,255,255,0.18)',
                    borderWidth: layer.layerName === keyName ? 1.4 : 0.5,
                },
            })),
            label: {
                show: true,
                position: 'right',
                color: '#8a938b',
                fontSize: 9,
                formatter: (params: any) => Number(params.value).toFixed(2),
            },
            emphasis: {
                itemStyle: { borderColor: '#ffe9c4', borderWidth: 1.4 },
                label: { color: '#ffe9c4' },
            },
        }],
    }
}

function renderChart() {
    if (!chart) return
    if (!store.result) {
        chart.clear()
        return
    }
    chart.setOption(buildOption(), true)
}

function resample() {
    void store.sampleMidpoint('manual-resample')
}

onMounted(async () => {
    if (chartRef.value) {
        chart = echarts.init(chartRef.value)
        resizeObserver = new ResizeObserver(() => chart?.resize())
        resizeObserver.observe(chartRef.value)
    }

    // 面板打开即取样：先确保剖面结果可用（用于锁定同一模型版本），
    // fixture 模式没有 Java 虚拟孔数据源，直接显示说明。
    if (store.sourceInfo.source === 'java' || hasVirtualBoreholeProviderOverride()) {
        try {
            await sectionStore.ensureLoaded()
        } catch {
            // 剖面加载失败不阻塞虚拟孔：版本解析会在 api 层重新尝试
        }
        await store.sampleMidpoint('panel-open')
    }
    renderChart()
})

onUnmounted(() => {
    if (followTimer) clearTimeout(followTimer)
    resizeObserver?.disconnect()
    chart?.dispose()
    chart = null
})

// 剖面线变化 → 自动按新中点重新取样（节流 260ms，避开拖动中的高频更新）
watch(
    () => line.value,
    () => {
        if (!store.autoFollowLine) return
        if (followTimer) clearTimeout(followTimer)
        followTimer = setTimeout(() => { void store.sampleMidpoint('line-change') }, 260)
    },
    { deep: true },
)

watch(
    () => store.result,
    () => { renderChart() },
)
</script>

<style scoped>
.virtual-borehole {
    width: 100%;
    height: 100%;
    min-height: 0;
    display: grid;
    grid-template-columns: 318px 214px minmax(320px, 1fr);
    gap: 12px;
}

.vb-brief {
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 11px;
    border-left: 2px solid #80603a;
    background: #151a16;
}

.vb-source {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.vb-badge {
    color: #b98548;
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.14em;
}

.vb-source strong {
    color: #d6d3c9;
    font-size: 11px;
}

.vb-source small {
    color: #69736b;
    font-size: 8px;
}

.vb-point {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "title button" "values button";
    align-items: center;
    gap: 2px 8px;
    padding-top: 6px;
    border-top: 1px solid #2b312c;
}

.vb-point>span {
    grid-area: title;
    color: #6d766e;
    font-size: 9px;
}

.vb-point>div {
    grid-area: values;
    display: flex;
    align-items: baseline;
    gap: 5px;
    color: #b9beb7;
    font-size: 9px;
}

.vb-point b {
    color: #ffa733;
    font: 9px Bahnschrift, sans-serif;
}

.vb-point em {
    font-style: normal;
    font-variant-numeric: tabular-nums;
    font-size: 10px;
    color: #dfe3da;
}

.vb-point button {
    grid-area: button;
    height: 22px;
    padding: 0 8px;
    border: 1px solid #3b443c;
    background: #1a211b;
    color: #b9beb7;
    font-size: 9px;
    cursor: pointer;
}

.vb-point button:disabled {
    opacity: 0.55;
    cursor: default;
}

.vb-key {
    padding-top: 6px;
    border-top: 1px solid #2b312c;
}

.vb-key>span {
    color: #6d766e;
    font-size: 9px;
}

.vb-key-metrics {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    margin: 5px 0 4px;
}

.vb-key-metrics>div {
    padding: 4px 6px;
    border-left: 2px solid #735431;
    background: #101411;
    display: flex;
    flex-direction: column;
}

.vb-key-metrics b {
    color: #ffc85e;
    font: 16px Bahnschrift, sans-serif;
    font-variant-numeric: tabular-nums;
}

.vb-key-metrics small {
    color: #69736b;
    font-size: 8px;
}

.vb-key-meta {
    color: #69736b;
    font-size: 8px;
}

.vb-trace {
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 6px;
    border-top: 1px solid #2b312c;
}

.vb-trace>span {
    color: #6d766e;
    font-size: 9px;
}

.vb-trace code {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #8fb9a0;
    font: 8px Consolas, monospace;
}

.vb-trace small {
    margin-top: 2px;
    color: #69736b;
    font-size: 8px;
}

.vb-error {
    margin: auto 0;
    color: #d08b6a;
    font-size: 10px;
    line-height: 1.6;
}

.vb-loading {
    margin: auto 0;
    color: #69736b;
    font-size: 10px;
}

.vb-neighbors {
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 9px 10px;
    border: 1px solid #29302a;
    background: #131815;
}

.vb-list-head {
    color: #b98548;
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: 0.12em;
    margin-bottom: 3px;
}

.neighbor-row {
    display: grid;
    grid-template-columns: 46px minmax(0, 1fr) auto;
    align-items: center;
    gap: 5px;
    padding: 3px 0;
    border-top: 1px solid #242c25;
}

.neighbor-code {
    color: #d8d9d2;
    font: 10px Bahnschrift, sans-serif;
}

.neighbor-bar {
    position: relative;
    display: flex;
    align-items: center;
    height: 9px;
    background: #1a211b;
}

.neighbor-bar i {
    position: absolute;
    inset: 0 auto 0 0;
    background: linear-gradient(90deg, #735431, #b98548);
    opacity: 0.75;
}

.neighbor-distance {
    position: relative;
    margin-left: auto;
    padding-right: 4px;
    color: #dfe3da;
    font-size: 9px;
    font-variant-numeric: tabular-nums;
}

.neighbor-nearest {
    color: #00e5ff;
    font-size: 8px;
}

.vb-list-empty {
    margin: auto;
    color: #69736b;
    font-size: 10px;
}

.vb-chart-wrap {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid #29302a;
    background: #131815;
}

.vb-chart {
    flex: 1;
    min-height: 0;
}

.vb-chart-note {
    padding: 0 10px 6px;
    color: #69736b;
    font-size: 8px;
}
</style>
