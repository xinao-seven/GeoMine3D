<template>
    <div v-if="layerShown" ref="layerRef" class="sweep-trend-layer" data-testid="sweep-trend-layer">
        <!-- 主动收起后只保留小标签「扫掠趋势」，点标签再展开 -->
        <button v-if="showTag" type="button" class="sweep-trend-tag" data-testid="sweep-trend-tag"
            :style="tagStyle" title="展开扫掠趋势卡片" aria-label="展开扫掠趋势"
            @pointerdown.stop @click.stop="onExpand">
            <span class="tag-dot"></span>
            <span>扫掠趋势</span>
        </button>

        <section v-else-if="showCard" class="sweep-trend" :style="cardStyle"
            :data-point-count="trend.pointCount" :data-metric="series.metric"
            :data-layer="series.layerCode ?? ''" :data-series-key="series.seriesKey"
            :data-applied-d="appliedDText" :data-target-d="targetDText"
            :data-points="pointsSignature"
            :data-pinned="store.trendCardPinned ? '1' : '0'"
            :data-card-state="store.trendCardPinned ? 'pinned' : 'auto'"
            data-testid="sweep-trend-card"
            @pointerdown.stop @click.stop @wheel.stop>
            <header class="st-head" data-testid="trend-card-head" @pointerdown="onHeaderPointerDown">
                <div class="st-title">
                    <span class="st-kicker">SWEEP TREND</span>
                    <b>扫掠趋势</b>
                </div>
                <div class="st-actions">
                    <el-select :model-value="store.trendMetric" size="small" class="st-metric"
                        data-testid="trend-metric-select" @change="onMetric" @pointerdown.stop>
                        <el-option label="选层净面积 m²" value="layer" />
                        <el-option label="全剖面净面积·全部对象" value="full" />
                        <el-option label="走廊孔数 孔" value="holes" />
                    </el-select>
                    <el-button size="small" class="st-icon-btn" :class="{ active: store.trendCardPinned }"
                        data-testid="trend-card-pin" :title="store.trendCardPinned ? '取消固定常显' : '固定常显'"
                        :aria-label="store.trendCardPinned ? '取消固定常显' : '固定常显'"
                        :aria-pressed="store.trendCardPinned" @click.stop="onTogglePin">
                        <el-icon><StarFilled v-if="store.trendCardPinned" /><Star v-else /></el-icon>
                    </el-button>
                    <el-button size="small" class="st-icon-btn" data-testid="trend-card-pause"
                        title="暂停扫掠" aria-label="暂停扫掠" @click.stop="onPause">
                        <el-icon><VideoPause /></el-icon>
                    </el-button>
                    <el-button size="small" class="st-icon-btn" data-testid="trend-card-reset"
                        title="复位到基准线" aria-label="复位" @click.stop="onReset">
                        <el-icon><RefreshLeft /></el-icon>
                    </el-button>
                    <el-button size="small" class="st-icon-btn" data-testid="trend-card-collapse"
                        title="收起为小标签" aria-label="收起" @click.stop="onCollapse">
                        <el-icon><Close /></el-icon>
                    </el-button>
                </div>
            </header>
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
            <footer class="st-foot">
                <span class="st-current" data-testid="trend-current-value" :title="currentText">{{ currentText }}</span>
                <span class="st-meta">
                    <span data-testid="trend-target-applied">目标 {{ targetDText }} · 已算 {{ appliedDText }}</span>
                    <span class="st-range" data-testid="trend-point-count">点 {{ series.pointCount }} / 有效 {{ series.valid.length }}</span>
                </span>
            </footer>
        </section>
    </div>
</template>

