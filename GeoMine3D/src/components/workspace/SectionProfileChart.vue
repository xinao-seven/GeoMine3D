<template>
    <div class="section-profile">
        <aside class="object-list">
            <span class="list-head">SECTION OBJECTS</span>
            <template v-if="objects.length">
                <button v-for="obj in objects" :key="obj.objectCode" class="object-item"
                    :class="{ highlighted: highlightedObjectCode === obj.objectCode, hidden: !objectStates[obj.objectCode]?.visible }"
                    @click="toggleHighlight(obj.objectCode)">
                    <i class="color-chip" :style="{ background: obj.colorHex }"></i>
                    <span class="object-name">{{ obj.name }}</span>
                    <b class="object-area">{{ obj.netAreaM2.toLocaleString('en-US', { maximumFractionDigits: 0 }) }}</b>
                </button>
                <div class="item-controls">
                    <label class="ctl-row">
                        <span>显隐</span>
                        <el-switch :model-value="objectStates[selectedCode]?.visible ?? true" size="small"
                            @update:model-value="(v: boolean | string | number) => setVisible(selectedCode, Boolean(v))" />
                    </label>
                    <div class="ctl-row">
                        <span>透明度</span>
                        <el-slider :model-value="objectStates[selectedCode]?.opacity ?? 1" :min="0.05" :max="1"
                            :step="0.05" size="small" :show-tooltip="false"
                            @update:model-value="(v: number | number[]) => setOpacity(selectedCode, Number(v))" />
                    </div>
                    <p class="ctl-note">点击对象行或图中区域高亮（再次点击取消），三维填充面同步；反向点击三维填充面也会高亮这里。</p>
                </div>
            </template>
            <div v-else class="list-empty">
                <template v-if="loading">剖面数据加载中…</template>
                <template v-else-if="loadError">{{ loadError }}</template>
                <template v-else>暂无剖面环数据<br />在工具箱「剖面填充」中启用后加载</template>
            </div>
            <SectionBookmarkPanel />
        </aside>
        <div ref="chartRef" class="profile-chart"></div>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { storeToRefs } from 'pinia'
import { useSectionStore } from '@/stores/sectionStore'
import type { SectionObject } from '@/types'
import SectionBookmarkPanel from './SectionBookmarkPanel.vue'

/**
 * 二维剖面轮廓图（ECharts）。
 *
 * 与三维填充面共用 sectionStore 里的同一份 SectionResult 环数据：
 * - 环的绕向已由后端 DTO 归一（外环逆时针、洞顺时针），这里把同一对象的
 *   全部环拼成一条复合 SVG path，用非零环绕规则让洞自然透出；
 * - 坐标直接取后端全精度 `vertices`（与三维重建同源）；
 * - 按对象显隐/透明度/高亮直接读 store，与三维侧双向同步。
 */
const sectionStore = useSectionStore()
const { result, objects, loading, loadError, objectStates, highlightedObjectCode } = storeToRefs(sectionStore)
const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

/** 侧栏当前操作的对象（默认取高亮对象，否则第一个可见对象） */
const selectedCode = computed(() =>
    highlightedObjectCode.value
    ?? objects.value.find(obj => objectStates.value[obj.objectCode]?.visible)?.objectCode
    ?? objects.value[0]?.objectCode
    ?? '')

function toggleHighlight(code: string) {
    // 记录来源为二维侧：三维点击会记为 '3d'，双向联动取证时据此区分
    sectionStore.setHighlighted(code, '2d')
}

function setVisible(code: string, visible: boolean) {
    if (code) sectionStore.setObjectVisible(code, visible)
}

function setOpacity(code: string, opacity: number) {
    if (code) sectionStore.setObjectOpacity(code, opacity)
}

/** 把一个对象的全部环拼成复合 path（M…Z 重复子路径，洞靠非零环绕规则透出） */
function buildPathData(object: SectionObject, api: any): string {
    const paths: string[] = []
    for (const ring of object.rings) {
        const points = ring.vertices.map(([s, z]) => api.coord([s, z]))
        if (points.length < 3) continue
        paths.push(points
            .map((point: number[], index: number) => `${index === 0 ? 'M' : 'L'}${point[0].toFixed(1)} ${point[1].toFixed(1)}`)
            .join(' ') + ' Z')
    }
    return paths.join(' ')
}

