<template>
    <div ref="chartRef" class="paper-section-chart" data-testid="paper-section-chart"></div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import type { SectionObject, SectionResult } from '@/types'
import type { JavaBorehole } from '@/api/overview'

/**
 * 论文图 5-6 的二维剖面（ECharts，白色印刷主题）。
 *
 * 数据与工作台剖面填充完全同源：`SectionResult.objects[].rings[].vertices`
 * 的 (沿线距离 s, 真实标高 z) 直接绘制，不再二次插值；
 * 钻孔柱来自同一版本的钻孔快照，按剖面线投影到 (s, z) 平面。
 */
const props = defineProps<{
    result: SectionResult | null
    boreholes: JavaBorehole[]
    line: { a: { x: number; y: number }; b: { x: number; y: number }; corridorHalfWidthM: number }
}>()

const chartRef = ref<HTMLDivElement>()
let chart: echarts.ECharts | null = null
let resizeObserver: ResizeObserver | null = null

const PAPER = {
    bg: '#ffffff',
    ink: '#111111',
    ink2: '#444444',
    rule: '#9a9a9a',
    grid: '#e6e6e6',
    borehole: '#3a3f46',
}

interface SectionHole {
    name: string
    s: number
    collar: number
    segments: Array<{ top: number; bottom: number; color: string }>
}

/** 剖面线坐标系下的钻孔投影（只保留走廊内的孔） */
function projectBoreholes(): SectionHole[] {
    const { a, b } = props.line
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (length < 1) return []
    const ux = dx / length
    const uy = dy / length
    const holes: SectionHole[] = []
    for (const hole of props.boreholes) {
        const vx = hole.xM - a.x
        const vy = hole.yM - a.y
        const s = vx * ux + vy * uy
        if (s < -50 || s > length + 50) continue
        const t = Math.abs(vx * uy - vy * ux)
        if (t > props.line.corridorHalfWidthM) continue
        holes.push({
            name: hole.code || hole.name,
            s,
            collar: hole.collarZM,
            segments: (hole.segments ?? []).map(segment => ({
                top: segment.topElevationM ?? hole.collarZM - segment.topDepthM,
                bottom: segment.bottomElevationM ?? hole.collarZM - segment.bottomDepthM,
                color: segment.colorHex || PAPER.borehole,
            })),
        })
    }
    return holes.sort((x, y) => x.s - y.s)
}

function ringPath(object: SectionObject, api: any): string {
    const parts: string[] = []
    for (const ring of object.rings) {
        if (!ring.vertices || ring.vertices.length < 3) continue
        const points = ring.vertices.map(([s, z]) => api.coord([s, z]))
        parts.push(points.map((point: number[], index: number) =>
            `${index === 0 ? 'M' : 'L'}${point[0].toFixed(2)} ${point[1].toFixed(2)}`).join(' ') + ' Z')
    }
    return parts.join(' ')
}

