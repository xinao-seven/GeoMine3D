<template>
    <section class="tool-panel clip-panel">
        <header class="tp-head">
            <div>
                <span class="tp-kicker">ANALYSIS / CLIP</span>
                <h2>实时三轴剖切</h2>
            </div>
            <span class="tp-pill" :class="{ on: toolState.clipEnabled }">{{ toolState.clipEnabled ? '已启用' : '未启用' }}</span>
        </header>

        <div class="tp-body">
            <div class="tp-section">
                <div class="tp-label">活动平面</div>
                <div class="axis-tabs" role="tablist" aria-label="剖切轴">
                    <button v-for="axis in ENG_AXES" :key="axis" type="button" role="tab"
                        :aria-selected="engAxis === axis" :class="{ on: engAxis === axis }"
                        @click="selectAxis(axis)">{{ axis.toUpperCase() }} 轴</button>
                </div>
                <p class="axis-mapping">
                    工程 X → 场景 X · 工程 Y → 场景 −Z · 工程 Z → 场景 Y<br />
                    当前：{{ mappingText }}
                </p>
            </div>

            <div class="tp-section">
                <div class="tp-label-row">
                    <span>剖切位置（工程坐标）</span>
                    <el-input-number v-model="positionInput" :min="range.min" :max="range.max" :step="step"
                        :precision="precision" size="small" controls-position="right" aria-label="剖切位置"
                        @change="applyPositionInput" />
                </div>
                <el-slider :model-value="positionValue" :min="range.min" :max="range.max" :step="step"
                    :show-tooltip="false" aria-label="剖切位置滑块" @update:model-value="onSlider" />
                <div class="range-line">
                    <span>{{ formatValue(range.min) }}</span>
                    <b>{{ formatValue(positionValue) }}</b>
                    <span>{{ formatValue(range.max) }}</span>
                </div>
            </div>

            <div class="tp-section">
                <div class="tp-label">保留侧</div>
                <el-radio-group :model-value="keepSide" size="small" @change="setKeepSide">
                    <el-radio-button value="positive">正向 ≥</el-radio-button>
                    <el-radio-button value="negative">负向 ≤</el-radio-button>
                </el-radio-group>
                <p class="tp-hint">工程 Y 轴的世界法向为 −Z，保留侧已按右手系翻转。</p>
            </div>

            <div class="tp-section switch-stack">
                <label class="switch-row">
                    <span><b>启用剖切平面</b><small>与勘探线 3D 填充面互斥</small></span>
                    <el-switch :model-value="toolState.clipEnabled" aria-label="启用剖切平面"
                        @update:model-value="setEnabled" />
                </label>
                <label class="switch-row">
                    <span><b>封口显示</b><small>在剖切平面处实时三角化</small></span>
                    <el-switch :model-value="sceneStore.clipCapEnabled" aria-label="封口显示"
                        @update:model-value="setCapEnabled" />
                </label>
            </div>

            <div class="tp-section cap-stats">
                <div class="tp-label">封口状态</div>
                <div class="stat-grid">
                    <div><span>层数</span><b>{{ statText('layerCount') }}</b></div>
                    <div><span>环数</span><b>{{ statText('loopCount') }}</b></div>
                    <div><span>三角形</span><b>{{ statText('triangleCount') }}</b></div>
                </div>
                <p class="tp-hint" :class="{ warn: !sceneStore.clipCapEnabled || building }">
                    {{ capHint }}
                </p>
                <p class="tp-hint" data-testid="clip-target-applied">
                    目标 {{ formatValue(sweepCurrentOrTarget) }} · 已算
                    {{ sceneStore.clipApplied ? formatValue(sceneStore.clipApplied.engPosition) : '—' }}
                    <template v-if="building"> · 构建中…</template>
                </p>
            </div>

            <div class="tp-section sweep-section">
                <div class="tp-label">扫掠动画</div>
                <div class="sweep-grid">
                    <label>起始 / m
                        <el-input-number :model-value="sweepStartEng" size="small" controls-position="right"
                            :disabled="sweep.target !== 'clip'" :step="sweepStepEng || 1"
                            @change="(v: number | undefined) => onSweepNumber('start', v)" />
                    </label>
                    <label>结束 / m
                        <el-input-number :model-value="sweepEndEng" size="small" controls-position="right"
                            :disabled="sweep.target !== 'clip'" :step="sweepStepEng || 1"
                            @change="(v: number | undefined) => onSweepNumber('end', v)" />
                    </label>
                    <label>步长 / m
                        <el-input-number :model-value="sweepStepEng" size="small" controls-position="right"
                            :min="0.01" :disabled="sweep.target !== 'clip'"
                            @change="(v: number | undefined) => onSweepNumber('step', v)" />
                    </label>
                </div>
                <div class="sweep-row">
                    <el-button size="small" type="primary" plain data-testid="clip-sweep-play"
                        :disabled="sweep.target !== 'clip' || !toolState.clipEnabled"
                        @click="toggleSweep">{{ sweep.playing ? '暂停' : '播放扫掠' }}</el-button>
                    <el-button size="small" data-testid="clip-sweep-reset"
                        :disabled="sweep.target !== 'clip'"
                        @click="animationStore.requestReset()">复位</el-button>
                    <el-button size="small" data-testid="clip-export-frames" :loading="exportingFrames"
                        :disabled="sweep.target !== 'clip' || !toolState.clipEnabled"
                        @click="exportSweepFrames">导出帧序列</el-button>
                    <span class="sweep-pos">当前位置 <b>{{ formatValue(sweepCurrentEng) }}</b></span>
                </div>
                <p class="tp-hint">起始/结束/步长按当前工程轴坐标；播放时沿轴连续平移裁剪平面并节流重建封口。</p>
            </div>

            <div class="tp-actions">
                <el-button @click="reset">重置</el-button>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 三轴剖切面板（V2 · P2）。
 *
 * 与引擎的契约：
 * - UI 轴是「工程轴」：X=东向、Y=北向、Z=高程；
 * - ClipTool 轴是场景轴：工程 X→x、工程 Y→−z、工程 Z→y；
 * - 滑块/输入统一用工程坐标，内部换算到世界位置写入 `sceneStore.clipHeight`；
 * - 保留侧按工程方向表达，工程 Y 需要翻转（−Z 法向）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { storeToRefs } from 'pinia'
import { useSceneStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'
import { useAnimationStore } from '@/stores/animationStore'

type EngAxis = 'x' | 'y' | 'z'
const ENG_AXES: EngAxis[] = ['x', 'y', 'z']
/** 工程轴 → ClipTool 场景轴 */
const WORLD_AXIS: Record<EngAxis, 'x' | 'y' | 'z'> = { x: 'x', y: 'z', z: 'y' }

const sceneStore = useSceneStore()
const sectionStore = useSectionStore()
const animationStore = useAnimationStore()
const exportingFrames = ref(false)
async function exportSweepFrames() {
    if (exportingFrames.value) return
    exportingFrames.value = true
    try {
        const result = await animationStore.exportFrames({ mode: 'sweep', maxFrames: 8 }) as any
        if (result?.supported) ElMessage.success(`已导出 ${result.frameCount} 帧 PNG + manifest`)
        else ElMessage.warning(result?.error || '当前无法导出帧序列')
    } catch (err) {
        ElMessage.error(err instanceof Error ? err.message : String(err))
    } finally {
        exportingFrames.value = false
    }
}
const sweep = computed(() => animationStore.sweep)
const { toolState, clipRange, verticalScale, coordinateOrigin, clipCapEnabled, clipPending, clipApplied } = storeToRefs(sceneStore)
const capStats = computed(() => sceneStore.clipCapStats)
const building = computed(() => Boolean(clipPending.value))

function statText(field: 'layerCount' | 'loopCount' | 'triangleCount') {
    if (!clipCapEnabled.value) return '—'
    if (building.value && clipApplied.value == null) return '…'
    const value = clipApplied.value?.[field]
    if (value == null) return '—'
    return String(value)
}

const capHint = computed(() => {
    if (!clipCapEnabled.value) return '封口已关闭：仅报剖切位置，不写层数/三角数 0'
    if (building.value) return clipApplied.value ? '本次构建中，暂保留上次完成值' : '构建中，完成后写入读数'
    if (clipApplied.value?.triangleCount === 0) return '封口已完成：当前平面与地层无相交'
    return clipStatsText.value === '未生成' ? '当前平面与地层无相交' : '封口已生成'
})
const clipStatsText = computed(() => capStats.value
    ? `${capStats.value.layerCount} 层 / ${capStats.value.loopCount} 环 / ${capStats.value.triangleCount} 三角`
    : '未生成')
const sweepCurrentOrTarget = computed(() => scanTargetEng())
function scanTargetEng() {
    const origin = coordinateOrigin.value
    const axis = engAxis.value
    const world = toolState.value.clipHeight
    if (!origin) return world
    if (axis === 'x') return origin.x + world
    if (axis === 'y') return origin.y - world
    return origin.z + world / (verticalScale.value || 1)
}

const engAxis = ref<EngAxis>('x')
const positionInput = ref(0)

/** 工程原点：真实项目/版本原点，缺省时退回剖面 provenance。 */
const origin = computed(() => {
    const direct = coordinateOrigin.value
    if (direct) return direct
    const restore = sectionStore.result?.provenance?.originRestore
    if (restore) return { x: restore.x, y: restore.y, z: restore.z, verticalScale: verticalScale.value }
    return null
})

const precision = computed(() => (engAxis.value === 'z' ? 2 : 3))
const mappingText = computed(() => {
    const map: Record<EngAxis, string> = {
        x: '工程 X（东向）↔ Three X',
        y: '工程 Y（北向）↔ Three −Z',
        z: '工程 Z（高程）↔ Three Y',
    }
    return map[engAxis.value]
})

/** 世界位置（ClipTool 内部量）→ 工程坐标 */
function worldToEngineering(value: number): number {
    const point = origin.value
    if (!point) return value
    if (engAxis.value === 'x') return point.x + value
    if (engAxis.value === 'y') return point.y - value
    return point.z + value / (verticalScale.value || 1)
}

/** 工程坐标 → 世界位置 */
function engineeringToWorld(value: number): number {
    const point = origin.value
    if (!point) return value
    if (engAxis.value === 'x') return value - point.x
    if (engAxis.value === 'y') return point.y - value
    return (value - point.z) * (verticalScale.value || 1)
}

const positionValue = computed(() => worldToEngineering(toolState.value.clipHeight))

// ==================== P5-3b：扫掠动画（UI 用工程坐标，store 用场景世界坐标） ====================
const sweepStartEng = computed(() => sweep.value.target === 'clip' ? worldToEngineering(sweep.value.start) : 0)
const sweepEndEng = computed(() => sweep.value.target === 'clip' ? worldToEngineering(sweep.value.end) : 0)
const sweepCurrentEng = computed(() => sweep.value.target === 'clip' ? worldToEngineering(sweep.value.current) : 0)
/** 步长是世界长度：按当前轴换算为工程米（Z 轴需除以竖向倍率）。 */
const sweepStepEng = computed(() => {
    if (sweep.value.target !== 'clip') return 1
    const scale = engAxis.value === 'z' ? (verticalScale.value || 1) : 1
    return Number((sweep.value.step / scale).toFixed(3))
})
function onSweepNumber(field: 'start' | 'end' | 'step', value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    const axis = engAxis.value
    if (field === 'step') {
        const scale = axis === 'z' ? (verticalScale.value || 1) : 1
        animationStore.updateSweep({ step: Math.max(0.01, Math.abs(value) * scale) })
        return
    }
    const world = engineeringToWorld(value)
    animationStore.updateSweep({ [field]: world })
}
function toggleSweep() {
    if (!toolState.value.clipEnabled) return
    animationStore.setPlaying(!animationStore.sweep.playing)
}

/** 当前轴在工程坐标下的范围；ClipTool 回调只覆盖当前活动轴。 */
const range = computed(() => {
    const target = WORLD_AXIS[engAxis.value]
    const point = origin.value
    const fallback = positionValue.value
    let minWorld = fallback - 1000
    let maxWorld = fallback + 1000
    if (clipRange.value.axis === target) {
        minWorld = clipRange.value.min
        maxWorld = clipRange.value.max
    }
    if (!point) return { min: minWorld, max: maxWorld }
    if (engAxis.value === 'x') return { min: point.x + minWorld, max: point.x + maxWorld }
    if (engAxis.value === 'y') return { min: point.y - maxWorld, max: point.y - minWorld }
    const scale = verticalScale.value || 1
    return { min: point.z + minWorld / scale, max: point.z + maxWorld / scale }
})

const step = computed(() => {
    const span = Math.max(1, range.value.max - range.value.min)
    if (engAxis.value === 'z') return Math.max(0.01, Number((span / 2000).toFixed(3)))
    return Math.max(0.1, Number((span / 1000).toFixed(2)))
})

const keepSide = computed<'positive' | 'negative'>(() => {
    // keepLower 表示保留场景轴低侧；工程 Y（−Z）方向相反。
    if (engAxis.value === 'y') return toolState.value.clipKeepLower ? 'positive' : 'negative'
    return toolState.value.clipKeepLower ? 'negative' : 'positive'
})

watch(positionValue, (value) => { positionInput.value = Number(value.toFixed(precision.value)) }, { immediate: true })

// 外部（远程桥/任务恢复/其它入口）切换场景轴时，面板工程轴必须同步，
// 否则旧轴的工程数值会被误读成新轴位置。
const WORLD_TO_ENG: Record<'x' | 'y' | 'z', EngAxis> = { x: 'x', y: 'z', z: 'y' }
watch(() => toolState.value.clipAxis, (worldAxis) => {
    const next = WORLD_TO_ENG[worldAxis]
    if (next !== engAxis.value) engAxis.value = next
})

onMounted(() => {
    const reverse: Record<'x' | 'y' | 'z', EngAxis> = { x: 'x', y: 'z', z: 'y' }
    if (toolState.value.clipEnabled) {
        // 重新打开面板时沿用当前活动轴，避免面板默认 X 改变用户上一次的剖切面。
        engAxis.value = reverse[toolState.value.clipAxis]
    } else {
        // ClipTool 默认轴是场景 Y（= 工程 Z）；V2 默认平面是工程 X。
        sceneStore.setClipAxis('x')
    }
})

function formatValue(value: number) {
    if (!Number.isFinite(value)) return '—'
    return value.toLocaleString('en-US', { minimumFractionDigits: precision.value, maximumFractionDigits: precision.value })
}

function applyPositionInput(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    // 轴切换瞬间 el-input-number 可能把旧轴数值回传一次；越界值直接忽略，
    // 避免把另一个轴的工程坐标误钳到当前轴边界。
    if (value < range.value.min - 1e-6 || value > range.value.max + 1e-6) return
    commitClipTarget(engineeringToWorld(value))
}

function onSlider(value: number | number[]) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    commitClipTarget(engineeringToWorld(value))
}