function buildOption(): echarts.EChartsOption {
    const data = result.value
    if (!data) return { backgroundColor: 'transparent' }

    const [zMin, zMax] = data.zRangeM
    const zPad = Math.max(10, (zMax - zMin) * 0.06)
    const textColor = '#b3beb5'
    const lineColor = '#354038'
    const gridColor = '#242c25'

    const series: echarts.CustomSeriesOption[] = objects.value.map(object => {
        const state = objectStates.value[object.objectCode]
        const highlighted = highlightedObjectCode.value === object.objectCode
        return {
            id: object.objectCode,
            name: object.name,
            type: 'custom',
            renderItem: (_params, api) => ({
                type: 'path',
                shape: { pathData: buildPathData(object, api) },
                style: {
                    fill: object.colorHex,
                    opacity: (state?.visible ?? true) ? (state?.opacity ?? 1) * 0.92 : 0,
                    stroke: highlighted ? '#00d8ff' : 'rgba(12,20,22,0.35)',
                    lineWidth: highlighted ? 1.6 : 0.6,
                },
            }),
            // 复合 path 只需要一个触发坐标点
            data: [object.rings[0]?.vertices[0] ?? [0, zMin]],
            encode: { x: 0, y: 1 },
            clip: true,
            z: 2,
        }
    })

    // 高亮环叠层（F3）：三维点击某个对象后，二维图用高亮描边把“对应的环”
    // 单独画一遍。与基础填充分离，避免半透明对象挡住描边，也便于自动化断言。
    const highlightedObject = objects.value.find(obj => obj.objectCode === highlightedObjectCode.value)
    if (highlightedObject) {
        series.push({
            id: '__section_highlight__',
            name: `${highlightedObject.name}（高亮）`,
            type: 'custom',
            silent: true,
            renderItem: (_params, api) => ({
                type: 'path',
                shape: { pathData: buildPathData(highlightedObject, api) },
                style: {
                    fill: 'rgba(0, 216, 255, 0.10)',
                    stroke: '#00e5ff',
                    lineWidth: 2.4,
                    shadowBlur: 10,
                    shadowColor: 'rgba(0, 229, 255, 0.65)',
                },
            }),
            data: [highlightedObject.rings[0]?.vertices[0] ?? [0, zMin]],
            encode: { x: 0, y: 1 },
            clip: true,
            z: 4,
        })
    }

    return {
        animation: false,
        backgroundColor: 'transparent',
        tooltip: {
            trigger: 'item',
            formatter: (params: any) => {
                const object = objects.value.find(obj => obj.objectCode === params.seriesId)
                if (!object) return ''
                const holes = object.rings.filter(ring => ring.role === 'HOLE').length
                return `<b>${object.name}</b><br/>` +
                    `净面积 ${object.netAreaM2.toLocaleString('en-US', { minimumFractionDigits: 2 })} m²<br/>` +
                    `环数 ${object.rings.length}（含洞 ${holes}）`
            },
        },
        grid: { left: 62, right: 24, top: 34, bottom: 40 },
        xAxis: {
            type: 'value',
            name: '沿线距离（m）',
            nameLocation: 'middle',
            nameGap: 28,
            nameTextStyle: { color: textColor, fontSize: 11 },
            min: 0,
            max: data.lengthM,
            axisLabel: { color: textColor, fontSize: 11, showMaxLabel: false },
            axisLine: { lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
            type: 'value',
            name: '真实标高（m）',
            nameTextStyle: { color: textColor, fontSize: 11 },
            min: Math.floor(zMin - zPad),
            max: Math.ceil(zMax + zPad),
            axisLabel: { color: textColor, fontSize: 11, showMaxLabel: false },
            axisLine: { show: true, lineStyle: { color: lineColor } },
            splitLine: { lineStyle: { color: gridColor } },
        },
        series,
    }
}

function renderChart() {
    if (!chart) return
    chart.setOption(buildOption(), true)
}

onMounted(async () => {
    if (chartRef.value) {
        chart = echarts.init(chartRef.value)
        // 点击图中对象 → 高亮同步到三维（来源记为二维侧）
        chart.on('click', (params: any) => {
            if (params?.seriesId && params.seriesId !== '__section_highlight__') {
                sectionStore.setHighlighted(String(params.seriesId), '2d')
            }
        })
        resizeObserver = new ResizeObserver(() => chart?.resize())
        resizeObserver.observe(chartRef.value)
    }
    // 打开剖面页签即可看图，不强依赖三维开关
    if (!result.value) await sectionStore.ensureLoaded()
    renderChart()
})

onUnmounted(() => {
    resizeObserver?.disconnect()
    chart?.dispose()
    chart = null
})

// 环数据 / 显隐 / 透明度 / 高亮任一变化都整图重绘（27 环量级，开销可忽略）
watch(
    () => [result.value, objectStates.value, highlightedObjectCode.value] as const,
    () => { renderChart() },
    { deep: true },
)
</script>

<style scoped>
.section-profile {
    width: min(1080px, 100%);
    height: 100%;
    display: grid;
    grid-template-columns: 176px minmax(300px, 1fr);
    gap: 14px;
    margin: 0 auto;
}

.object-list {
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 10px 12px;
    border-left: 2px solid #80603a;
    background: #151a16;
    overflow-y: auto;
}

.list-head {
    color: #6d766e;
    font: 8px Bahnschrift;
    letter-spacing: .13em;
    margin-bottom: 8px;
}

.object-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid transparent;
    background: transparent;
    color: #b9beb7;
    font-size: 11px;
    cursor: pointer;
    text-align: left;
}

.object-item:hover {
    background: #1b211c;
    color: #e5e1d6;
}

.object-item.highlighted {
    border-color: #356f7a;
    background: #16242a;
    color: #dff8ff;
}

.object-item.hidden {
    opacity: .45;
}

.color-chip {
    flex: none;
    width: 10px;
    height: 10px;
    border: 1px solid rgba(255, 255, 255, .25);
}

.object-name {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.object-area {
    font: 9px Bahnschrift;
    color: #8a938b;
}

.item-controls {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid #2b312c;
}

.ctl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 0;
    font-size: 10px;
    color: #9aa39b;
}

.ctl-row .el-slider {
    flex: 1;
    min-width: 0;
}

.ctl-note {
    margin-top: 8px;
    font-size: 9px;
    line-height: 1.6;
    color: #69736b;
}

.list-empty {
    margin: auto;
    color: #677068;
    font-size: 11px;
    text-align: center;
    line-height: 1.8;
}

.profile-chart {
    min-width: 0;
    height: 100%;
    background: #131815;
    border: 1px solid #29302a;
}
</style>
