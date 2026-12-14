<template>
    <div v-if="visible && info" class="scalar-legend" :class="settings.position" data-testid="scalar-legend">
        <div class="sc-head">
            <span>SCALAR BAR</span>
            <b>{{ info.attributeLabel }}</b>
        </div>
        <svg class="sc-svg" :width="SVG_WIDTH" :height="SVG_HEIGHT" role="img"
            :aria-label="`${info.attributeLabel} 色带图例`">
            <defs>
                <linearGradient id="scalar-ramp-gradient" x1="0" y1="0" x2="1" y2="0">
                    <stop v-for="stop in stops" :key="`${stop.offset}-${stop.color}`"
                        :offset="stop.offset" :stop-color="stop.color" />
                </linearGradient>
            </defs>
            <rect x="0" y="0" :width="SVG_WIDTH" :height="BAR_HEIGHT" rx="2" fill="url(#scalar-ramp-gradient)" />
            <g v-for="tick in ticks" :key="tick.t">
                <line :x1="tick.x" :y1="BAR_HEIGHT" :x2="tick.x" :y2="BAR_HEIGHT + 4"
                    stroke="#8fa6bd" stroke-width="1" />
                <text :x="tick.x" :y="BAR_HEIGHT + 14" fill="#b9cbe0" font-size="8"
                    :text-anchor="tick.anchor">{{ tick.label }}</text>
            </g>
        </svg>
        <div class="sc-meta">
            <span>{{ info.unit || '—' }}</span>
            <span>{{ rangeLabel }}</span>
            <span>{{ info.bins >= 2 ? `${info.bins} 级` : '连续' }}</span>
        </div>
        <div class="sc-note">{{ info.note }}</div>
    </div>
</template>

<script setup lang="ts">
/**
 * 场景内标量色带图例（P5-3a）。
 *
 * - 纯 SVG，不依赖图表库；渐变条与刻度可被 P6 白底出图直接复用。
 * - 位置在右下角，避让右侧分析面板与顶部工具箱；左下/右上作为可选位置。
 * - `toSvg()` 暴露独立 SVG 字符串，P6 导出白底图时无需再解析 DOM。
 */
import { computed } from 'vue'
import type { ScalarLegendInfo } from '@/three/managers/ScalarColoringManager'
import type { ScalarLegendSettings } from '@/api/visualPreferences'
import { rampSvgStops } from '@/three/colorRamps'

const props = defineProps<{
    visible: boolean
    info: ScalarLegendInfo | null
    settings: ScalarLegendSettings
}>()

const SVG_WIDTH = 180
const BAR_HEIGHT = 14
const SVG_HEIGHT = 34

const stops = computed(() => props.info ? rampSvgStops(props.info.ramp, props.info.bins) : [])

function format(value: number): string {
    const decimals = props.settings.decimals
    const scale = 10 ** decimals
    return String(Math.round(value * scale) / scale)
}

const ticks = computed(() => {
    if (!props.info) return []
    const { min, max } = props.info
    const middle = min + (max - min) / 2
    const values = [min, middle, max]
    return values.map((value, index) => {
        const x = (index / (values.length - 1)) * SVG_WIDTH
        return {
            t: index,
            x,
            label: format(value),
            anchor: index === 0 ? 'start' : index === values.length - 1 ? 'end' : 'middle',
        }
    })
})

const rangeLabel = computed(() => {
    if (!props.info) return ''
    return props.info.rangeMode === 'locked' ? '范围锁定' : '范围自动'
})

/** 独立 SVG 文本（白底出图预留；本轮不直接导出 PNG）。 */
function toSvg(): string {
    if (!props.info) return ''
    const info = props.info
    const gradient = stops.value.map(stop =>
        `<stop offset="${(stop.offset * 100).toFixed(2)}%" stop-color="${stop.color}"/>`).join('')
    const labels = ticks.value.map(tick =>
        `<text x="${tick.x}" y="${BAR_HEIGHT + 14}" fill="#334155" font-size="8" text-anchor="${tick.anchor}">${tick.label}</text>`).join('')
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${SVG_HEIGHT + 26}">`
        + `<defs><linearGradient id="ramp" x1="0" y1="0" x2="1" y2="0">${gradient}</linearGradient></defs>`
        + `<rect width="${SVG_WIDTH}" height="${BAR_HEIGHT}" rx="2" fill="url(#ramp)"/>${labels}`
        + `<text x="0" y="${SVG_HEIGHT + 18}" fill="#334155" font-size="9">`
        + `${escapeXml(info.attributeLabel)} (${escapeXml(info.unit || '—')}) · ${escapeXml(rangeLabel.value)}</text></svg>`
}

function escapeXml(value: string): string {
    return value.replace(/[<>&"']/g, character => ({
        '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
    }[character] ?? character))
}

defineExpose({ toSvg })
</script>

<style scoped>
.scalar-legend {
    position: absolute;
    z-index: 9;
    width: 208px;
    padding: 8px 11px 9px;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: rgba(10, 17, 29, .92);
    backdrop-filter: blur(8px);
    box-shadow: 0 10px 26px rgba(0, 0, 0, .35);
    color: #cfdcea;
}

.scalar-legend.bottom-right {
    right: 12px;
    bottom: 44px;
}

.scalar-legend.bottom-left {
    left: 12px;
    bottom: 44px;
}

.scalar-legend.top-right {
    right: 64px;
    top: 12px;
}

.sc-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
}

.sc-head span {
    font: 8px Bahnschrift, sans-serif;
    letter-spacing: .14em;
    color: #57def4;
}

.sc-head b {
    font-size: 10px;
    color: #e8f0fa;
    font-weight: 500;
}

.sc-svg {
    display: block;
    width: 100%;
    height: auto;
}

.sc-meta {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    margin-top: 4px;
    font-size: 9px;
    color: #8fa6bd;
}

.sc-note {
    margin-top: 4px;
    font-size: 8.5px;
    line-height: 1.5;
    color: #6f8aa6;
}
</style>
