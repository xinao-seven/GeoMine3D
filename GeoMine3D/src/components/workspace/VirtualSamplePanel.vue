<template>
    <section class="tool-panel virtual-sample-panel">
        <header class="tp-head">
            <div>
                <span class="tp-kicker">ANALYSIS / VIRTUAL</span>
                <h2>虚拟钻孔</h2>
            </div>
            <span class="tp-pill" :class="{ on: store.loading }">{{ store.loading ? '计算中' : 'IDW' }}</span>
        </header>

        <div class="tp-body">
            <div class="tp-section">
                <div class="tp-label">取样方式</div>
                <div class="mode-grid">
                    <el-button :type="store.autoFollowLine ? 'primary' : 'default'" size="small"
                        data-testid="virtual-midpoint-btn" @click="sampleMidpoint">当前线中点</el-button>
                    <el-button :type="store.scenePicking ? 'warning' : 'default'" size="small"
                        @click="toggleScenePick">{{ store.scenePicking ? '取消点选' : '场景点选' }}</el-button>
                </div>

                <div class="coord-inputs">
                    <div class="coord-cell"><span>X</span>
                        <el-input v-model.number="inputX" size="small" type="number" aria-label="虚拟孔工程 X" />
                    </div>
                    <div class="coord-cell"><span>Y</span>
                        <el-input v-model.number="inputY" size="small" type="number" aria-label="虚拟孔工程 Y" />
                    </div>
                </div>
                <el-button class="wide" size="small" :loading="store.loading" data-testid="virtual-xy-confirm"
                    @click="sampleInput">
                    按工程 XY 取样
                </el-button>
                <p class="tp-hint">
                    来源：{{ sourceText }} · 版本 {{ store.result?.modelVersionId || store.sourceInfo.versionId || '—' }}
                </p>
                <p class="tp-hint subtle">仅确认点时发请求（工程 XY 确认 / 场景点选 / 当前线中点）；拖动剖面线不会自动取样。</p>
            </div>

            <div class="tp-section">
                <div class="tp-label">当前取样点</div>
                <div class="point-card">
                    <div><span>X</span><b>{{ formatPoint(store.point.x) }}</b></div>
                    <div><span>Y</span><b>{{ formatPoint(store.point.y) }}</b></div>
                    <div><span>最近邻孔</span><b>{{ nearestText }}</b></div>
                </div>
                <p v-if="store.error" class="tp-error">{{ store.error }}</p>
            </div>

            <div v-if="store.keyLayerForDisplay" class="tp-section">
                <div class="tp-label">{{ store.keyLayerForDisplay.layerName }} 估计值（随响应/选段切换）</div>
                <div class="key-grid">
                    <div><span>顶深</span><b>{{ store.keyLayerForDisplay.topDepthM.toFixed(2) }}</b><i>m</i></div>
                    <div><span>底深</span><b>{{ store.keyLayerForDisplay.bottomDepthM.toFixed(2) }}</b><i>m</i></div>
                    <div><span>厚度</span><b>{{ store.keyLayerForDisplay.thicknessM.toFixed(2) }}</b><i>m</i></div>
                </div>
                <p class="tp-hint">
                    样本 {{ store.keyLayerForDisplay.sampleCount }} · 贡献邻孔 {{ store.keyLayerForDisplay.contributingNeighborCount }} ·
                    来源 {{ store.keyLayerForDisplay.sources.length }} 段 · 不混入统计孔数
                </p>
            </div>

            <div v-if="emptyLayers.length" class="tp-section">
                <div class="tp-label">空层段</div>
                <p class="tp-warn">
                    {{ emptyLayers.length }} 个层段在该点无有效样本或厚度为 0：
                    {{ emptyLayers.slice(0, 5).map(item => item.layerName).join('、') }}{{ emptyLayers.length > 5 ? '…' : '' }}
                </p>
            </div>

            <div v-if="store.result" class="tp-section">
                <div class="tp-label">邻孔同源实孔</div>
                <p v-if="store.neighborsEmpty" class="tp-warn">邻孔为空：该点附近无可用实孔（不混入统计孔数）。</p>
                <p v-else-if="store.selectedNeighborCode" class="tp-hint" data-testid="neighbor-mark-text">
                    邻孔 {{ store.selectedNeighborCode }} · {{ store.neighborMark.status }} · {{ store.neighborMark.detail }}
                </p>
                <p v-else class="tp-hint">在底栏邻孔条形图上点邻孔，标亮同源实孔；未加载实孔只标位置。</p>
            </div>

            <div v-if="store.result" class="tp-section">
                <div class="tp-label">请求状态（仅确认点）</div>
                <p class="tp-hint">
                    发起 {{ store.requestInfo.issued }} · 应用 {{ store.requestInfo.applied }} ·
                    取消 {{ store.requestInfo.aborted }} · 丢弃 {{ store.requestInfo.dropped }}
                </p>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 虚拟孔取样控制（V2 · P2 右栏）。
 * 三种取样：当前剖面线中点、场景点选、工程 XY 输入；
 * 结果统一落到 `virtualBoreholeStore`，底部面板读同一份响应。
 */
