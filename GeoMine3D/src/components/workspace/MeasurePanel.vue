<template>
    <section class="tool-panel measure-panel">
        <header class="tp-head">
            <div>
                <span class="tp-kicker">ANALYSIS / MEASURE</span>
                <h2>测距</h2>
            </div>
            <span class="tp-pill" :class="{ on: toolState.measureEnabled }">
                {{ toolState.measureEnabled ? '拾取中' : '未启用' }}
            </span>
        </header>

        <div class="tp-body">
            <div class="tp-section">
                <el-button :type="toolState.measureEnabled ? 'warning' : 'primary'" class="wide"
                    @click="togglePick">
                    {{ toolState.measureEnabled ? '结束拾取' : '开始两点拾取' }}
                </el-button>
                <p class="tp-hint">在场景中依次点击 P1、P2。按 Esc 取消尚未完成的拾取，已完成记录不受影响。</p>
            </div>

            <div class="tp-section">
                <div class="tp-label">当前测量</div>
                <div v-if="last" class="current-card">
                    <div class="point-row"><b>P1</b><span>{{ formatPoint(last.startEngineering ?? last.start) }}</span></div>
                    <div class="point-row"><b>P2</b><span>{{ formatPoint(last.endEngineering ?? last.end) }}</span></div>
                    <div class="distance-row">
                        <span>工程距离</span>
                        <b>{{ distanceText(last) }}</b>
                    </div>
                    <div class="meta-row">
                        <span>基准 {{ basisLabel(last.basisSource) }}</span>
                        <span>显示 {{ verticalScale }}×（不参与计算）</span>
                    </div>
                </div>
                <div v-else class="empty-card">
                    {{ toolState.measureEnabled ? '等待拾取 P1…' : '尚无测量记录' }}
                </div>
            </div>

            <div class="tp-section">
                <div class="tp-label">记录（{{ measurements.length }}）</div>
                <div class="record-list">
                    <div v-for="(item, index) in measurements" :key="item.id" class="record-row"
                        :class="{ selected: measurementHighlightedId === item.id }"
                        :data-record-id="item.id" data-testid="measure-panel-record"
                        @click="toggleHighlight(item.id)">
                        <span class="record-no">{{ String(index + 1).padStart(2, '0') }}</span>
                        <span class="record-distance">{{ distanceText(item) }}</span>
                        <button type="button" title="删除该记录" @click.stop="remove(item.id)">×</button>
                    </div>
                    <div v-if="!measurements.length" class="record-empty">记录已清空</div>
                </div>
                <p class="tp-hint">点记录高亮三维线段，删除时列表与三维线段同步移除；未完成拾取仅预览，Esc 取消。</p>
                <div class="tp-actions">
                    <el-button :disabled="!measurements.length" @click="clearAll">清空记录</el-button>
                </div>
            </div>

            <p class="tp-note">
                工程距离由两端点工程坐标独立计算；调整竖向显示倍率后同一点的距离保持不变。
            </p>
        </div>
    </section>
</template>

<script setup lang="ts">
/** 测距面板（V2 · P2）：复用 MeasureTool 的两点拾取与 sceneStore 记录。 */
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useSceneStore } from '@/stores'
import type { MeasurementRecord } from '@/types'

const sceneStore = useSceneStore()
const { toolState, measurements, verticalScale, measurementHighlightedId } = storeToRefs(sceneStore)

const last = computed<MeasurementRecord | null>(() => measurements.value[measurements.value.length - 1] ?? null)

function togglePick() {
    sceneStore.activateTool(toolState.value.measureEnabled ? null : 'measure')
}

function remove(id: string) {
    sceneStore.requestRemoveMeasurement(id)
}

function toggleHighlight(id: string) {
    sceneStore.setMeasurementHighlighted(measurementHighlightedId.value === id ? null : id)
}

