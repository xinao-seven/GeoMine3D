<template>
    <section class="analysis-dock workbench-result-dock">
        <header class="dock-tabs" role="tablist" aria-label="分析任务结果">
            <button v-for="item in TASK_TABS" :key="item.id" type="button" role="tab"
                :class="{ active: module === 'analysis' && task === item.id, pending: item.pending }"
                :aria-selected="module === 'analysis' && task === item.id" @click="selectTask(item.id)">
                <el-icon><component :is="item.icon" /></el-icon>
                <span>{{ item.label }}</span>
                <i v-if="item.pending" class="pending-tag">{{ item.pending }}</i>
            </button>
            <span class="dock-spacer"></span>
            <button class="dock-close" title="收起结果区" @click="workspace.toggleBottom">
                <el-icon><ArrowDown /></el-icon>
            </button>
        </header>

        <div class="dock-content" :class="{ 'is-section': module === 'analysis' && task === 'section' }">
            <!-- 模型模块：真实场景状态（已加载对象/测量/走廊），不编造统计数字 -->
            <template v-if="module === 'model'">
                <div class="overview-grid">
                    <div class="ov-card"><span>已加载地层</span><b>{{ loadedStrata }}</b><small>正式版本默认 8 个对象</small></div>
                    <div class="ov-card"><span>可见地层</span><b>{{ visibleStrata }}</b><small>与资源树眼睛按钮同步</small></div>
                    <div class="ov-card"><span>测距记录</span><b>{{ measurements.length }}</b><small>{{ measurements.length ? '工程距离' : '尚未绘制' }}</small></div>
                    <div class="ov-card"><span>剖面走廊</span><b>{{ corridorText }}</b><small>Java 同版本快照</small></div>
                    <div class="ov-note">
                        <b>加载状态</b>
                        <div v-for="row in loadRows" :key="row.label" class="load-row">
                            <span>{{ row.label }}</span>
                            <span class="bar"><i :style="{ width: row.percent }"></i></span>
                            <b>{{ row.text }}</b>
                        </div>
                    </div>
                </div>
            </template>

            <!-- 分析模块：按任务渲染结果 -->
            <template v-else-if="module === 'analysis'">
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
                            <span>Esc 取消未完成拾取；显示倍率 {{ verticalScale }}× 不参与距离计算</span>
                        </div>
                    </div>
                </div>
                <SettlementProfilePanel v-else-if="task === 'settlement'" class="result-fill" />
            </template>

            <!-- 统计模块：P6 前只显示能力状态 -->
            <template v-else>
                <CapabilityPanel kind="statistics" />
            </template>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 底部结果区（V2 · P2）。
 *
 * 保留 `.analysis-dock` / `.dock-tabs` 兼容类名（P1 / F1 / F3 验收脚本按这些
 * 类名进入勘探线剖面）。内容按任务切换：模型概览、剖面、虚拟孔、剖切、测距、统计状态。
 */
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import SectionProfileChart from '@/components/workspace/SectionProfileChart.vue'
import VirtualBoreholePanel from '@/components/workspace/VirtualBoreholePanel.vue'
import SettlementProfilePanel from '@/components/workspace/SettlementProfilePanel.vue'
import CapabilityPanel from '@/components/workspace/CapabilityPanel.vue'
import { useSceneStore, useWorkspaceStore } from '@/stores'
import type { WorkspaceDock, WorkspaceModule } from '@/stores/workspaceStore'
import { useSectionStore } from '@/stores/sectionStore'
import type { MeasurementRecord } from '@/types'

const props = defineProps<{ module: WorkspaceModule }>()
const workspace = useWorkspaceStore()
const sceneStore = useSceneStore()
const sectionStore = useSectionStore()
const { activeDock } = storeToRefs(workspace)
const { measurements, stratumLayers, verticalScale, toolState, modelLoadStatus, clipRange, clipCapStats, clipCapEnabled } = storeToRefs(sceneStore)

const task = computed(() => activeDock.value)

