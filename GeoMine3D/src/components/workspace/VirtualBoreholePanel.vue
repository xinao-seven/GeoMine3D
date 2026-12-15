<template>
    <section class="virtual-borehole" data-testid="virtual-borehole-panel"
        :data-point-x="store.point.x" :data-point-y="store.point.y"
        :data-selected-layer="selectedLayer?.layerName ?? ''"
        :data-selected-top="selectedLayer?.topDepthM ?? ''"
        :data-selected-bottom="selectedLayer?.bottomDepthM ?? ''"
        :data-selected-neighbor="store.selectedNeighborCode ?? ''"
        :data-neighbor-mark="store.neighborMark.status"
        :data-neighbors-empty="store.neighborsEmpty ? '1' : '0'"
        :data-result="store.result ? '1' : '0'">
        <!-- 左：虚拟孔深度向下分层柱（ECharts；选段标亮对应深度） -->
        <div class="vb-column-wrap">
            <div class="vb-column-head">
                <span class="vb-col-title">虚拟孔分层柱（深度向下）</span>
                <el-select v-if="sortedLayers.length" size="small" class="vb-layer-select"
                    :model-value="selectedLayer?.layerName ?? ''" aria-label="选择虚拟孔层段"
                    data-testid="vb-layer-select" @update:model-value="(v: string) => selectLayer(v)">
                    <el-option v-for="layer in sortedLayers" :key="layer.layerName"
                        :label="`${layer.layerName} · ${layer.thicknessM.toFixed(2)} m`" :value="layer.layerName" />
                </el-select>
            </div>
            <div ref="chartRef" class="vb-chart" data-testid="vb-column-chart"></div>
            <div v-if="!store.result" class="vb-chart-note">
                {{ store.loading ? '正在计算虚拟钻孔…' : '确认三维点选或输入工程 XY 后显示分层柱' }}
            </div>
            <div v-else-if="!sortedLayers.length" class="vb-chart-note warn">
                该位置附近没有可用钻孔（无分层样本）
            </div>
            <div v-else class="vb-chart-note">
                深度 0 → {{ store.totalDepthM.toFixed(2) }} m · 选段 {{ selectedLayer?.layerName || '—' }}
            </div>
        </div>

        <!-- 中：最近 8 邻孔距离条形图（点邻孔标亮同源实孔 / 未加载只标位置） -->
        <aside class="vb-neighbors" data-testid="vb-neighbors">
            <span class="vb-list-head">
                最近 {{ store.result?.usedNeighbors ?? 0 }} 邻孔 · 距离条形图（点击标记同源实孔）
            </span>
            <div v-if="store.loading && !store.result" class="vb-list-empty">查询中…</div>
            <div v-else-if="!store.result" class="vb-list-empty">
                {{ unavailableMessage || '尚无结果：请先确认取样点' }}
            </div>
            <div v-else-if="store.neighborsEmpty" class="vb-list-empty warn" data-testid="vb-neighbors-empty">
                邻孔为空 / 无结果：该位置附近没有可用实孔（仅标取样点，不混入统计孔数）
            </div>
            <template v-else>
                <button v-for="(neighbor, index) in neighbors" :key="neighbor.boreholeId || neighbor.code"
                    type="button" class="neighbor-row" :class="{ selected: store.selectedNeighborCode === neighbor.code }"
                    :data-neighbor-code="neighbor.code" @click="selectNeighbor(neighbor.code)">
                    <b class="neighbor-code">{{ neighbor.code }}</b>
                    <span class="neighbor-bar">
                        <i :style="{ width: neighborBarWidth(neighbor.distanceM) }"></i>
                        <span class="neighbor-distance">{{ neighbor.distanceM.toFixed(2) }} m</span>
                    </span>
                    <small v-if="index === 0" class="neighbor-nearest">最近</small>
                </button>
            </template>
            <p v-if="store.selectedNeighborCode" class="neighbor-mark" :data-status="store.neighborMark.status"
                data-testid="neighbor-mark">
                邻孔 {{ store.selectedNeighborCode }} · {{ neighborMarkText }}
            </p>
        </aside>

        <!-- 右：取样点 / 顶底深与厚度（随响应/选段切换） / 来源追溯 -->
        <aside class="vb-brief" data-testid="vb-summary">
            <div class="vb-source">
                <span class="vb-badge">VIRTUAL BOREHOLE</span>
                <strong>{{ store.sourceInfo.label }}</strong>
                <small>
                    project {{ store.sourceInfo.projectId || '—' }} / version
                    {{ store.result?.modelVersionId || '—' }} ·
                    {{ store.result?.crsKey || '—' }}
                </small>
            </div>

            <div class="vb-point">
                <span>取样点 · 确认点（{{ sourceLabel }}）</span>
                <div>
                    <b>X</b><em>{{ formatPoint(store.point.x) }}</em>
                    <b>Y</b><em>{{ formatPoint(store.point.y) }}</em>
                </div>
                <button type="button" :disabled="store.loading" @click="resample">
                    {{ store.loading ? '查询中…' : '重新取样' }}
                </button>
            </div>

            <template v-if="selectedLayer">
                <div class="vb-key">
                    <span>当前选段 · {{ selectedLayer.layerName }}</span>
                    <div class="vb-key-metrics">
                        <div data-metric="top"><b>{{ formatLayerValue(selectedLayer.topDepthM) }}</b><small>顶深 / m</small></div>
                        <div data-metric="bottom"><b>{{ formatLayerValue(selectedLayer.bottomDepthM) }}</b><small>底深 / m</small></div>
                        <div data-metric="thickness"><b>{{ formatLayerValue(selectedLayer.thicknessM) }}</b><small>厚度 / m</small></div>
                    </div>
                    <small class="vb-key-meta">
                        {{ selectedLayer.layerName === keyLayer?.layerName ? '关键层 · ' : '' }}
                        样本 {{ selectedLayer.sampleCount }} · 贡献邻孔 {{ selectedLayer.contributingNeighborCount }} ·
                        来源 {{ selectedLayer.sources.length }} 段 · 不混入统计孔数
                    </small>
                </div>
            </template>

            <div v-if="store.result" class="vb-trace">
                <span>来源可追溯</span>
                <code v-for="(ref, index) in traceRefs" :key="index" :title="ref">{{ ref }}</code>
                <small>
                    IDW power={{ store.result.power }} · maxNeighbors={{ store.result.maxNeighbors }} ·
                    最近 {{ store.result.nearestDistanceM == null ? '—' : store.result.nearestDistanceM.toFixed(2) }} m
                </small>
            </div>

            <p v-else-if="store.error" class="vb-error" data-testid="vb-error">{{ store.error }}</p>
            <p v-else-if="unavailableMessage" class="vb-error">{{ unavailableMessage }}</p>
            <p v-else class="vb-loading" data-testid="vb-empty">
                {{ store.loading ? '正在计算虚拟钻孔…' : '尚无结果：三维点选或输入 XY 确认后发请求' }}
            </p>
        </aside>
    </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { hasVirtualBoreholeProviderOverride } from '@/api/virtualBorehole'
