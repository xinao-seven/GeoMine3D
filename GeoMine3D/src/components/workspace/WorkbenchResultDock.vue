<template>
    <section class="analysis-dock workbench-result-dock" :data-module="module">
        <!-- 分析模块：任务页签只在分析模块出现；模型/统计模块没有分析页签 -->
        <header v-if="module === 'analysis'" class="dock-tabs" role="tablist" aria-label="分析任务结果">
            <button v-for="item in TASK_TABS" :key="item.id" type="button" role="tab"
                :class="{ active: task === item.id, off: !tools.isEnabled(item.tool) }"
                :aria-selected="task === item.id" @click="selectTask(item.id)">
                <el-icon><component :is="item.icon" /></el-icon>
                <span>{{ item.label }}</span>
                <i v-if="!tools.isEnabled(item.tool)" class="tool-off-tag">未开启</i>
            </button>
            <span class="dock-spacer"></span>
            <button class="dock-close" title="收起结果区" @click="workspace.toggleBottom">
                <el-icon><ArrowDown /></el-icon>
            </button>
        </header>
        <header v-else class="dock-head-simple">
            <span class="dock-kicker">{{ module === 'model' ? 'SCENE INFO' : 'STATISTICS' }}</span>
            <b>{{ module === 'model' ? '场景可视化信息' : '版本统计' }}</b>
            <span class="dock-spacer"></span>
            <button class="dock-close" title="收起结果区" @click="workspace.toggleBottom">
                <el-icon><ArrowDown /></el-icon>
            </button>
        </header>

        <!-- 模型模块：只显示对象/相机/坐标/场景状态，绝不出现分析结果 -->
        <div v-if="module === 'model'" class="dock-content model-info">
            <div class="info-grid">
                <div class="info-card">
                    <span class="ic-kicker">SELECTED OBJECT</span>
                    <template v-if="selectedObject">
                        <b>{{ selectedObject.name || selectedObject.id }}</b>
                        <small>{{ typeLabel(selectedObject.type) }} · {{ selectedObject.id }}</small>
                    </template>
                    <template v-else>
                        <b>未选择对象</b>
                        <small>在场景或资源树中点击对象查看属性</small>
                    </template>
                </div>
                <div class="info-card">
                    <span class="ic-kicker">CAMERA</span>
                    <b>{{ cameraText }}</b>
                    <small>观察点 {{ cameraTargetText }}</small>
                </div>
                <div class="info-card">
                    <span class="ic-kicker">COORDINATE</span>
                    <b>{{ cursorText }}</b>
                    <small>工程原点 {{ originText }}</small>
                </div>
                <div class="info-card">
                    <span class="ic-kicker">SCENE</span>
                    <b>{{ loadedStrata }} / 8 地层</b>
                    <small>可见 {{ visibleStrata }} · 竖向 {{ verticalScale }}× · 背景{{ backgroundEnabled ? '开' : '关' }} · 网格{{ gridVisible ? '开' : '关' }}</small>
                </div>
            </div>
        </div>

        <!-- 分析模块：只有当前工具开启时才显示结果 -->
        <div v-else-if="module === 'analysis'" class="dock-content"
            :class="{ 'is-section': task === 'section' && toolOn, 'is-empty': !toolOn }">
            <template v-if="!toolOn">
                <div class="result-empty">
                    <span class="re-kicker">ANALYSIS TOOL OFF</span>
                    <b>{{ task === 'none' ? '尚未开启分析工具' : `「${taskLabel}」未开启` }}</b>
                    <p v-if="task === 'none'">在左列选择分析工具并打开开关；只有开启后底部才显示对应结果。</p>
                    <p v-else>开启后才会初始化资源并请求分析数据，关闭时释放该工具状态。</p>
                    <el-button v-if="task !== 'none'" type="primary" size="small"
                        :loading="enabling" @click="enableCurrent">开启{{ taskLabel }}</el-button>
                </div>
            </template>

            <template v-else>
                <SectionProfileChart v-if="task === 'section'" class="result-fill" />
                <VirtualBoreholePanel v-else-if="task === 'virtual'" class="result-fill" />
                <div v-else-if="task === 'clip'" class="clip-result">
                    <div class="clip-kv">
                        <div class="res-card"><span>活动轴</span><b>{{ clipAxisLabel }}</b></div>
                        <div class="res-card"><span>剖切位置</span><b>{{ clipPositionLabel }}</b></div>
                        <div class="res-card"><span>保留侧</span><b>{{ clipKeepLabel }}</b></div>
                        <div class="res-card"><span>封口</span><b>{{ capText }}</b></div>
                    </div>
                    <div class="axis-map">
                        <div class="am-head">工程轴</div><div class="am-head">场景轴</div><div class="am-head">说明</div>
                        <div class="am-key">X</div><div class="am-val">X</div><div>东西向 · 里程增大</div>
                        <div class="am-key">Y</div><div class="am-val">−Z</div><div>南北向 · 右手系转换</div>
                        <div class="am-key">Z</div><div class="am-val">Y</div><div>真实高程 · 竖向 {{ verticalScale }}×</div>
                    </div>
                    <div class="res-card clip-note">
                        <div class="kv-row"><span>提示</span><b>{{ clipHint }}</b></div>
                        <div class="kv-row"><span>封口统计</span><b>{{ capStatsText }}</b></div>
                    </div>
                </div>
                <div v-else-if="task === 'records'" class="measure-result">
                    <div class="res-card measure-table-card">
                        <div class="res-card-head"><b>测量记录</b><span>{{ measurements.length }} 条 · 工程距离</span></div>
                        <table v-if="measurements.length" class="measure-table">
                            <thead><tr><th>编号</th><th>P1（X / Y / Z）</th><th>P2（X / Y / Z）</th><th>距离</th><th></th></tr></thead>
                            <tbody>
                                <tr v-for="(item, index) in measurements" :key="item.id">
                                    <td><b>{{ String(index + 1).padStart(2, '0') }}</b></td>
                                    <td>{{ formatEngineering(item.startEngineering ?? item.start) }}</td>
                                    <td>{{ formatEngineering(item.endEngineering ?? item.end) }}</td>
                                    <td><b>{{ distanceText(item) }}</b></td>
                                    <td><button type="button" title="删除" @click="removeMeasurement(item.id)">×</button></td>
                                </tr>
                            </tbody>
                        </table>
                        <div v-else class="measure-empty">记录已清空；在右侧开始两点拾取。</div>
                        <div class="measure-actions">
                            <el-button size="small" :disabled="!measurements.length" @click="clearMeasurements">清空记录</el-button>
                            <span>关闭工具后记录保留到切项目/版本；显示倍率 {{ verticalScale }}× 不参与距离计算</span>
                        </div>
                    </div>
                </div>
                <SettlementProfilePanel v-else-if="task === 'settlement'" class="result-fill" />
            </template>
        </div>

        <!-- 统计模块：P6 接入 Java 同版本 4 KPI + 2 直方图 -->
        <div v-else class="dock-content stats-dock">
            <StatisticsPanel class="result-fill" />
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 底部结果区（V2 · P5-1）。
 *
 * 三模块职责分离：
 * - 模型：只放对象信息/相机/坐标/场景状态，不出现任何分析页签或分析结果；
 * - 分析：页签固定在顶部，但只有对应工具开启时才渲染结果，关闭即显示占位；
 * - 统计：4 个地质 KPI + 层厚/孔口高程直方图（P6，读 Java 同版本快照）。
 *
 * 保留 `.analysis-dock` / `.dock-tabs` 兼容类名（P1 / F1 / F3 脚本按这些类名进入勘探线剖面）。
 */
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import SectionProfileChart from '@/components/workspace/SectionProfileChart.vue'
import VirtualBoreholePanel from '@/components/workspace/VirtualBoreholePanel.vue'
import SettlementProfilePanel from '@/components/workspace/SettlementProfilePanel.vue'
import StatisticsPanel from '@/components/workspace/StatisticsPanel.vue'
import { useSceneStore, useWorkspaceStore } from '@/stores'
import { useAnalysisToolStore, type AnalysisToolId } from '@/stores/analysisToolStore'
import type { WorkspaceDock, WorkspaceModule } from '@/stores/workspaceStore'
import { useSectionStore } from '@/stores/sectionStore'
import type { MeasurementRecord } from '@/types'