<script setup lang="ts">
/**
 * 浮动扫掠趋势卡片（P6d 布局调整 · 方案 A）。
 *
 * 锚定在 3D 视口右上角（位于 .scene 内部，天然不遮挡右栏），约 300×180 px；
 * 深色半透明 + Element Plus 风格，标题「扫掠趋势」：
 * - 横轴有符号偏移 d（m），纵轴单量纲可选（选层净面积 m² / 全剖面净面积 m² / 走廊孔数 孔）；
 * - 只累计真实响应，缺层/跳步/失败处为 null 断线；最多 256 点；换层/换量纲零请求；
 * - 当前点游标：目标虚线 + 已算实线，底部显示当前 d 与量纲数值、目标/已算偏移；
 * - 暂停/复位/固定/收起按钮；× 收成小标签「扫掠趋势」，点标签再展开；
 * - 拖动整线、播放扫掠或扫掠定位时自动出现；主动收起后不自动弹；可固定常显；
 * - 卡片可拖动位置，始终限制在 3D 视口内（不遮底栏主图）；事件只挂在卡片上，
 *   外层 layer 为 pointer-events:none，不阻挡下方模型拾取/旋转。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { useAnalysisLinkStore, type TrendMetric } from '@/stores/analysisLinkStore'
import { useAnalysisToolStore } from '@/stores/analysisToolStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

const CARD_WIDTH = 300
const CARD_HEIGHT = 180
const EDGE_GAP = 12
const TOP_GAP = 40

const store = useAnalysisLinkStore()
const workspace = useWorkspaceStore()
const tools = useAnalysisToolStore()
const layerRef = ref<HTMLDivElement>()
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null
let layerObserver: ResizeObserver | null = null
let cursorFrame = 0
let attachEpoch = 0
let dragCleanup: (() => void) | null = null

const series = computed(() => store.trendSeries)
const trend = computed(() => store.trendSummary)
const appliedD = computed(() => store.appliedRing?.d ?? store.appliedCorridor?.d ?? null)
const targetD = computed(() => store.target.position)
const appliedDText = computed(() => (appliedD.value == null ? '—' : formatD(appliedD.value)))
const targetDText = computed(() => formatD(targetD.value))
const unit = computed(() => (series.value.metric === 'holes' ? '孔' : 'm²'))
const pointsSignature = computed(() => series.value.entries
    .filter(entry => entry.value != null)
    .map(entry => `${entry.d.toFixed(2)}:${Number(entry.value).toFixed(3)}`)
    .join('|'))

/** 仅在分析模块 + 勘探线任务 + 工具开启时挂载（切模块/切工具隐藏、状态留在 store） */
const available = computed(() => store.tool === 'section'
    && workspace.activeModule === 'analysis'
    && workspace.activeDock === 'section'
    && tools.isEnabled('section'))
const showCard = computed(() => available.value && store.trendCardVisible)
const showTag = computed(() => available.value && store.trendCardTagVisible)
const layerShown = computed(() => showCard.value || showTag.value)

/** 当前已算点（无已算时退回目标位置）的 d 与当前量纲数值 */
const currentD = computed(() => appliedD.value ?? targetD.value)
const currentDText = computed(() => formatD(currentD.value))
const currentValue = computed<number | null>(() => {
    const d = currentD.value
    if (d == null || !Number.isFinite(d)) return null
    const entry = series.value.entries.find(item => Math.abs(item.d - d) <= 1e-3)
    return entry && typeof entry.value === 'number' && Number.isFinite(entry.value) ? entry.value : null
})
const currentText = computed(() => {
    const valueText = formatValue(currentValue.value)
    const suffix = currentValue.value == null ? '' : ` ${unit.value}`
    return `d ${currentDText.value} m · ${series.value.label} ${valueText}${suffix}`
})

const cardStyle = computed(() => {
    const pos = store.trendCardPos
    if (pos.left == null || pos.top == null) return { right: `${EDGE_GAP}px`, top: `${TOP_GAP}px` }
    return { left: `${pos.left}px`, top: `${pos.top}px` }
})
const tagStyle = cardStyle

function formatD(value: number) {
    if (!Number.isFinite(value)) return '—'
    const sign = value > 1e-9 ? '+' : ''
    return `${sign}${Number(value.toFixed(2))}`
}

function formatValue(value: number | null | undefined) {
    if (value == null || !Number.isFinite(value)) return '—'
    return series.value.metric === 'holes'
        ? `${Math.round(value)}`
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
                symbolSize: isApplied ? 9 : 7,
            }
        })
    return { lineData, pointData }
}

function markLineData() {
    const data: Record<string, unknown>[] = []
    data.push({
        xAxis: targetD.value,
        lineStyle: { color: '#f4c46b', type: 'dashed', width: 1.2 },
        label: { formatter: `目标 ${targetDText.value}`, color: '#f4c46b', fontSize: 8, position: 'insideEndTop' },
    })
    if (appliedD.value != null) {
        data.push({
            xAxis: appliedD.value,
            lineStyle: { color: '#57def4', type: 'solid', width: 1 },
            label: { formatter: `● 已算 ${appliedDText.value}`, color: '#57def4', fontSize: 8, position: 'insideEndBottom' },
        })
    }
    return data
}