import { computed, ref, watch } from 'vue'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'

const store = useVirtualBoreholeStore()
const inputX = ref(store.point.x)
const inputY = ref(store.point.y)

/** 空层段：样本为 0 或厚度为 0，面板必须明确说明，而不是静默省略。 */
const emptyLayers = computed(() =>
    (store.result?.layers ?? []).filter(layer => layer.sampleCount === 0 || layer.thicknessM <= 0))

const nearestText = computed(() => {
    const nearest = store.result?.neighbors?.[0]
    if (!nearest) return '—'
    return `${nearest.code} · ${nearest.distanceM.toFixed(2)} m`
})

const sourceText = computed(() => {
    const reason = store.requestInfo.lastReason
    if (store.scenePicking) return '等待场景点选'
    if (reason === 'scene-pick') return '场景点选'
    if (reason === 'engineering-input') return '工程 XY 输入'
    if (reason === 'panel-open' || reason === 'line-change' || reason === 'midpoint' || reason === 'manual') {
        return '剖面线中点'
    }
    return '剖面线中点'
})

watch(() => store.point, (point) => {
    inputX.value = Number(point.x.toFixed(3))
    inputY.value = Number(point.y.toFixed(3))
}, { deep: true })

function sampleMidpoint() {
    store.autoFollowLine = true
    void store.sampleMidpoint('midpoint')
}

function toggleScenePick() {
    if (store.scenePicking) {
        store.cancelScenePick()
        return
    }
    store.requestScenePick()
}

function sampleInput() {
    const x = Number(inputX.value)
    const y = Number(inputY.value)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    void store.sample({ x, y }, 'engineering-input')
}

function formatPoint(value: number) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
}
</script>

<style scoped>
.tool-panel { height: 100%; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; }
.tp-head { display: flex; align-items: flex-start; justify-content: space-between; padding: 14px 14px 10px; border-bottom: 1px solid #1e3149; }
.tp-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.tp-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.tp-pill { padding: 2px 7px; border: 1px solid #304760; border-radius: 10px; color: #7c93ab; font-size: 10px; }
.tp-pill.on { color: #57def4; border-color: rgba(87, 222, 244, .5); }
.tp-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 18px; }
.tp-section { padding: 10px 0 12px; border-bottom: 1px dashed #1e3149; }
.tp-label { font: 10px Bahnschrift, sans-serif; letter-spacing: .1em; color: #7c93ab; margin-bottom: 8px; text-transform: uppercase; }
.mode-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; margin-bottom: 8px; }
.coord-inputs { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; margin-bottom: 8px; }
.coord-cell { display: flex; align-items: center; gap: 5px; min-width: 0; }
.coord-cell span { flex: none; color: #7c93ab; font: 9px Consolas, monospace; }
.coord-cell :deep(.el-input__inner) { padding: 0 5px; font-size: 10px; }
.wide { width: 100%; }
.tp-hint { margin-top: 8px; color: #6f8aa6; font-size: 9.5px; line-height: 1.55; }
.tp-hint.subtle { margin-top: 4px; color: #55708c; font-size: 8.5px; }
.point-card { display: flex; flex-direction: column; gap: 4px; padding: 8px 9px; background: #111d2e; border-left: 2px solid #57def4; }
.point-card > div { display: flex; justify-content: space-between; gap: 8px; }
.point-card span { color: #7c93ab; font-size: 10px; }
.point-card b { color: #e8f0fa; font: 10.5px Consolas, monospace; font-weight: 500; }
.key-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px; }
.key-grid > div { padding: 7px 8px; background: #111d2e; border-left: 2px solid #ffc85e; display: flex; flex-direction: column; gap: 2px; }
.key-grid span { color: #6f8aa6; font-size: 9px; }
.key-grid b { color: #ffc85e; font: 16px Bahnschrift, sans-serif; font-variant-numeric: tabular-nums; }
.key-grid i { font-style: normal; color: #6f8aa6; font-size: 9px; }
.tp-error { margin-top: 7px; color: #d08b6a; font-size: 10px; line-height: 1.5; }
.tp-warn { color: #f4c46b; font-size: 10px; line-height: 1.55; }
</style>
