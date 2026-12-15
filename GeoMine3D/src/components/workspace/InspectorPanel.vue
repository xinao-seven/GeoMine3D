<template>
    <aside class="inspector-panel">
        <div class="panel-heading">
            <div><span>CONTEXT</span>
                <h2>属性检查器</h2>
            </div><el-icon>
                <Operation />
            </el-icon>
        </div>
        <StyleEditor v-if="!showSectionParams" />
        <div class="property-wrap" v-if="selectedObject">
            <PropertyPanel />
        </div>
        <!-- 分析参数（U03）：工程坐标与走廊可编辑，计算结果只来自 Java。 -->
        <div v-if="showSectionParams" class="inspector-section analysis-params">
            <div class="section-title">分析参数 · 勘探线 B—B′</div>
            <el-form label-position="top" size="small" :model="draft" @submit.prevent="applyDraft">
                <el-form-item v-for="endpoint in (['a', 'b'] as const)" :key="endpoint"
                    :label="`端点 ${endpoint.toUpperCase()} · 工程坐标`">
                    <div class="coord-inputs">
                        <div class="coord-cell"><span>X</span>
                            <el-input v-model="draft[endpoint].x" type="number" :step="0.001" aria-label="端点 X" />
                        </div>
                        <div class="coord-cell"><span>Y</span>
                            <el-input v-model="draft[endpoint].y" type="number" :step="0.001" aria-label="端点 Y" />
                        </div>
                    </div>
                </el-form-item>
                <el-form-item label="走廊半宽 / m">
                    <el-input v-model="draft.corridorHalfWidthM" type="number" min="0.001" step="50"
                        aria-label="走廊半宽" />
                </el-form-item>
                <el-form-item label="保留侧">
                    <el-radio-group v-model="draft.retainedSide" @change="flipSide">
                        <el-radio-button value="LEFT">保留左侧</el-radio-button>
                        <el-radio-button value="RIGHT">保留右侧</el-radio-button>
                    </el-radio-group>
                </el-form-item>
                <el-form-item label="三维显示">
                    <el-space>
                        <el-switch :model-value="sectionStore.enabled" aria-label="3D 填充开关"
                            @update:model-value="setSectionEnabled" />
                        <el-checkbox :model-value="sectionStore.lineEditing"
                            :disabled="!sectionStore.enabled || !sectionStore.canEditLine"
                            @update:model-value="setSectionLineEditing">拖拽端点</el-checkbox>
                    </el-space>
                </el-form-item>
            </el-form>
            <el-alert v-if="validationError" :title="validationError" type="error" :closable="false" show-icon />
            <div class="param-row"><span>线长</span><b>{{ sectionStore.lineLengthM.toFixed(3) }} m</b></div>
            <div class="param-row"><span>竖向显示</span><b>{{ verticalScale }}× · 不进入计算</b></div>
            <div class="param-row"><span>结果来源</span><b>{{ sourceLabel }}</b></div>
            <div class="param-row"><span>剖面对象 / 环</span><b>{{ sectionCounts }}</b></div>
            <div class="param-row"><span>走廊钻孔 / 层段</span><b>{{ corridorCounts }}</b></div>
            <el-alert v-if="sectionStore.stale" type="warning" :closable="false" show-icon
                title="新线计算中，当前显示上一剖线结果" class="section-state" />
            <el-alert v-if="sectionStore.corridorError" type="error" :closable="false" show-icon
                :title="sectionStore.corridorError" class="section-state" />

            <!-- P6d：同屏读数（选层/里程/顶底厚/已算与目标偏移） -->
            <div class="inspector-section linkage-readout" data-testid="section-readout">
                <div class="section-title">同屏读数 · 沿线 s / 扫掠 d</div>
                <div class="readout-grid">
                    <label>选层
                        <el-select :model-value="readout.layerCode ?? ''" size="small" placeholder="选择图层"
                            data-testid="readout-layer-select" @change="(v: string) => linkStore.pin(v, 'ui')">
                            <el-option v-for="obj in visibleObjects" :key="obj.objectCode"
                                :label="`${obj.objectCode} ${obj.name}`" :value="obj.objectCode" />
                        </el-select>
                    </label>
                    <label>里程 s / m
                        <b data-testid="readout-s">{{ readout.s == null ? '—' : readout.s.toFixed(2) }}</b>
                    </label>
                </div>
                <div class="readout-segments" v-if="readout.segments.length > 1">
                    <div v-for="(seg, idx) in readout.segments" :key="idx" class="param-row">
                        <span>分段 {{ idx + 1 }} 顶 / 底</span>
                        <b>{{ seg.top.toFixed(3) }} / {{ seg.bottom.toFixed(3) }} m</b>
                    </div>
                </div>
                <div class="param-row"><span>顶标高</span>
                    <b data-testid="readout-top">{{ readout.topM == null ? '—' : `${readout.topM.toFixed(3)} m` }}</b></div>
                <div class="param-row"><span>底标高</span>
                    <b data-testid="readout-bottom">{{ readout.bottomM == null ? '—' : `${readout.bottomM.toFixed(3)} m` }}</b></div>
                <div class="param-row"><span>厚度（合计）</span>
                    <b data-testid="readout-thickness">{{ readout.thicknessM == null ? '—' : `${readout.thicknessM.toFixed(3)} m` }}</b></div>
                <div class="param-row"><span>已算偏移 d</span>
                    <b data-testid="readout-applied-d">{{ formatOffset(readout.appliedD) }}</b></div>
                <div class="param-row"><span>目标偏移 d</span>
                    <b data-testid="readout-target-d">{{ formatOffset(readout.targetD) }}</b></div>
                <div class="param-row"><span>剖面 / 走廊</span>
                    <b>{{ readout.hasResult ? '已算' : '无环' }} · {{ readout.hasCorridor ? `${readout.holeCount} 孔 / ${readout.segmentCount} 段` : '无走廊' }}</b></div>
                <small v-if="readout.reason && readout.status !== 'ok'" class="readout-note">{{ readout.reason }}</small>
                <small v-if="notice" class="readout-note" data-testid="link-notice">{{ notice }}</small>
            </div>

            <div class="inspector-section sweep-section">
                <div class="section-title">剖面扫掠动画</div>
                <div class="sweep-grid">
                    <label>起始 / m
                        <el-input-number :model-value="sweep.target === 'section' ? sweep.start : 0"
                            size="small" controls-position="right" :disabled="sweep.target !== 'section'"
                            @change="(v: number | undefined) => onSweepNumber('start', v)" />
                    </label>
                    <label>结束 / m
                        <el-input-number :model-value="sweep.target === 'section' ? sweep.end : 0"
                            size="small" controls-position="right" :disabled="sweep.target !== 'section'"
                            @change="(v: number | undefined) => onSweepNumber('end', v)" />
                    </label>
                    <label>步长 / m
                        <el-input-number :model-value="sweep.target === 'section' ? sweep.step : 1"
                            size="small" controls-position="right" :min="0.1"
                            :disabled="sweep.target !== 'section'"
                            @change="(v: number | undefined) => onSweepNumber('step', v)" />
                    </label>
                </div>
                <div class="param-actions">
                    <el-button size="small" type="primary" plain data-testid="section-sweep-play"
                        :disabled="sweep.target !== 'section'"
                        @click="toggleSweep">{{ sweep.playing ? '暂停扫掠' : '播放扫掠' }}</el-button>
                    <el-button size="small" data-testid="section-sweep-reset"
                        :disabled="sweep.target !== 'section'"
                        @click="resetSweep">复位</el-button>
                    <el-button size="small" data-testid="section-export-frames" :loading="exportingFrames"
                        :disabled="sweep.target !== 'section'" @click="exportSectionFrames">导出帧序列</el-button>
                </div>
                <div class="param-row"><span>扫掠偏移 / m</span>
                    <b>{{ sweep.target === 'section' ? sweep.current.toFixed(2) : '—' }}</b></div>
                <small class="sweep-hint">
                    沿垂直剖面线方向平移整条 A—B 线（工程米），节流刷新剖面环与三维填充面；复位恢复最初 A/B。
                </small>
            </div>
            <div class="param-actions">
                <el-button type="primary" :loading="sectionStore.loading" @click="recalcSection">重算剖面</el-button>
                <el-button :disabled="sectionStore.picking" @click="pickPoints">{{ sectionStore.picking ? '取点中…' : '重新选两点' }}</el-button>
                <el-button v-if="sectionStore.picking" @click="sectionStore.cancelPicking()">取消选点</el-button>
                <el-button v-if="sectionStore.corridorError" @click="sectionStore.retryCorridor()">重试走廊</el-button>
                <el-button @click="sampleVirtual">取样虚拟孔</el-button>
            </div>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { storeToRefs } from 'pinia'