function clearAll() {
    sceneStore.setMeasurementHighlighted(null)
    sceneStore.requestClearMeasurements()
}

function distanceText(record: MeasurementRecord) {
    // 优先工程距离；没有工程基准时退回场景显示距离并明确标注。
    if (typeof record.engineeringDistance === 'number') return `${record.engineeringDistance.toFixed(2)} m`
    return `${record.distance.toFixed(2)} m（场景）`
}

function basisLabel(source: MeasurementRecord['basisSource']) {
    switch (source) {
        case 'project': return '项目原点'
        case 'java': return '版本原点'
        case 'fixture': return '本地基准'
        default: return '场景局部坐标'
    }
}

function formatPoint(point: { x: number; y: number; z?: number }) {
    const z = typeof point.z === 'number' ? point.z.toFixed(2) : '—'
    return `X ${point.x.toFixed(3)} · Y ${point.y.toFixed(3)} · Z ${z}`
}
</script>

<style scoped>
.tool-panel { height: 100%; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; }
.tp-head { display: flex; align-items: flex-start; justify-content: space-between; padding: 14px 14px 10px; border-bottom: 1px solid #1e3149; }
.tp-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.tp-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.tp-pill { padding: 2px 7px; border: 1px solid #304760; border-radius: 10px; color: #7c93ab; font-size: 10px; }
.tp-pill.on { color: #f4c46b; border-color: rgba(244, 196, 107, .5); }
.tp-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 18px; }
.tp-section { padding: 10px 0 12px; border-bottom: 1px dashed #1e3149; }
.tp-label { font: 10px Bahnschrift, sans-serif; letter-spacing: .1em; color: #7c93ab; margin-bottom: 8px; text-transform: uppercase; }
.wide { width: 100%; }
.tp-hint { margin-top: 8px; color: #6f8aa6; font-size: 10px; line-height: 1.55; }
.current-card { padding: 9px 10px; background: #111d2e; border-left: 2px solid #ffa733; }
.point-row { display: flex; gap: 8px; font-size: 10px; padding: 2px 0; }
.point-row b { color: #ffa733; font-weight: 600; }
.point-row span { color: #cfe0ef; font-family: Consolas, monospace; font-size: 9.5px; }
.distance-row { display: flex; align-items: baseline; justify-content: space-between; margin-top: 7px; padding-top: 6px; border-top: 1px solid #1e3149; }
.distance-row span { color: #7c93ab; font-size: 10px; }
.distance-row b { color: #ffe9c4; font: 16px Bahnschrift, sans-serif; font-variant-numeric: tabular-nums; }
.meta-row { display: flex; justify-content: space-between; margin-top: 5px; color: #6f8aa6; font-size: 9px; }
.empty-card { padding: 12px; border: 1px dashed #304760; color: #6f8aa6; font-size: 10.5px; text-align: center; }
.record-list { display: flex; flex-direction: column; }
.record-row { display: flex; align-items: center; gap: 8px; padding: 6px 2px; border-bottom: 1px solid #16263a; cursor: pointer; }
.record-row:hover { background: #16263a; }
.record-row.selected { background: rgba(87, 222, 244, .12); box-shadow: inset 2px 0 0 #57def4; }
.record-no { color: #6f8aa6; font: 9px Bahnschrift, sans-serif; }
.record-distance { flex: 1; color: #e8f0fa; font-size: 11px; font-variant-numeric: tabular-nums; }
.record-row button { width: 20px; height: 20px; border: 1px solid #304760; background: transparent; color: #8fa6bd; cursor: pointer; }
.record-row button:hover { color: #ff9f6e; border-color: #6b423a; }
.record-empty { padding: 12px 2px; color: #6f8aa6; font-size: 10px; }
.tp-actions { margin-top: 10px; }
.tp-actions .el-button { width: 100%; }
.tp-note { margin-top: 12px; color: #6f8aa6; font-size: 9.5px; line-height: 1.6; }
</style>
