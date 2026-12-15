<template>
    <section class="stat-view eng-view" data-testid="stat-view-engineering" data-view="engineering"
        :data-roadway-count="engineering.roadways.count"
        :data-workingface-count="engineering.workingFaces.count"
        :data-settlement-count="settlement.count">
        <div class="eng-head">
            <div>
                <span class="sv-kicker">ENGINEERING / SETTLEMENT</span>
                <h3>工程与沉陷</h3>
            </div>
            <div class="eng-note">只读元数据 · 不操作三维动画 · 不下载位移二进制</div>
        </div>

        <!-- 工程模型 -->
        <article class="sv-card eng-card" data-testid="engineering-model-card">
            <header class="sv-card-head">
                <div>
                    <span class="sv-kicker">AUXILIARY MODELS · /auxiliary-models</span>
                    <h3>工程模型</h3>
                </div>
                <div class="eng-meta">
                    <span data-testid="engineering-roadway-count">roadway 资产 {{ engineering.roadways.count }} 份</span>
                    <span data-testid="engineering-workingface-count">workingFace 资产 {{ engineering.workingFaces.count }} 份</span>
                </div>
            </header>
            <div v-if="store.auxiliaryLoading && !store.auxiliary" class="sv-placeholder">正在读取工程模型元数据…</div>
            <div v-else-if="store.auxiliaryError" class="sv-placeholder error">工程模型读取失败：{{ store.auxiliaryError }}</div>
            <div v-else-if="!engineering.total" class="sv-empty" data-testid="engineering-empty">
                当前版本没有挂接巷道或工作面辅助模型。
            </div>
            <template v-else>
                <div class="eng-groups">
                    <div class="eng-group" data-testid="engineering-group-roadway">
                        <span>巷道 roadway</span>
                        <b>{{ engineering.roadways.count }}<small>份资产</small></b>
                    </div>
                    <div class="eng-group" data-testid="engineering-group-workingface">
                        <span>工作面 workingFace</span>
                        <b>{{ engineering.workingFaces.count }}<small>份资产</small></b>
                    </div>
                    <div v-if="engineering.other.count" class="eng-group">
                        <span>其他 kind</span>
                        <b>{{ engineering.other.count }}<small>份资产</small></b>
                    </div>
                </div>
                <div class="table-scroll">
                    <table class="eng-table" data-testid="engineering-table">
                        <thead>
                            <tr>
                                <th>kind</th>
                                <th>code</th>
                                <th>shiftM / m</th>
                                <th>shiftApplied</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in engineering.rows" :key="row.id" data-testid="aux-row"
                                :data-kind="row.kind" :data-code="row.code"
                                :data-shift-m="row.shiftM ?? ''" :data-shift-applied="String(row.shiftApplied)">
                                <td>{{ kindLabel(row.kindGroup, row.kind) }}</td>
                                <td class="code">{{ row.code }}</td>
                                <td>
                                    <template v-if="row.shiftMissing">—（缺失）</template>
                                    <template v-else>{{ row.shiftM?.toFixed(6) }} m</template>
                                </td>
                                <td>
                                    <template v-if="row.shiftApplied === null">—</template>
                                    <template v-else>{{ row.shiftApplied ? '是（true）' : '否（false）' }}</template>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p class="sv-note">
                    每份文件可含多个实体；只统计资产数与位移配准字段，不据此报巷道条数、长度、工作面个数或面积。
                </p>
            </template>
        </article>

        <!-- 沉陷场 -->
        <article class="sv-card settlement-card" data-testid="settlement-card"
            :data-field-id="field?.id ?? ''" :data-simulated="field?.simulated ? '1' : '0'">
            <header class="sv-card-head">
                <div>
                    <span class="sv-kicker">SETTLEMENT FIELDS · /settlement-fields</span>
                    <h3>沉陷场</h3>
                </div>
                <div class="eng-meta">
                    <span class="sim-tag" data-testid="settlement-simulated-tag">模拟数据，非实测</span>
                    <span v-if="settlement.fields.length" class="field-switch" data-testid="settlement-field-switch">
                        <button v-for="item in settlement.fields" :key="item.id" type="button"
                            data-testid="settlement-field-option" :data-field-id="item.id"
                            :class="{ on: item.id === field?.id }" @click="store.selectSettlementField(item.id)">
                            {{ item.fieldName }}
                        </button>
                    </span>
                </div>
            </header>
            <div v-if="store.settlementLoading && !store.settlementFields" class="sv-placeholder">正在读取沉陷场元数据…</div>
            <div v-else-if="store.settlementError" class="sv-placeholder error">沉陷场读取失败：{{ store.settlementError }}</div>
            <div v-else-if="!settlement.fields.length" class="sv-empty" data-testid="settlement-empty">
                当前版本未登记沉陷场（无可展示的模拟位移场）。
            </div>
            <template v-else-if="field">
                <div class="settle-hero">
                    <div class="settle-main">
                        <strong data-testid="settlement-field-name">{{ field.fieldName }}</strong>
                        <span>dataKind {{ field.dataKind || '—' }} · 全场峰值
                            <b data-testid="settlement-peak">{{ fmtPeak(field.maxSubsidenceM) }}</b></span>
                    </div>
                    <div class="settle-metrics">
                        <div><span>阶段数</span><b data-testid="settlement-stage-count">{{ field.stageCount ?? '—' }}</b></div>
                        <div><span>层数</span><b data-testid="settlement-layer-count">{{ field.layerCount ?? '—' }}</b></div>
                        <div><span>顶点数</span><b data-testid="settlement-vertex-count">{{ field.vertexCount ?? '—' }}</b></div>
                        <div><span>dataSha256</span><b class="mono" :title="field.dataSha256">{{ field.dataSha256.slice(0, 12) || '—' }}</b></div>
                    </div>
                </div>
                <div class="sim-declaration" data-testid="settlement-declaration">
                    {{ field.declaration || '模拟数据：非实测沉陷位移场。' }}
                </div>
                <div v-if="field.stagesMissing" class="sv-empty" data-testid="settlement-stages-empty">
                    该沉陷场没有阶段数据（阶段数 {{ field.stageCount ?? 0 }}）。
                </div>
                <template v-else>
                    <div class="settle-body">
                        <div class="settle-chart-wrap">
                            <span class="chart-kicker">各期 maxSubsidenceM / m · 横轴 months（月）</span>
                            <div ref="chartRef" class="settle-chart" data-testid="settlement-chart"></div>
                        </div>
                        <div class="settle-table-wrap">
                            <table class="settle-table" data-testid="settlement-stage-table">
                                <thead>
                                    <tr>
                                        <th>阶段</th>
                                        <th>月</th>
                                        <th>maxSubsidenceM / m</th>
                                        <th>affectedVertices（个）</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr v-for="stage in field.stages" :key="stage.index" data-testid="settlement-stage-row"
                                        :data-stage-index="stage.index" :data-months="stage.months ?? ''"
                                        :data-selected="store.selectedSettlementStageIndex === stage.index ? '1' : '0'"
                                        :class="{ selected: store.selectedSettlementStageIndex === stage.index, missing: stage.missingValue }"
                                        @click="store.selectSettlementStage(field.id, stage.index)">
                                        <td>#{{ stage.index }}</td>
                                        <td>{{ stage.months === null ? '缺失' : `${stage.months} 月` }}</td>
                                        <td>
                                            <template v-if="stage.maxSubsidenceM === null">缺失</template>
                                            <template v-else>{{ stage.maxSubsidenceM.toFixed(3) }}</template>
                                        </td>
                                        <td>
                                            <template v-if="stage.affectedVertices === null">缺失</template>
                                            <template v-else>{{ stage.affectedVertices }}</template>
                                        </td>
                                    </tr>
                                </tbody>
                                <tfoot>
                                    <tr class="peak-row">
                                        <td colspan="2">全场峰值</td>
                                        <td data-testid="settlement-table-peak">{{ fmtPeak(field.maxSubsidenceM) }}</td>
                                        <td>—</td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </div>
                    <p class="sv-note">
                        点阶段仅在右栏查看概要，不触发沉陷播放/变形；缺某期曲线断线，非零期负零统一显示 0。
                    </p>
                </template>
            </template>
        </article>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计视图 4/4 · 工程与沉陷（方案 §2 engineering 卡片）。
 * 工程模型只列资产元数据与位移配准字段；沉陷场只读列表元数据并绘制各期峰值曲线，
 * 常驻“模拟数据，非实测”，不触发任何沉陷动画或 profile/data 请求。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useStatisticsStore } from '@/stores/statisticsStore'