import StyleEditor from './StyleEditor.vue'
import PropertyPanel from '@/components/workspace/PropertyPanel.vue'
import { useSceneStore, useWorkspaceStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useAnimationStore } from '@/stores/animationStore'
import { useAnalysisLinkStore } from '@/stores/analysisLinkStore'
import { sectionSourceLabel } from '@/api/section'
const props = withDefaults(defineProps<{ sectionParams?: boolean }>(), { sectionParams: true })
const showSectionParams = computed(() => props.sectionParams)
function setSectionEnabled(value: string | number | boolean) {
    // v-model 直写 enabled 会绕过 lineEditing 收敛，经 store setter 保证关填充即停拖拽。
    sectionStore.setEnabled(Boolean(value))
}

function setSectionLineEditing(value: string | number | boolean) {
    sectionStore.setLineEditing(Boolean(value))
}

const sceneStore = useSceneStore()
const workspaceStore = useWorkspaceStore()
const sectionStore = useSectionStore()
const virtualBoreholeStore = useVirtualBoreholeStore()
const animationStore = useAnimationStore()
const linkStore = useAnalysisLinkStore()
const readout = computed(() => linkStore.readout)
const notice = computed(() => linkStore.notice)
const visibleObjects = computed(() => (sectionStore.result?.objects ?? [])
    .filter(obj => obj.rings.length > 0 && sectionStore.objectStates[obj.objectCode]?.visible !== false))