import type { VirtualBoreholeLayer } from '@/types'

/**
 * 虚拟钻孔底栏（P6e）：深度向下分层柱 + 邻孔距离条形图 + 右侧顶底深/厚度。
 *
 * - 数据链路：仅在确认点（工具开启默认中点 / 工程 XY 确认 / 三维点选）后请求 Java
 *   `POST P/analysis/virtual-borehole`（modelVersionId、point、useResourceBoreholes=true）；
 * - 分层柱：y 轴深度向下，按层段着色；`yAxis[0].data` 保持层名类别与 `series[0].data[].value`
 *   厚度值，兼容既有验收；选段标亮对应深度并同步右侧顶/底/厚；
 * - 邻孔距离条：点邻孔标记同源实孔（未加载实孔只标位置）；邻孔为空/无结果明确显示；
 * - 虚拟孔不写入统计孔数 / 钻孔 catalog。
 */
const store = useVirtualBoreholeStore()
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let observer: ResizeObserver | null = null

/** fixture 模式且未注入 provider 时的说明（不伪造 Java 插值结果） */
const unavailableMessage = computed(() => {
    if (store.sourceInfo.source === 'java' || hasVirtualBoreholeProviderOverride()) return ''
    return '当前数据源不支持虚拟钻孔，请从正式项目与已发布版本进入。'
})