/** P6e：滑块与播放共用同一条目标线（toolState.clipHeight），并同步扫掠当前值 */
function commitClipTarget(world: number) {
    sceneStore.setClipHeight(world)
    if (animationStore.sweep.target === 'clip') animationStore.setCurrent(world)
}

function selectAxis(axis: EngAxis) {
    engAxis.value = axis
    sceneStore.setClipAxis(WORLD_AXIS[axis])
}

function setKeepSide(value: string | number | boolean | undefined) {
    const positive = String(value) === 'positive'
    // 工程 Y 的保留侧按符号翻转后再写 ClipTool。
    if (engAxis.value === 'y') sceneStore.setClipKeepLower(positive)
    else sceneStore.setClipKeepLower(!positive)
}

function setEnabled(value: boolean | string | number) {
    sceneStore.activateTool(Boolean(value) ? 'clip' : null)
}

function setCapEnabled(value: boolean | string | number) {
    sceneStore.setClipCapEnabled(Boolean(value))
}

function reset() {
    sceneStore.activateTool(null)
    sceneStore.setClipCapEnabled(true)
    engAxis.value = 'x'
    sceneStore.setClipAxis('x')
    sceneStore.setClipHeight(0)
    sceneStore.setClipKeepLower(false) // 工程 X：保留正向 ≥
}
</script>