const props = defineProps<{ module: WorkspaceModule }>()
const workspace = useWorkspaceStore()
const sceneStore = useSceneStore()
const sectionStore = useSectionStore()
const tools = useAnalysisToolStore()
const { activeDock, cursorCoordinate } = storeToRefs(workspace)
const {
    measurements, stratumLayers, verticalScale, toolState, clipRange, clipCapStats, clipCapEnabled,
    selectedObject, cameraInfo, coordinateOrigin,
} = storeToRefs(sceneStore)
const { backgroundEnabled, gridVisible } = storeToRefs(sceneStore)

const task = computed(() => activeDock.value)
const toolOn = computed(() => task.value !== 'none' && isToolTask(task.value) && tools.isEnabled(task.value))
const enabling = ref(false)

const TASK_TABS: Array<{ id: WorkspaceDock; tool: AnalysisToolId; label: string; icon: string }> = [
    { id: 'section', tool: 'section', label: '勘探线剖面', icon: 'DataLine' },
    { id: 'virtual', tool: 'virtual', label: '虚拟钻孔', icon: 'Coin' },
    { id: 'clip', tool: 'clip', label: '实时三轴剖切', icon: 'Scissor' },
    { id: 'records', tool: 'records', label: '测距记录', icon: 'List' },
    { id: 'settlement', tool: 'settlement', label: '沉陷对比', icon: 'TrendCharts' },
]