function formatOffset(value: number | null | undefined) {
    if (value == null || !Number.isFinite(value)) return '—'
    const sign = value > 1e-9 ? '+' : ''
    return `${sign}${value.toFixed(0)} m`
}
const exportingFrames = ref(false)
async function exportSectionFrames() {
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
const { selectedObject, verticalScale } = storeToRefs(sceneStore)
const sourceLabel = computed(() => sectionSourceLabel(sectionStore.sourceInfo.source))
const sectionCounts = computed(() => {
    const result = sectionStore.result
    if (!result) return '尚未计算'
    const rings = result.objects.reduce((sum, object) => sum + object.rings.length, 0)
    return `${result.objects.length} / ${rings}`
})

const corridorCounts = computed(() => sectionStore.corridor
    ? `${sectionStore.corridor.holeCount} / ${sectionStore.corridor.segmentCount}` : '尚未计算')

const draft = reactive({
    a: { x: sectionStore.line.a.x as number | string, y: sectionStore.line.a.y as number | string },
    b: { x: sectionStore.line.b.x as number | string, y: sectionStore.line.b.y as number | string },
    corridorHalfWidthM: sectionStore.line.corridorHalfWidthM as number | string,
    retainedSide: sectionStore.line.retainedSide,
})
const validationError = ref('')
watch(() => [sectionStore.line.a.x, sectionStore.line.a.y, sectionStore.line.b.x,
    sectionStore.line.b.y, sectionStore.line.corridorHalfWidthM] as const, ([ax, ay, bx, by, width]) => {
    draft.a.x = ax; draft.a.y = ay; draft.b.x = bx; draft.b.y = by
    draft.corridorHalfWidthM = width
})
function flipSide() {
    sectionStore.setRetainedSide(draft.retainedSide)
}
function onSweepNumber(field: 'start' | 'end' | 'step', value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    animationStore.updateSweep({ [field]: value })
}
function toggleSweep() {
    if (animationStore.sweep.playing) void linkStore.pause('ui')
    else linkStore.play('ui')
}
function resetSweep() {
    linkStore.reset('ui')
}
function recalcSection() {
    applyDraft()
}
function applyDraft() {
    validationError.value = ''
    // el-input 清空后是空串，Number('') = 0 会被误当合法坐标；显式转成 NaN 交给校验。
    const toNumber = (value: number | string) => (value === '' || value === null || value === undefined ? NaN : Number(value))
    const ok = sectionStore.editLine(
        { x: toNumber(draft.a.x), y: toNumber(draft.a.y) },
        { x: toNumber(draft.b.x), y: toNumber(draft.b.y) },
        toNumber(draft.corridorHalfWidthM),
    )
    if (!ok) validationError.value = sectionStore.ringError || '参数无效'
}
function pickPoints() {
    if (!sectionStore.startPicking()) {
        validationError.value = '当前版本不支持编辑勘探线'
        return
    }
    // 选点结果需要底部面板可见，否则第二点落定后看不到环/孔图。
    workspaceStore.openDock('section')
}

function sampleVirtual() {
    workspaceStore.openDock('virtual')
    void virtualBoreholeStore.sampleMidpoint('inspector')
}
</script>

<style scoped>
.inspector-panel {
    height: 100%;
    overflow: auto;
    background: #121714;
    border-left: 1px solid var(--studio-border)
}

.panel-heading {
    height: 70px;
    padding: 15px 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--studio-border)
}

.panel-heading span {
    font: 9px Bahnschrift, sans-serif;
    letter-spacing: .18em;
    color: var(--studio-copper)
}

.panel-heading h2 {
    font-size: 15px;
    margin-top: 3px
}

.panel-heading>.el-icon {
    color: #69736b
}

.selection-summary {
    padding: 18px 16px;
    background: linear-gradient(135deg, rgba(177, 124, 62, .16), transparent);
    border-bottom: 1px solid var(--studio-border)
}