<style scoped>
.tool-panel { height: 100%; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; }
.tp-head { display: flex; align-items: flex-start; justify-content: space-between; padding: 14px 14px 10px; border-bottom: 1px solid #1e3149; }
.tp-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.tp-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.tp-pill { padding: 2px 7px; border: 1px solid #304760; border-radius: 10px; color: #7c93ab; font-size: 10px; }
.tp-pill.on { color: #60d5a2; border-color: rgba(96, 213, 162, .5); }
.tp-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 18px; }
.tp-section { padding: 10px 0 12px; border-bottom: 1px dashed #1e3149; }
.tp-label { font: 10px Bahnschrift, sans-serif; letter-spacing: .1em; color: #7c93ab; margin-bottom: 8px; text-transform: uppercase; }
.tp-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.tp-label-row > span { font: 10px Bahnschrift, sans-serif; letter-spacing: .1em; color: #7c93ab; }
.axis-tabs { display: flex; border: 1px solid #304760; border-radius: 4px; overflow: hidden; }
.axis-tabs button { flex: 1; height: 30px; border: 0; border-right: 1px solid #1e3149; background: transparent; color: #a9bed4; cursor: pointer; font-size: 11px; }
.axis-tabs button:last-child { border-right: 0; }
.axis-tabs button.on { background: rgba(87, 222, 244, .14); color: #57def4; box-shadow: inset 0 -2px 0 #57def4; }
.axis-mapping { margin-top: 8px; color: #6f8aa6; font-size: 10px; line-height: 1.6; }
.range-line { display: flex; justify-content: space-between; color: #6f8aa6; font-size: 9px; font-variant-numeric: tabular-nums; }
.range-line b { color: #57def4; }
.tp-hint { margin-top: 7px; color: #6f8aa6; font-size: 10px; line-height: 1.5; }
.tp-hint.warn { color: #f4c46b; }
.switch-stack { display: flex; flex-direction: column; gap: 12px; }
.switch-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.switch-row span { display: flex; flex-direction: column; gap: 2px; }
.switch-row b { font-size: 11.5px; font-weight: 500; color: #cfe0ef; }
.switch-row small { color: #6f8aa6; font-size: 9.5px; }
.stat-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px; }
.stat-grid > div { padding: 7px 8px; background: #111d2e; border-left: 2px solid #57def4; display: flex; flex-direction: column; gap: 3px; }
.stat-grid span { color: #6f8aa6; font-size: 9px; }
.stat-grid b { color: #e8f0fa; font: 15px Bahnschrift, sans-serif; font-variant-numeric: tabular-nums; }
.tp-actions { margin-top: 12px; }
.tp-actions .el-button { width: 100%; }

.sweep-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.sweep-grid label { display: flex; flex-direction: column; gap: 4px; color: #7c93ab; font-size: 9px; }
.sweep-grid :deep(.el-input-number) { width: 100%; }
.sweep-row { display: flex; align-items: center; gap: 6px; margin-top: 9px; flex-wrap: wrap; }
.sweep-pos { margin-left: auto; color: #7c93ab; font-size: 9px; white-space: nowrap; }
.sweep-pos b { color: #57def4; font-family: Consolas, monospace; }
</style>