const TASK_LABELS: Partial<Record<WorkspaceDock, string>> = Object.fromEntries(
    TASK_TABS.map(item => [item.id, item.label.replace('记录', '')])) as Partial<Record<WorkspaceDock, string>>
const taskLabel = computed(() => TASK_LABELS[task.value] ?? '分析工具')

function isToolTask(value: WorkspaceDock): value is AnalysisToolId {
    return ['section', 'virtual', 'clip', 'records', 'settlement'].includes(value)
}

// ==================== 模型模块：可视化信息 ====================
const loadedStrata = computed(() =>
    Object.entries(sceneStore.modelLoadStatus).filter(([key, value]) => key.startsWith('stratum:') && value.loaded).length)
const visibleStrata = computed(() => stratumLayers.value.filter(item => item.visible).length)
const cameraText = computed(() => {
    const info = cameraInfo.value
    if (!info) return '相机未就绪'
    return info.position.map(value => value.toFixed(1)).join(' / ')
})
const cameraTargetText = computed(() => {
    const info = cameraInfo.value
    return info ? info.target.map(value => value.toFixed(1)).join(' / ') : '—'
})
const cursorText = computed(() => {
    const c = cursorCoordinate.value
    if (!c) return 'X —  Y —  Z —'
    const zText = c.z === null ? '—' : c.z.toFixed(2)
    return `X ${c.x.toFixed(2)}  Y ${c.y.toFixed(2)}  Z ${zText}`
})
const originText = computed(() => {
    const origin = coordinateOrigin.value
    if (!origin) return '本地坐标（无工程原点）'
    return `${origin.x.toFixed(1)}, ${origin.y.toFixed(1)}, ${origin.z.toFixed(1)}`
})
const typeLabelMap: Record<string, string> = {
    stratum: '地层', borehole: '钻孔', workingface: '工作面', roadway: '巷道',
}
function typeLabel(type: string) {
    return typeLabelMap[type] ?? type
}