.selection-type {
    font-size: 10px;
    color: #c29157
}

.selection-summary h3 {
    font-size: 18px;
    margin: 5px 0
}

.selection-summary code {
    font-size: 9px;
    color: #667068
}

.empty-selection {
    height: 170px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-align: center;
    border-bottom: 1px solid var(--studio-border);
    color: #667068
}

.empty-selection .crosshair {
    font: 300 35px Georgia;
    color: #8a6840
}

.empty-selection strong {
    font-size: 12px;
    color: #9aa39b
}

.empty-selection span {
    font-size: 10px;
    line-height: 1.5;
    max-width: 190px
}

.property-wrap :deep(.panel-title),
.property-wrap :deep(.empty-hint) {
    display: none
}

.property-wrap :deep(.property-panel) {
    padding: 15px 16px
}

.inspector-section {
    padding: 14px 16px;
    border-top: 1px solid var(--studio-border)
}

.section-title {
    font-size: 10px;
    letter-spacing: .12em;
    text-transform: uppercase;
    color: #6f7971;
    margin-bottom: 14px
}

.inspector-section label {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: #9ca49d;
    font-size: 11px;
    margin: 9px 0
}

.inspector-section label b {
    font: 10px Bahnschrift;
    color: #c38c4c
}

/* 分析参数（U03） */
.analysis-params .param-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 0;
    border-bottom: 1px dashed #1e3149;
    color: #7c93ab;
    font-size: 10.5px;
}

.analysis-params .param-row b {
    color: #a9bed4;
    font: 500 10px/1.5 'JetBrains Mono', Consolas, monospace;
    text-align: right;
    font-weight: 500;
}

.analysis-params .param-row b.coord {
    font-size: 9px;
    letter-spacing: -.01em;
}

.coord-inputs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    width: 100%;
}

/* 工程坐标按 0.001 m 展示：压缩标签与输入内边距，保证 8 位整数 + 3 位小数完整可见 */
.coord-cell {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
}

.coord-cell > span {
    flex: none;
    font: 9px 'JetBrains Mono', Consolas, monospace;
    color: #7c93ab;
}

.coord-cell :deep(.el-input) {
    min-width: 0;
}

.coord-cell :deep(.el-input__inner) {
    padding: 0 4px;
    font: 10px Consolas, monospace;
}

/* 右栏在 1280×800 需要滚动才能看到全部按钮；压缩表单项间距减少滚动距离 */
.analysis-params :deep(.el-form-item) {
    margin-bottom: 8px;
}

.analysis-params :deep(.el-form-item__label) {
    padding-bottom: 0;
    line-height: 1.4;
    font-size: 10.5px;
    color: #7c93ab;
}

.analysis-params :deep(.el-form-item__content) {
    line-height: 1.4;
}

.param-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
}

.section-state { margin-top: 10px; }

.param-primary,
.param-ghost {
    flex: 1;
    height: 28px;
    border-radius: 3px;
    font-size: 11px;
    cursor: pointer;
}

.param-primary {
    border: 1px solid transparent;
    background: linear-gradient(90deg, #57def4, #43c9d8);
    color: #04121a;
    font-weight: 600;
}

.param-primary:disabled { opacity: .55; cursor: wait; }

.param-ghost {
    border: 1px solid #304760;
    background: transparent;
    color: #a9bed4;
}

.param-ghost:hover { border-color: #57def4; color: #e8f0fa; }

.sweep-section { margin-top: 10px; }
.sweep-section .sweep-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-top: 8px; }
.sweep-section .sweep-grid label { display: flex; flex-direction: column; gap: 4px; color: #7c93ab; font-size: 9px; }
.sweep-section .sweep-grid :deep(.el-input-number) { width: 100%; }
.sweep-hint { display: block; margin-top: 6px; color: #6f8aa6; font-size: 9px; line-height: 1.5; }

/* P6d 同屏读数 */
.linkage-readout { padding-top: 10px; }
.linkage-readout .readout-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 8px; margin-bottom: 6px; }
.linkage-readout .readout-grid label { display: flex; flex-direction: column; align-items: stretch; gap: 4px; color: #7c93ab; font-size: 9px; margin: 0; }
.linkage-readout .readout-grid label b { color: #f4c46b; font: 500 11px Consolas, monospace; text-align: left; }
.linkage-readout :deep(.el-select) { width: 100%; }
.linkage-readout .readout-segments { margin: 4px 0; padding: 4px 6px; border-left: 2px solid #304760; background: #111d2e; }
.readout-note { display: block; margin-top: 5px; color: #f4c46b; font-size: 9px; line-height: 1.5; }
.analysis-params .param-row b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
