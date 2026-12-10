<template>
    <aside class="inspector-panel">
        <div class="panel-heading">
            <div><span>CONTEXT</span>
                <h2>属性检查器</h2>
            </div><el-icon>
                <Operation />
            </el-icon>
        </div>
        <div class="selection-summary" v-if="selectedObject">
            <span class="selection-type">{{ typeLabel }}</span>
            <h3>{{ selectedObject.name }}</h3>
            <code>{{ selectedObject.id }}</code>
        </div>
        <div class="empty-selection" v-else>
            <div class="crosshair">＋</div><strong>没有选中对象</strong><span>在场景或图层树中选择对象以检查属性</span>
        </div>
        <div class="property-wrap">
            <PropertyPanel />
        </div>
        <!-- 分析参数（U03）：端点、走廊、保留侧与结果来源始终可见，避免“不知道结果从哪来” -->
        <div class="inspector-section analysis-params">
            <div class="section-title">分析参数 · 剖面 B—B′</div>
            <div class="param-row"><span>端点 A</span><b class="coord">{{ formatPoint(sectionStore.line.a) }}</b></div>
            <div class="param-row"><span>端点 B</span><b class="coord">{{ formatPoint(sectionStore.line.b) }}</b></div>
            <div class="param-row"><span>走廊半宽</span><b>±{{ sectionStore.line.corridorHalfWidthM }} m</b></div>
            <div class="param-row">
                <span>保留侧</span>
                <span class="side-toggle">
                    <button type="button" :class="{ on: sectionStore.line.retainedSide === 'LEFT' }"
                        @click="sectionStore.setRetainedSide('LEFT')">左</button>
                    <button type="button" :class="{ on: sectionStore.line.retainedSide === 'RIGHT' }"
                        @click="sectionStore.setRetainedSide('RIGHT')">右</button>
                </span>
            </div>
            <div class="param-row"><span>竖向显示</span><b>{{ verticalScale }}× · 不进入计算</b></div>
            <div class="param-row"><span>结果来源</span><b>{{ sourceLabel }}</b></div>
            <div class="param-row"><span>剖面对象 / 环</span><b>{{ sectionCounts }}</b></div>
            <div class="param-actions">
                <button type="button" class="param-primary" :disabled="sectionStore.loading"
                    @click="recalcSection">{{ sectionStore.loading ? '计算中…' : '重算剖面' }}</button>
                <button type="button" class="param-ghost" @click="sampleVirtual">取样虚拟孔</button>
            </div>
        </div>
        <div class="inspector-section">
            <div class="section-title">显示参数</div>
            <label><span>边缘线</span><el-switch :model-value="showEdges" size="small"
                    @change="sceneStore.setShowEdges($event as boolean)" /></label>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import PropertyPanel from '@/components/workspace/PropertyPanel.vue'
import { useSceneStore, useWorkspaceStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { sectionSourceLabel } from '@/api/section'
const sceneStore = useSceneStore()
const workspaceStore = useWorkspaceStore()
const sectionStore = useSectionStore()
const virtualBoreholeStore = useVirtualBoreholeStore()
const { selectedObject, showEdges, verticalScale } = storeToRefs(sceneStore)
const typeLabels: Record<string, string> = { stratum: '地层单元', borehole: '钻孔', workingface: '工作面' }
const typeLabel = computed(() => typeLabels[selectedObject.value?.type || ''] || '空间对象')

const sourceLabel = computed(() => sectionSourceLabel(sectionStore.sourceInfo.source))
const sectionCounts = computed(() => {
    const result = sectionStore.result
    if (!result) return '尚未计算'
    const rings = result.objects.reduce((sum, object) => sum + object.rings.length, 0)
    return `${result.objects.length} / ${rings}`
})

function formatPoint(point: { x: number; y: number }) {
    return `${point.x.toFixed(3)} / ${point.y.toFixed(3)}`
}

function recalcSection() {
    sectionStore.requestSection('inspector-manual')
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

.side-toggle {
    display: flex;
    border: 1px solid #304760;
    border-radius: 3px;
    overflow: hidden;
}

.side-toggle button {
    height: 20px;
    padding: 0 8px;
    border: 0;
    border-right: 1px solid #1e3149;
    background: transparent;
    color: #7c93ab;
    font-size: 10px;
    cursor: pointer;
}

.side-toggle button:last-child { border-right: 0; }
.side-toggle button.on { color: #57def4; background: rgba(87, 222, 244, .12); }

.param-actions {
    display: flex;
    gap: 6px;
    margin-top: 10px;
}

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
</style>