const store = useStatisticsStore()
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

const engineering = computed(() => store.engineering)
const settlement = computed(() => store.settlement)
const field = computed(() => store.selectedSettlementField)

function kindLabel(group: string, raw: string) {
    if (group === 'roadway') return 'roadway'
    if (group === 'workingFace') return 'workingFace'
    return raw || 'other'
}
function fmtPeak(value: number | null) {
    if (value === null) return '—'
    return `${value.toFixed(3)} m`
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
    const current = field.value
    if (!el || !current || current.stagesMissing) {
        chart?.clear()
        return
    }
    if (!chart) chart = echarts.init(el)
    bindResize(el)
    const labels = current.stages.map(stage =>
        stage.months !== null ? `${stage.months} 月` : `阶段 ${stage.index}`)
    const values = current.stages.map(stage => stage.maxSubsidenceM)
    chart.setOption({
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 48, right: 16, top: 22, bottom: 34 },
        tooltip: {
            trigger: 'axis',
            backgroundColor: '#0e1a29',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 11 },
            formatter: (params: any) => {
                const item = Array.isArray(params) ? params[0] : params
                const stage = current.stages[item?.dataIndex ?? -1]
                if (!stage) return ''
                const value = stage.maxSubsidenceM === null ? '缺失' : `${stage.maxSubsidenceM.toFixed(3)} m`
                const affected = stage.affectedVertices === null ? '缺失' : String(stage.affectedVertices)
                return `${stage.label || labels[item.dataIndex]}<br/>月 ${stage.months ?? '—'} · maxSubsidenceM ${value}<br/>affectedVertices ${affected}`
            },
        },
        xAxis: {
            type: 'category',
            name: '月',
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            data: labels,
            axisLabel: { color: '#7c93ab', fontSize: 9 },
            axisLine: { lineStyle: { color: '#304760' } },
            axisTick: { show: false },
        },
        yAxis: {
            type: 'value',
            name: 'maxSubsidenceM / m',
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            axisLabel: { color: '#7c93ab', fontSize: 9 },
            splitLine: { lineStyle: { color: 'rgba(48,71,96,.55)' } },
        },
        series: [{
            name: '全场最大绝对下沉',
            type: 'line',
            connectNulls: false,
            smooth: false,
            symbol: 'circle',
            symbolSize: 7,
            lineStyle: { color: '#ff8d5c', width: 2 },
            itemStyle: { color: '#ffb67c' },
            areaStyle: { color: 'rgba(255, 141, 92, .12)' },
            data: values,
        }],
    }, true)
}