// ==================== 分析工具结果 ====================
const clipWorldAxisLabel = computed(() => ({ x: 'X', y: 'Z', z: 'Y' }[toolState.value.clipAxis]))
const clipAxisLabel = computed(() => `${clipWorldAxisLabel.value} 轴（工程）`)
const clipPositionLabel = computed(() => {
    const origin = sceneStore.coordinateOrigin
    if (!origin) return toolState.value.clipHeight.toFixed(2)
    if (toolState.value.clipAxis === 'x') return (origin.x + toolState.value.clipHeight).toFixed(3)
    if (toolState.value.clipAxis === 'y') return (origin.z + toolState.value.clipHeight / (verticalScale.value || 1)).toFixed(2)
    return (origin.y - toolState.value.clipHeight).toFixed(3)
})
const clipKeepLabel = computed(() => {
    const lower = toolState.value.clipKeepLower
    if (toolState.value.clipAxis === 'z') return lower ? '正向 ≥' : '负向 ≤'
    return lower ? '负向 ≤' : '正向 ≥'
})
const capText = computed(() => (!clipCapEnabled.value ? '关闭' : (clipCapStats.value?.triangleCount ? '已生成' : '待相交')))
const capStatsText = computed(() => clipCapStats.value
    ? `${clipCapStats.value.layerCount} 层 / ${clipCapStats.value.loopCount} 环 / ${clipCapStats.value.triangleCount} 三角`
    : '未生成')
const clipHint = computed(() => (toolState.value.clipEnabled
    ? `拖动滑块实时裁切；范围 ${clipRange.value.min.toFixed(1)} ~ ${clipRange.value.max.toFixed(1)}（场景单位）`
    : '在右侧开启「启用剖切平面」'))

const emit = defineEmits<{ (event: 'select-task', id: WorkspaceDock): void }>()

function selectTask(id: WorkspaceDock) {
    emit('select-task', id)
}

async function enableCurrent() {
    if (!isToolTask(task.value)) return
    enabling.value = true
    try {
        await tools.enable(task.value)
    } finally {
        enabling.value = false
    }
}

function removeMeasurement(id: string) {
    sceneStore.requestRemoveMeasurement(id)
}
function clearMeasurements() {
    sceneStore.requestClearMeasurements()
}
function distanceText(record: MeasurementRecord) {
    return typeof record.engineeringDistance === 'number'
        ? `${record.engineeringDistance.toFixed(2)} m`
        : `${record.distance.toFixed(2)} m`
}
function formatEngineering(point: { x: number; y: number; z?: number }) {
    const z = typeof point.z === 'number' ? point.z.toFixed(2) : '—'
    return `${point.x.toFixed(3)} / ${point.y.toFixed(3)} / ${z}`
}
</script>