function buildOption(): echarts.EChartsOption {
    const data = props.result
    if (!data) {
        return { backgroundColor: PAPER.bg }
    }
    const [zMin, zMax] = data.zRangeM
    const zPad = Math.max(1, (zMax - zMin) * 0.012)
    const holes = projectBoreholes()

    const objectSeries: echarts.CustomSeriesOption[] = data.objects.map(object => ({
        id: object.objectCode,
        name: object.name,
        type: 'custom',
        silent: true,
        renderItem: (_params, api) => ({
            type: 'path',
            shape: { pathData: ringPath(object, api) },
            style: {
                fill: object.colorHex,
                opacity: 0.96,
                stroke: 'rgba(0,0,0,0.28)',
                lineWidth: 0.5,
            },
        }),
        data: [object.rings[0]?.vertices[0] ?? [0, zMin]],
        encode: { x: 0, y: 1 },
        clip: true,
        z: 2,
    }))

    const barWidth = 7
    const boreholeSeries: echarts.CustomSeriesOption[] = holes.flatMap(hole =>
        hole.segments.map(segment => ({
            name: hole.name,
            type: 'custom' as const,
            silent: true,
            renderItem: (_params: any, api: any) => {
                const top = api.coord([hole.s, segment.top])
                const bottom = api.coord([hole.s, segment.bottom])
                return {
                    type: 'rect',
                    shape: {
                        x: top[0] - barWidth / 2,
                        y: top[1],
                        width: barWidth,
                        height: Math.max(1, bottom[1] - top[1]),
                    },
                    style: { fill: segment.color, stroke: PAPER.bg, lineWidth: 0.3, opacity: 0.95 },
                }
            },
            data: [[hole.s, segment.top]],
            encode: { x: 0, y: 1 },
            clip: true,
            z: 3,
        })))

    const collarSeries: echarts.CustomSeriesOption = {
        id: 'collar-labels',
        name: '孔口',
        type: 'custom',
        silent: true,
        renderItem: (params, api) => {
            const hole = holes[params.dataIndex]
            if (!hole) return null
            const point = api.coord([hole.s, hole.collar])
            return {
                type: 'text',
                style: {
                    text: hole.name,
                    x: point[0],
                    y: point[1] - 4,
                    fill: PAPER.ink2,
                    fontSize: 9,
                    fontFamily: 'Inter, "Noto Sans SC", sans-serif',
                    align: 'center',
                },
            }
        },
        data: holes.map((_, index) => index),
        z: 4,
    }

    return {
        animation: false,
        backgroundColor: PAPER.bg,
        grid: { left: 70, right: 30, top: 28, bottom: 46 },
        xAxis: {
            type: 'value',
            min: 0,
            max: Math.round(data.lengthM),
            name: '沿线距离 (m)',
            nameLocation: 'middle',
            nameGap: 30,
            nameTextStyle: { color: PAPER.ink2, fontSize: 11, fontFamily: 'Inter, "Noto Sans SC", sans-serif' },
            axisLabel: { color: PAPER.ink2, fontSize: 10, fontFamily: 'Inter, "Noto Sans SC", sans-serif' },
            axisLine: { lineStyle: { color: PAPER.rule } },
            splitLine: { lineStyle: { color: PAPER.grid } },
        },
        yAxis: {
            type: 'value',
            min: Math.floor(zMin - zPad),
            max: Math.ceil(zMax + zPad),
            name: '真实标高 (m)',
            nameTextStyle: { color: PAPER.ink2, fontSize: 11, fontFamily: 'Inter, "Noto Sans SC", sans-serif' },
            axisLabel: { color: PAPER.ink2, fontSize: 10, fontFamily: 'Inter, "Noto Sans SC", sans-serif' },
            axisLine: { show: true, lineStyle: { color: PAPER.rule } },
            splitLine: { lineStyle: { color: PAPER.grid } },
        },
        series: [...objectSeries, ...boreholeSeries, collarSeries],
    }
}

function render() {
    if (!chart) return
    chart.setOption(buildOption(), true)
}

/**
 * 离屏导出：新建 1920×1080 实例渲染，2× 超采样后下采样到目标尺寸。
 * 不改变页面上的图表尺寸与滚动位置。
 */
async function capturePng(width = 1920, height = 1080, pixelRatio = 2): Promise<string | null> {
    if (!props.result) return null
    const host = document.createElement('div')
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;`
    document.body.appendChild(host)
    const offscreen = echarts.init(host, undefined, { renderer: 'canvas', width, height })
    try {
        offscreen.setOption(buildOption(), true)
        const raw = offscreen.getDataURL({
            type: 'png',
            pixelRatio,
            backgroundColor: PAPER.bg,
            excludeComponents: ['toolbox'],
        })
        if (pixelRatio === 1) return raw
        const image = await loadImage(raw)
        if (!image) return raw
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) return raw
        context.fillStyle = PAPER.bg
        context.fillRect(0, 0, width, height)
        context.imageSmoothingEnabled = true
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, 0, 0, width, height)
        return canvas.toDataURL('image/png')
    } finally {
        offscreen.dispose()
        host.remove()
    }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => resolve(null)
        image.src = src
    })
}

onMounted(() => {
    if (!chartRef.value) return
    chart = echarts.init(chartRef.value)
    render()
    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => chart?.resize())
        resizeObserver.observe(chartRef.value)
    }
})

onUnmounted(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
    chart?.dispose()
    chart = null
})

watch(() => [props.result, props.boreholes, props.line] as const, render, { deep: true })

defineExpose({ capturePng, resize: () => chart?.resize() })
</script>

<style scoped>
.paper-section-chart {
    width: 100%;
    height: 100%;
    min-height: 0;
    background: #ffffff;
}
</style>