const chartSignature = computed(() => {
    const current = field.value
    return JSON.stringify({
        fieldId: current?.id ?? null,
        stagesMissing: current?.stagesMissing ?? true,
        stages: current?.stages.map(stage => [stage.index, stage.months, stage.maxSubsidenceM]) ?? [],
        loading: store.settlementLoading,
        error: store.settlementError,
    })
})

watch(chartSignature, async () => {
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
.stat-view { height: 100%; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.eng-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.sv-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.eng-head h3 { margin-top: 2px; font-size: 15px; font-weight: 600; color: #e8f0fa; }
.eng-note { color: #8fa6bd; font-size: 10px; border: 1px solid #1e3149; background: #0a111d; padding: 4px 9px; }
.sv-card { border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.sv-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sv-card-head h3 { margin-top: 2px; font-size: 13px; font-weight: 600; color: #e8f0fa; }
.eng-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px 10px; color: #8fa6bd; font-size: 9.5px; }
.eng-groups { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.eng-group { padding: 8px 10px; border: 1px solid #1e3149; border-left: 2px solid #57def4; background: #111d2e; display: flex; flex-direction: column; gap: 3px; }
.eng-group span { color: #7c93ab; font-size: 9.5px; }
.eng-group b { color: #e8f0fa; font: 600 18px/1.15 Bahnschrift, 'Noto Sans SC', sans-serif; }
.eng-group b small { margin-left: 4px; font-size: 9px; font-weight: 400; color: #7c93ab; }
.table-scroll { overflow: auto; border: 1px solid #1e3149; }
.eng-table, .settle-table { width: 100%; border-collapse: collapse; font-size: 10px; }
.eng-table th, .settle-table th { background: #0a111d; text-align: left; padding: 6px 8px; color: #6f8aa6; font-weight: 500; border-bottom: 1px solid #1e3149; white-space: nowrap; }
.eng-table td, .settle-table td { padding: 6px 8px; color: #a9bed4; border-bottom: 1px solid #16263a; font-family: Consolas, monospace; white-space: nowrap; }
.code { color: #57def4; font-weight: 500; }
.sv-placeholder { display: grid; place-items: center; min-height: 110px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; }
.sv-placeholder.error { color: #f4c46b; }
.sv-empty { display: grid; place-items: center; min-height: 100px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; padding: 14px; text-align: center; }
.sv-note { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.5; }
.sim-tag { color: #ffb67c; border: 1px solid rgba(255, 141, 92, .45); background: rgba(255, 141, 92, .1); padding: 2px 8px; border-radius: 8px; font-weight: 500; }
.field-switch { display: inline-flex; gap: 3px; }
.field-switch button { border: 1px solid #304760; background: #111d2e; color: #a9bed4; font-size: 9px; padding: 2px 7px; cursor: pointer; }
.field-switch button.on { border-color: #57def4; color: #57def4; }
.settle-hero { display: flex; flex-wrap: wrap; align-items: stretch; justify-content: space-between; gap: 10px; }
.settle-main { display: flex; flex-direction: column; gap: 4px; padding: 9px 12px; border-left: 2px solid #ff8d5c; background: #111d2e; min-width: 220px; }
.settle-main strong { color: #e8f0fa; font-size: 14px; font-weight: 600; }
.settle-main span { color: #8fa6bd; font-size: 10px; }
.settle-main b { color: #ffb67c; }
.settle-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; flex: 1; min-width: 280px; }
.settle-metrics > div { padding: 6px 9px; border: 1px solid #1e3149; background: #0a111d; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.settle-metrics span { color: #6f8aa6; font-size: 8.5px; }
.settle-metrics b { color: #cfe0ef; font-size: 11px; font-weight: 500; }
.mono { font-family: Consolas, monospace; font-size: 9.5px; }
.sim-declaration { padding: 6px 9px; border: 1px solid rgba(255, 141, 92, .28); background: rgba(255, 141, 92, .06); color: #e4b28d; font-size: 9.5px; line-height: 1.55; }
.settle-body { display: grid; grid-template-columns: minmax(320px, 1.4fr) minmax(300px, 1fr); gap: 10px; min-height: 220px; }
.settle-chart-wrap { display: flex; flex-direction: column; gap: 4px; border: 1px solid #1e3149; background: #0a111d; padding: 8px 10px; min-width: 0; }
.chart-kicker { color: #6f8aa6; font-size: 9px; }
.settle-chart { flex: 1; min-height: 190px; width: 100%; }
.settle-table-wrap { overflow: auto; border: 1px solid #1e3149; max-height: 280px; }
.settle-table tbody tr { cursor: pointer; }
.settle-table tbody tr:hover td { background: #111d2e; }
.settle-table tr.selected td { background: rgba(255, 211, 107, .08); color: #ffd98a; box-shadow: inset 2px 0 #ffd36b; }
.settle-table tr.missing td { color: #f4c46b; }
.settle-table tfoot td { padding: 6px 8px; color: #ffb67c; border-top: 1px solid #304760; font-size: 10px; font-family: Consolas, monospace; }
@media (max-width: 1500px) {
    .eng-groups { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .settle-body { grid-template-columns: 1fr; }
    .settlement-card { flex: 1; }
}
</style>