<style scoped>
.analysis-dock { height: 100%; display: flex; flex-direction: column; min-height: 0; background: #0d1726; }
.dock-tabs { height: 36px; flex: none; display: flex; align-items: stretch; border-bottom: 1px solid #1e3149; background: #0a111d; padding-left: 4px; }
.dock-tabs button { height: 36px; padding: 0 12px; border: 0; border-right: 1px solid #16263a; background: transparent; color: #7c93ab; display: flex; align-items: center; gap: 7px; font-size: 11px; cursor: pointer; }
.dock-tabs button:hover { color: #cfe0ef; }
.dock-tabs button.active { color: #57def4; background: rgba(87, 222, 244, .08); box-shadow: inset 0 2px #57def4; }
.dock-tabs button.off { color: #5b7188; }
.tool-off-tag { font-style: normal; font-size: 8px; padding: 1px 4px; border: 1px solid #304760; border-radius: 8px; color: #6f8aa6; }
.dock-spacer { flex: 1; }
.dock-close { border: 0; background: transparent; color: #7c93ab; cursor: pointer; padding: 0 12px; }
.dock-close:hover { color: #e8f0fa; }
.dock-head-simple { height: 36px; flex: none; display: flex; align-items: center; gap: 10px; padding: 0 12px; border-bottom: 1px solid #1e3149; background: #0a111d; }
.dock-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.dock-head-simple b { font-size: 11px; font-weight: 500; color: #cfe0ef; }
.dock-content { flex: 1; min-height: 0; display: flex; padding: 10px 12px; gap: 10px; overflow: hidden; }
.dock-content.is-section { padding: 0; }
.dock-content.is-empty { padding: 0; }
.dock-content.stats-dock { padding: 0; }
.result-fill { flex: 1; min-width: 0; min-height: 0; }

/* 模型底栏：可视化信息 */
.info-grid { flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; min-height: 0; }
.info-card { padding: 12px 13px; background: #111d2e; border-left: 2px solid #57def4; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.ic-kicker { color: #6f8aa6; font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; }
.info-card b { color: #e8f0fa; font: 15px Bahnschrift, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.info-card small { color: #7c93ab; font-size: 9px; line-height: 1.5; }

/* 分析工具未开启占位 */
.result-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; text-align: center; color: #7c93ab; }
.re-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.result-empty b { color: #e8f0fa; font-size: 14px; font-weight: 600; }
.result-empty p { max-width: 520px; font-size: 10px; line-height: 1.7; }

.clip-result { flex: 1; min-width: 0; display: grid; grid-template-columns: 280px minmax(0, 1fr) 280px; gap: 10px; }
.clip-kv { display: flex; flex-direction: column; gap: 7px; }
.res-card { padding: 8px 10px; background: #111d2e; border-left: 2px solid #57def4; }
.res-card > span { color: #7c93ab; font-size: 9px; }
.res-card > b { display: block; margin-top: 3px; color: #e8f0fa; font-size: 12px; font-weight: 500; }
.axis-map { display: grid; grid-template-columns: 70px 70px 1fr; align-content: start; gap: 1px; background: #1e3149; border: 1px solid #1e3149; }
.axis-map > div { background: #111d2e; padding: 6px 8px; font-size: 10px; color: #a9bed4; }
.axis-map .am-head { color: #6f8aa6; font-size: 9px; letter-spacing: .08em; }
.axis-map .am-key { color: #57def4; font: 10px Consolas, monospace; }
.axis-map .am-val { color: #f4c46b; font: 10px Consolas, monospace; }
.clip-note { display: flex; flex-direction: column; gap: 4px; }
.kv-row { display: flex; justify-content: space-between; gap: 8px; font-size: 10px; }
.kv-row span { color: #7c93ab; }
.kv-row b { color: #cfe0ef; font-weight: 500; text-align: right; }
.measure-result { flex: 1; min-width: 0; display: flex; }
.measure-table-card { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.res-card-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 7px; }
.res-card-head b { font-size: 11px; color: #cfe0ef; }
.res-card-head span { color: #6f8aa6; font-size: 9px; }
.measure-table { width: 100%; border-collapse: collapse; font-size: 10px; }
.measure-table th { text-align: left; padding: 5px 6px; color: #6f8aa6; font-weight: 500; border-bottom: 1px solid #1e3149; }
.measure-table td { padding: 5px 6px; color: #a9bed4; border-bottom: 1px solid #16263a; font-family: Consolas, monospace; }
.measure-table td b { color: #ffc85e; font-weight: 500; }
.measure-table td button { width: 18px; height: 18px; border: 1px solid #304760; background: transparent; color: #8fa6bd; cursor: pointer; }
.measure-empty { flex: 1; display: grid; place-items: center; color: #6f8aa6; font-size: 11px; border: 1px dashed #304760; }
.measure-actions { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.measure-actions span { color: #6f8aa6; font-size: 9px; }
</style>