function buildOption(): echarts.EChartsOption {
    const { lineData, pointData } = buildData()
    const textColor = '#a9bed4'
    const gridColor = '#16263a'
    const lineColor = '#304760'
    const unitLabel = unit.value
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
                    `${series.value.label}${layerName ? ` · ${layerName}` : ''}：${formatValue(y)} ${unitLabel}`,
                ]
                return lines.join('<br/>')
            },
        },
        grid: { left: 46, right: 12, top: 18, bottom: 22 },
        xAxis: {
            type: 'value',
            name: 'd / m',
            nameGap: 12,
            nameTextStyle: { color: textColor, fontSize: 9 },
            axisLabel: { color: textColor, fontSize: 8, formatter: (v: number) => formatD(v) },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: unitLabel,
            nameTextStyle: { color: textColor, fontSize: 9 },
            scale: true,
            axisLabel: { color: textColor, fontSize: 8 },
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
    if (!chart || cursorFrame) return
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

/** 卡片从 v-if 挂载后才初始化 ECharts；隐藏/收起时释放实例避免后台占用 */
async function mountChart() {
    await nextTick()
    if (chart || !chartRef.value) return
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
}

function unmountChart() {
    if (cursorFrame) { cancelAnimationFrame(cursorFrame); cursorFrame = 0 }
    resizeObserver?.disconnect()
    resizeObserver = null
    chart?.dispose()
    chart = null
}

function onMetric(value: string | number | boolean) {
    const metric = String(value) as TrendMetric
    store.setMetric(metric, 'ui')
}

// ==================== 卡片按钮 ====================

function onTogglePin() {
    store.toggleTrendCardPin('ui')
}
function onPause() {
    void store.pause('ui')
}
function onReset() {
    store.reset('ui')
}
function onCollapse() {
    store.collapseTrendCard('ui')
}
function onExpand() {
    store.expandTrendCard('ui')
}

// ==================== 卡片拖动（可选，不遮底栏主图） ====================

function clampCardPosition(left: number, top: number) {
    const layer = layerRef.value
    if (!layer) return { left, top }
    const rect = layer.getBoundingClientRect()
    const maxLeft = Math.max(0, rect.width - CARD_WIDTH)
    const maxTop = Math.max(0, rect.height - CARD_HEIGHT)
    return {
        left: Math.min(maxLeft, Math.max(0, Math.round(left))),
        top: Math.min(maxTop, Math.max(0, Math.round(top))),
    }
}

function onHeaderPointerDown(event: PointerEvent) {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, .el-select, input, .st-actions')) return
    const layer = layerRef.value
    const card = (event.currentTarget as HTMLElement | null)?.closest('.sweep-trend') as HTMLElement | null
    if (!layer || !card) return
    event.preventDefault()
    dragCleanup?.()
    const layerRect = layer.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    const startLeft = cardRect.left - layerRect.left
    const startTop = cardRect.top - layerRect.top
    const startX = event.clientX
    const startY = event.clientY
    document.body.style.userSelect = 'none'
    const onMove = (moveEvent: PointerEvent) => {
        const next = clampCardPosition(
            startLeft + (moveEvent.clientX - startX),
            startTop + (moveEvent.clientY - startY),
        )
        store.setTrendCardPos(next.left, next.top)
    }
    const onUp = () => {
        dragCleanup?.()
    }
    dragCleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        document.body.style.userSelect = ''
        dragCleanup = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
}

/** 视口尺寸变化时把已拖拽卡片夹回 3D 视口内 */
function clampStoredPosition() {
    const pos = store.trendCardPos
    if (pos.left == null || pos.top == null) return
    const next = clampCardPosition(pos.left, pos.top)
    if (next.left !== pos.left || next.top !== pos.top) store.setTrendCardPos(next.left, next.top)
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

watch(showCard, (visible) => {
    if (visible) void mountChart()
    else unmountChart()
}, { immediate: true })

// 卡片/标签挂载后观察 3D 视口尺寸，避免拖拽后的卡片越界遮挡底栏
watch(layerShown, async (shown) => {
    layerObserver?.disconnect()
    layerObserver = null
    if (!shown) return
    await nextTick()
    if (!layerRef.value) return
    layerObserver = new ResizeObserver(() => clampStoredPosition())
    layerObserver.observe(layerRef.value)
})

onMounted(() => {
    window.addEventListener('resize', clampStoredPosition)
})

onUnmounted(() => {
    dragCleanup?.()
    window.removeEventListener('resize', clampStoredPosition)
    layerObserver?.disconnect()
    layerObserver = null
    unmountChart()
})
</script>

<style scoped>
.sweep-trend-layer {
    position: absolute;
    inset: 0;
    z-index: 6;
    overflow: hidden;
    pointer-events: none;
}

/* 浮动卡片：深色半透明 + Element Plus 风格，约 300×180 px */
.sweep-trend {
    position: absolute;
    width: 300px;
    height: 180px;
    max-width: calc(100% - 16px);
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 5px 7px 4px;
    background: rgba(11, 20, 32, .88);
    backdrop-filter: blur(8px);
    border: 1px solid rgba(87, 222, 244, .35);
    border-radius: 6px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, .48), inset 0 1px 0 rgba(255, 255, 255, .04);
    color: #cfe0ef;
    pointer-events: auto;
    user-select: none;
}

.st-head {
    flex: none;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
    cursor: grab;
}
.st-head:active { cursor: grabbing; }
.st-title { display: flex; flex-direction: column; min-width: 0; line-height: 1.05; }
.st-kicker { font: 7px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.st-title b { font-size: 11px; color: #e8f0fa; font-weight: 600; white-space: nowrap; }
.st-actions { flex: none; display: flex; align-items: center; gap: 2px; min-width: 0; }
.st-metric { width: 122px; flex: none; }
.st-metric :deep(.el-select__wrapper) { min-height: 20px; padding: 0 5px; background: #111d2e; box-shadow: 0 0 0 1px #304760 inset; border-radius: 3px; }
.st-metric :deep(.el-select__selected-item) { font-size: 9px; color: #cfe0ef; }
.st-metric :deep(.el-select__caret) { font-size: 10px; }
.st-icon-btn {
    width: 22px !important;
    height: 20px !important;
    min-height: 20px !important;
    padding: 0 !important;
    margin-left: 0 !important;
    border-color: #304760 !important;
    background: #111d2e !important;
    color: #a9bed4 !important;
    border-radius: 3px;
}
.st-icon-btn:hover { border-color: #57def4 !important; color: #e8f0fa !important; }
.st-icon-btn.active { border-color: rgba(244, 196, 107, .7) !important; color: #f4c46b !important; background: rgba(244, 196, 107, .12) !important; }
.st-icon-btn :deep(.el-icon) { font-size: 11px; }

.st-body { position: relative; flex: 1; min-height: 0; min-width: 0; }
.sweep-trend-chart { width: 100%; height: 100%; min-height: 0; }
.st-empty {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 2px; text-align: center; background: rgba(11, 20, 32, .72); color: #7c93ab; font-size: 9px; padding: 4px 8px;
    pointer-events: none;
}
.st-empty b { color: #f4c46b; font: 10px Consolas, monospace; }
.st-empty p { margin: 0; line-height: 1.4; max-width: 220px; font-size: 8px; }
.st-empty.subtle b { color: #a9bed4; }

.st-foot {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    color: #7c93ab;
    font: 8.5px Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
}
.st-current { color: #e8f0fa; overflow: hidden; text-overflow: ellipsis; }
.st-current::before { content: "● "; color: #57def4; }
.st-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 8px; overflow: hidden; }
.st-meta > span { overflow: hidden; text-overflow: ellipsis; }
.st-range { color: #6f8aa6; }

/* 收起后的小标签 */
.sweep-trend-tag {
    position: absolute;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid rgba(87, 222, 244, .4);
    border-radius: 4px;
    background: rgba(11, 20, 32, .88);
    backdrop-filter: blur(8px);
    color: #cfe0ef;
    font-size: 10.5px;
    cursor: pointer;
    pointer-events: auto;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .42);
}
.sweep-trend-tag:hover { border-color: #57def4; color: #e8f0fa; }
.tag-dot { width: 6px; height: 6px; border-radius: 50%; background: #57def4; box-shadow: 0 0 6px rgba(87, 222, 244, .8); }
</style>