/** 按顶深排序后的层段（分层柱从上到下与钻孔深度一致） */
const sortedLayers = computed<VirtualBoreholeLayer[]>(() =>
    [...(store.result?.layers ?? [])].sort((a, b) => a.topDepthM - b.topDepthM))

const neighbors = computed(() => store.result?.neighbors ?? [])
const selectedLayer = computed(() => store.selectedLayer)
const keyLayer = computed(() => store.keyLayer)

const sourceLabel = computed(() => {
    const reason = store.requestInfo.lastReason
    if (reason === 'scene-pick') return '三维点选'
    if (reason === 'engineering-input') return '工程 XY'
    if (reason === 'enable' || reason === 'midpoint' || reason === 'manual' || reason === 'panel-open') return '剖面线中点'
    return '剖面线中点'
})

const neighborMarkText = computed(() => store.neighborMark.detail || '等待三维标记…')

/** 追溯字段：当前选段第一段来源 + 最近邻孔来源 + 算法版本 */
const traceRefs = computed(() => {
    const refs: string[] = []
    const firstSource = selectedLayer.value?.sources[0]?.sourceRef
    if (firstSource) refs.push(firstSource)
    const nearest = store.result?.neighbors?.[0]?.sourceRef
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

function neighborBarWidth(distanceM: number) {
    const values = neighbors.value.map(item => item.distanceM)
    const max = values.length ? Math.max(...values) : 1
    return `${Math.max(4, (distanceM / max) * 100)}%`
}

function selectLayer(name: string) {
    store.selectLayer(name)
}

function selectNeighbor(code: string) {
    store.selectNeighbor(store.selectedNeighborCode === code ? null : code)
}

function buildOption(): echarts.EChartsOption {
    const layers = sortedLayers.value
    const selectedName = selectedLayer.value?.layerName ?? ''
    const totalDepth = Math.max(1, store.totalDepthM)
    const layerNames = layers.map(layer => layer.layerName)
    const data = layers.map(layer => ({
        value: layer.thicknessM,
        layerName: layer.layerName,
        layer,
        selected: layer.layerName === selectedName,
        itemStyle: { color: layer.colorHex || '#8a938b' },
    }))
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
                const layer: VirtualBoreholeLayer | undefined = params?.data?.layer
                if (!layer) return ''
                return `<b>${layer.layerName}</b><br/>` +
                    `顶深 ${layer.topDepthM.toFixed(2)} m · 底深 ${layer.bottomDepthM.toFixed(2)} m<br/>` +
                    `厚度 ${layer.thicknessM.toFixed(2)} m<br/>` +
                    `样本 ${layer.sampleCount} · 贡献邻孔 ${layer.contributingNeighborCount}<br/>` +
                    `点击选段标亮对应深度`
            },
        },
        grid: { left: 38, right: 8, top: 6, bottom: 16 },
        // yAxis[0] 兼容既有口径（层名类别 + 厚度值）；yAxis[1] 为真正的深度向下轴
        yAxis: [
            {
                type: 'category',
                inverse: true,
                data: layerNames,
                show: false,
            },
            {
                type: 'value',
                inverse: true,
                min: 0,
                max: totalDepth * 1.03,
                axisLabel: {
                    color: '#8a938b', fontSize: 8,
                    formatter: (value: number) => `${Math.round(value)}m`,
                },
                axisLine: { show: true, lineStyle: { color: '#354038' } },
                axisTick: { show: false },
                splitLine: { lineStyle: { color: '#242c25' } },
            },
        ],
        xAxis: {
            type: 'value',
            min: 0,
            max: 1,
            show: false,
        },
        series: [{
            id: '__vb_depth_column__',
            name: '虚拟孔分层柱',
            type: 'custom',
            yAxisIndex: 1,
            xAxisIndex: 0,
            data,
            encode: { x: -1, y: -1 },
            renderItem: (params: any, api: any) => {
                const layer: VirtualBoreholeLayer | undefined = layers[params.dataIndex]
                if (!layer) return null
                const top = api.coord([0.5, layer.topDepthM])
                const bottom = api.coord([0.5, layer.bottomDepthM])
                const left = api.coord([0.22, 0])
                const right = api.coord([0.78, 0])
                const width = Math.max(6, right[0] - left[0])
                const y = Math.min(top[1], bottom[1])
                const height = Math.max(1, Math.abs(bottom[1] - top[1]))
                const selected = layer.layerName === selectedName
                const children: any[] = [{
                    type: 'rect',
                    shape: { x: left[0], y, width, height },
                    style: {
                        fill: layer.colorHex || '#8a938b',
                        stroke: selected ? '#57def4' : 'rgba(255,255,255,0.22)',
                        lineWidth: selected ? 2.2 : 0.5,
                        shadowBlur: selected ? 8 : 0,
                        shadowColor: selected ? 'rgba(87,222,244,0.75)' : 'transparent',
                    },
                }]
                if (selected && height >= 9) {
                    children.push({
                        type: 'text',
                        style: {
                            text: layer.layerName,
                            x: left[0] + width / 2,
                            y: y + height / 2,
                            fill: '#ffffff',
                            fontSize: 8,
                            align: 'center',
                            verticalAlign: 'middle',
                            stroke: '#0d1726',
                            lineWidth: 2,
                        },
                    })
                }
                return { type: 'group', children }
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

onMounted(() => {
    if (chartRef.value) {
        chart = echarts.init(chartRef.value)
        chart.on('click', (params: any) => {
            const name = params?.data?.layer?.layerName ?? params?.data?.layerName
            if (name) selectLayer(String(name))
        })
        observer = new ResizeObserver(() => chart?.resize())
        observer.observe(chartRef.value)
    }
    renderChart()
})

onUnmounted(() => {
    observer?.disconnect()
    observer = null
    chart?.dispose()
    chart = null
})

watch(
    () => [store.result, selectedLayer.value?.layerName] as const,
    () => { renderChart() },
)
</script>

<style scoped>
.virtual-borehole {
    width: 100%; height: 100%; min-height: 0;
    display: grid;
    grid-template-columns: 186px minmax(190px, 0.9fr) minmax(280px, 1.15fr);
    gap: 8px; color: #e8f0fa;
}

/* 左：深度向下分层柱 */
.vb-column-wrap {
    min-width: 0; min-height: 0; display: flex; flex-direction: column;
    border: 1px solid #1e3149; border-radius: 3px; background: #0b1420; overflow: hidden;
}
.vb-column-head {
    flex: none; display: flex; align-items: center; gap: 5px; padding: 4px 6px 0; min-width: 0;
}
.vb-col-title { font-size: 9.5px; color: #cfe0ef; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-layer-select { margin-left: auto; width: 78px; flex: none; }
.vb-layer-select :deep(.el-select__wrapper) { min-height: 20px; padding: 0 4px; background: #111d2e; box-shadow: 0 0 0 1px #304760 inset; }
.vb-layer-select :deep(.el-select__selected-item) { font-size: 8.5px; color: #cfe0ef; }
.vb-chart { flex: 1; min-height: 0; min-width: 0; width: 100%; }
.vb-chart-note { flex: none; padding: 0 6px 4px; color: #69736b; font-size: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-chart-note.warn { color: #f4c46b; }

/* 中：邻孔距离条形图 */
.vb-neighbors {
    min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 2px;
    padding: 6px 8px; border: 1px solid #1e3149; border-radius: 3px; background: #0f1a2a; overflow: hidden auto;
}
.vb-list-head { flex: none; color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .1em; margin-bottom: 2px; }
.neighbor-row {
    flex: none; width: 100%; display: grid; grid-template-columns: 46px minmax(0, 1fr) auto; align-items: center; gap: 5px;
    padding: 2px 3px; border: 1px solid transparent; border-top-color: #1e3149; background: transparent;
    color: inherit; cursor: pointer; text-align: left;
}
.neighbor-row:hover { background: #16263a; }
.neighbor-row.selected { border-color: rgba(87, 222, 244, .65); background: rgba(87, 222, 244, .12); }
.neighbor-code { color: #e8f0fa; font: 10px Bahnschrift, sans-serif; }
.neighbor-bar { position: relative; display: flex; align-items: center; height: 10px; background: #111d2e; min-width: 0; }
.neighbor-bar i { position: absolute; inset: 0 auto 0 0; background: linear-gradient(90deg, #1e6a86, #57def4); opacity: 0.75; }
.neighbor-distance { position: relative; margin-left: auto; padding-right: 4px; color: #dfe3da; font-size: 8.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.neighbor-nearest { color: #f4c46b; font-size: 8px; }
.neighbor-mark { flex: none; margin: 3px 0 0; padding: 3px 5px; border-left: 2px solid #57def4; background: #111d2e; color: #a9bed4; font-size: 8.5px; line-height: 1.45; }
.neighbor-mark[data-status="position-only"] { border-left-color: #f4c46b; color: #f4c46b; }
.neighbor-mark[data-status="not-found"] { border-left-color: #ff8d7a; color: #ff8d7a; }
.vb-list-empty { margin: auto; padding: 8px; color: #7c93ab; font-size: 10px; text-align: center; line-height: 1.6; }
.vb-list-empty.warn { color: #f4c46b; }

/* 右：取样点 / 顶底厚 / 来源 */
.vb-brief {
    min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 5px;
    padding: 6px 9px; border: 1px solid #1e3149; border-left: 2px solid #80603a; border-radius: 3px; background: #111d2e;
}
.vb-source { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.vb-badge { color: #b98548; font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; }
.vb-source strong { color: #e8f0fa; font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-source small { color: #69736b; font-size: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-point {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title button" "values button";
    align-items: center; gap: 1px 8px; padding-top: 4px; border-top: 1px solid #1e3149;
}
.vb-point > span { grid-area: title; color: #7c93ab; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-point > div { grid-area: values; display: flex; align-items: baseline; gap: 4px; color: #b9beb7; font-size: 8.5px; white-space: nowrap; }
.vb-point b { color: #ffa733; font: 9px Bahnschrift, sans-serif; }
.vb-point em { font-style: normal; font-variant-numeric: tabular-nums; font-size: 9.5px; color: #dfe3da; }
.vb-point button { grid-area: button; height: 20px; padding: 0 7px; border: 1px solid #304760; background: #0f1a2a; color: #b9beb7; font-size: 8.5px; cursor: pointer; }
.vb-point button:disabled { opacity: .55; cursor: default; }
.vb-key { padding-top: 4px; border-top: 1px solid #1e3149; }
.vb-key > span { color: #7c93ab; font-size: 8.5px; }
.vb-key-metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; margin: 4px 0 3px; }
.vb-key-metrics > div { padding: 3px 5px; border-left: 2px solid #735431; background: #0b1420; display: flex; flex-direction: column; min-width: 0; }
.vb-key-metrics b { color: #ffc85e; font: 15px Bahnschrift, sans-serif; font-variant-numeric: tabular-nums; }
.vb-key-metrics small { color: #69736b; font-size: 7.5px; }
.vb-key-meta { color: #69736b; font-size: 8px; line-height: 1.4; display: block; }
.vb-trace { min-height: 0; display: flex; flex-direction: column; gap: 1px; padding-top: 4px; border-top: 1px solid #1e3149; overflow: hidden; }
.vb-trace > span { color: #7c93ab; font-size: 8.5px; }
.vb-trace code { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8fb9a0; font: 7.5px Consolas, monospace; }
.vb-trace small { margin-top: 1px; color: #69736b; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vb-error { margin: auto 0; color: #ff8d7a; font-size: 9.5px; line-height: 1.5; }
.vb-loading { margin: auto 0; color: #7c93ab; font-size: 9.5px; line-height: 1.5; }

@media (max-width: 1499px) {
    .virtual-borehole { grid-template-columns: 150px minmax(160px, 0.85fr) minmax(230px, 1.15fr); gap: 5px; }
    .vb-brief { padding: 4px 6px; gap: 3px; }
    .vb-key-metrics b { font-size: 13px; }
    .vb-source small, .vb-trace small { font-size: 7px; }
    .neighbor-row { grid-template-columns: 40px minmax(0, 1fr) auto; }
}
</style>