const TASK_TABS: Array<{ id: WorkspaceDock; label: string; icon: string; pending?: string }> = [
    { id: 'section', label: '勘探线剖面', icon: 'DataLine' },
    { id: 'virtual', label: '虚拟钻孔', icon: 'Coin' },
    { id: 'clip', label: '实时三轴剖切', icon: 'Scissor' },
    { id: 'records', label: '测距记录', icon: 'List' },
    { id: 'settlement', label: '沉陷对比', icon: 'TrendCharts' },
]

const loadedStrata = computed(() =>
    Object.entries(modelLoadStatus.value).filter(([key, value]) => key.startsWith('stratum:') && value.loaded).length)
const visibleStrata = computed(() => stratumLayers.value.filter(item => item.visible).length)
const corridorText = computed(() => sectionStore.corridor
    ? `${sectionStore.corridor.holeCount} / ${sectionStore.corridor.segmentCount}`
    : '—')
const loadRows = computed(() => {
    const loaded = loadedStrata.value
    const loading = Object.entries(modelLoadStatus.value)
        .filter(([key, value]) => key.startsWith('stratum:') && value.loading).length
    return [
        { label: '地层模型', percent: `${Math.min(100, (loaded / 8) * 100)}%`, text: loading ? `加载中 ${loaded}/8` : `${loaded} / 8` },
        { label: '测距', percent: measurements.value.length ? '100%' : '0%', text: `${measurements.value.length} 条` },
        { label: '剖面', percent: sectionStore.result ? '100%' : '0%', text: sectionStore.result ? '已计算' : '未计算' },
        { label: '虚拟孔', percent: sectionStore.corridor ? '100%' : '0%', text: sectionStore.corridor ? '可取样' : '待剖面' },
    ]
})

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
    // 工程 Y（场景 −Z）的保留侧与场景低侧相反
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
    // 任务切换由父级页面统一处理（保证互斥与 URL 同步）；这里只发出事件。
    emit('select-task', id)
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
.dock-tabs button.pending { color: #8a7a5a; }
.pending-tag { font-style: normal; font-size: 8px; padding: 1px 4px; border: 1px solid #6b5a38; border-radius: 8px; color: #f4c46b; }
.dock-spacer { flex: 1; }
.dock-close { border: 0; background: transparent; color: #7c93ab; cursor: pointer; padding: 0 12px; }
.dock-close:hover { color: #e8f0fa; }
.result-title-row { height: 36px; flex: none; display: flex; align-items: center; gap: 10px; padding: 0 12px; border-bottom: 1px solid #1e3149; background: #0a111d; }
.result-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.result-title-row b { font-size: 11px; font-weight: 500; color: #cfe0ef; }
.dock-content { flex: 1; min-height: 0; display: flex; padding: 10px 12px; gap: 10px; overflow: hidden; }
.dock-content.is-section { padding: 0; }
.result-fill { flex: 1; min-width: 0; min-height: 0; }
.overview-grid { flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; min-height: 0; }
.ov-card { padding: 12px 13px; background: #111d2e; border-left: 2px solid #57def4; display: flex; flex-direction: column; gap: 4px; }
.ov-card span { color: #7c93ab; font: 9px Bahnschrift, sans-serif; letter-spacing: .1em; text-transform: uppercase; }
.ov-card b { color: #e8f0fa; font: 24px Bahnschrift, sans-serif; }
.ov-card small { color: #6f8aa6; font-size: 9px; }
.ov-note { grid-column: 1 / -1; padding: 10px 12px; background: #111d2e; border-left: 2px solid #304760; }
.ov-note > b { display: block; margin-bottom: 7px; font-size: 10px; color: #7c93ab; }
.load-row { display: grid; grid-template-columns: 76px minmax(0, 1fr) 90px; align-items: center; gap: 10px; padding: 3px 0; color: #8fa6bd; font-size: 10px; }
.load-row .bar { height: 4px; background: #16263a; overflow: hidden; }
.load-row .bar i { display: block; height: 100%; background: linear-gradient(90deg, #2ec9e6, #57def4); }
.load-row b { text-align: right; color: #cfe0ef; font-weight: 500; }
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
