/**
 * 标量色带（P5-3a）。
 *
 * 不引入 d3/colormap 依赖：用公开的控制点或多项式在本地生成色带。
 * - turbo 使用 Anton Mikhailov 的公开多项式近似；
 * - viridis / plasma 使用 matplotlib 公开色带的关键点线性插值；
 * - grayscale 为深灰→白，便于白底出图时仍可读。
 *
 * 所有函数只做纯计算，可在设置变化时调用；渲染循环里不重算。
 */
import type { ScalarRamp } from '@/api/visualPreferences'

export type Rgb = [number, number, number]

const VIRIDIS: Rgb[] = [
    [0.267, 0.005, 0.329], [0.282, 0.140, 0.458], [0.254, 0.265, 0.530],
    [0.207, 0.372, 0.553], [0.164, 0.471, 0.558], [0.128, 0.567, 0.551],
    [0.135, 0.659, 0.518], [0.267, 0.749, 0.441], [0.478, 0.821, 0.318],
    [0.741, 0.873, 0.150], [0.993, 0.906, 0.144],
]

const PLASMA: Rgb[] = [
    [0.050, 0.030, 0.528], [0.294, 0.011, 0.631], [0.492, 0.011, 0.658],
    [0.658, 0.134, 0.588], [0.798, 0.280, 0.470], [0.899, 0.422, 0.361],
    [0.973, 0.581, 0.254], [0.995, 0.745, 0.160], [0.988, 0.886, 0.145],
    [0.940, 0.975, 0.131],
]

function turbo(t: number): Rgb {
    const x = Math.min(1, Math.max(0, t))
    const r = 0.13572138 + 4.61539260 * x - 42.66032258 * x ** 2 + 132.13108234 * x ** 3
        - 152.94239396 * x ** 4 + 59.28637943 * x ** 5
    const g = 0.09140261 + 2.19418839 * x + 4.84296658 * x ** 2 - 14.18503333 * x ** 3
        + 4.27729857 * x ** 4 + 2.82956604 * x ** 5
    const b = 0.10667330 + 12.64194608 * x - 60.58204836 * x ** 2 + 110.36276771 * x ** 3
        - 89.90310912 * x ** 4 + 27.34824973 * x ** 5
    return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))]
}

function interpolate(points: Rgb[], t: number): Rgb {
    const x = Math.min(1, Math.max(0, t)) * (points.length - 1)
    const index = Math.min(points.length - 2, Math.floor(x))
    const local = x - index
    const a = points[index]
    const b = points[index + 1]
    return [
        a[0] + (b[0] - a[0]) * local,
        a[1] + (b[1] - a[1]) * local,
        a[2] + (b[2] - a[2]) * local,
    ]
}

function gray(t: number): Rgb {
    const v = 0.08 + Math.min(1, Math.max(0, t)) * 0.9
    return [v, v, v]
}

/** 连续色带取色，返回 0..1 的 RGB。 */
export function sampleRamp(ramp: ScalarRamp, t: number): Rgb {
    switch (ramp) {
        case 'viridis': return interpolate(VIRIDIS, t)
        case 'plasma': return interpolate(PLASMA, t)
        case 'grayscale': return gray(t)
        default: return turbo(t)
    }
}

/** 归一化标量值 → t；范围退化时返回 0。 */
export function normalizeValue(value: number, min: number, max: number): number {
    if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0
    return Math.min(1, Math.max(0, (value - min) / (max - min)))
}

/** 分级时把连续 t 吸附到档位中心；bins<=0 时保持连续。 */
export function quantize(t: number, bins: number): number {
    if (!bins || bins < 2) return t
    const clamped = Math.min(1 - 1e-9, Math.max(0, t))
    return (Math.floor(clamped * bins) + 0.5) / bins
}

/** 标量值 → CSS 颜色（用于图例、代表性对象色与悬停读数）。 */
export function scalarColorCss(ramp: ScalarRamp, value: number, min: number, max: number, bins = 0): string {
    const t = quantize(normalizeValue(value, min, max), bins)
    const [r, g, b] = sampleRamp(ramp, t)
    return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
}

function percent(value: number): string {
    return `${(Math.min(1, Math.max(0, value)) * 100).toFixed(2)}%`
}

/**
 * 生成图例渐变条的 CSS。分级时用硬分段，连续时用平滑渐变。
 */
export function rampCss(ramp: ScalarRamp, bins = 0): string {
    const count = bins >= 2 ? bins : 12
    const stops: string[] = []
    for (let index = 0; index < count; index += 1) {
        const t = bins >= 2 ? (index + 0.5) / count : index / (count - 1)
        const [r, g, b] = sampleRamp(ramp, t)
        const color = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
        if (bins >= 2) {
            stops.push(`${color} ${percent(index / count)}`, `${color} ${percent((index + 1) / count)}`)
        } else {
            stops.push(`${color} ${percent(t)}`)
        }
    }
    return `linear-gradient(90deg, ${stops.join(', ')})`
}

/** 图例 SVG 的色标（P6 白底出图可直接复用同一组色块）。 */
export function rampSvgStops(ramp: ScalarRamp, bins = 0): Array<{ offset: number; color: string }> {
    const count = bins >= 2 ? bins : 64
    const stops: Array<{ offset: number; color: string }> = []
    for (let index = 0; index < count; index += 1) {
        const t = bins >= 2 ? (index + 0.5) / count : index / (count - 1)
        const [r, g, b] = sampleRamp(ramp, t)
        const color = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
        if (bins >= 2) {
            stops.push({ offset: index / count, color }, { offset: (index + 1) / count, color })
        } else {
            stops.push({ offset: t, color })
        }
    }
    return stops
}
