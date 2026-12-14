/**
 * 工作台「统计」纯函数聚合（P6）。
 *
 * 口径：
 * - 地质对象 = 当前版本地层类资产数；
 * - 地层数 = 按该版目录地层名称去重（存在正式层位编码时用编码）；
 * - 钻孔 / 层段 = 当前选择的实测孔快照（版本原生快照或全量实测资源，界面显式标注，不混用）；
 * - 层厚 = bottomDepthM − topDepthM（不是响应里的 thicknessM 缓存字段）；
 * - 孔口高程 = collarZM；
 * - 非有限值计缺失，真实 0 作为有效样本入箱；
 * - 直方图分箱总数恒等于有效样本数（空样本 0 箱；常量样本集中到单箱但计数不变）。
 */
import type { JavaAssetView } from '@/api/javaAssets'
import type { JavaBorehole } from '@/api/overview'
import { filterStratumAssets, stratumLayerKey } from '@/domain/geology'

export type StatisticsSource = 'SNAPSHOT' | 'RESOURCE'
export type StatisticsUnit = 'm' | 'cm'

export interface HistogramBin {
    index: number
    start: number
    end: number
    label: string
    count: number
}

export interface HistogramResult {
    /** 分箱列表；空样本为空数组 */
    bins: HistogramBin[]
    /** 与 bins 对齐的计数 */
    counts: number[]
    /** 分箱总数（必须等于 validCount） */
    binTotal: number
    validCount: number
    missingCount: number
    /** 有效样本最小/最大值（显示单位；无样本为 null） */
    min: number | null
    max: number | null
    /** 常量样本（min === max）只生成 1 个箱，计数仍等于有效样本数 */
    degenerate: boolean
    unit: StatisticsUnit
    unitScale: number
}

export interface StatisticsKpi {
    strataObjects: number | null
    strataLayers: number | null
    boreholes: number | null
    segments: number | null
}

export interface StatisticsDerived {
    kpis: StatisticsKpi
    thickness: HistogramResult
    elevation: HistogramResult
    strataAssets: JavaAssetView[]
    source: StatisticsSource
    unit: StatisticsUnit
    binCount: number
    segmentMissing: number
    collarMissing: number
}

const clampBinCount = (value: unknown) => {
    const n = Math.round(Number(value))
    return Number.isFinite(n) ? Math.min(40, Math.max(1, n)) : 8
}

function formatNumber(value: number, step: number): string {
    const absStep = Math.abs(step)
    if (absStep >= 1) return value.toFixed(0)
    if (absStep >= 0.1) return value.toFixed(1)
    if (absStep >= 0.01) return value.toFixed(2)
    return value.toFixed(3)
}

/** 通用直方图：按显示单位分箱，最大样本落最后一箱。 */
export function buildHistogram(
    rawValues: unknown[],
    binCountInput: number,
    unit: StatisticsUnit = 'm',
): HistogramResult {
    const binCount = clampBinCount(binCountInput)
    const unitScale = unit === 'cm' ? 100 : 1
    const values: number[] = []
    let missingCount = 0
    for (const item of rawValues) {
        if (typeof item === 'number' && Number.isFinite(item)) {
            values.push(item * unitScale)
        } else {
            missingCount += 1
        }
    }
    const validCount = values.length
    if (!validCount) {
        return {
            bins: [], counts: [], binTotal: 0, validCount: 0, missingCount,
            min: null, max: null, degenerate: false, unit, unitScale,
        }
    }
    const min = Math.min(...values)
    const max = Math.max(...values)
    const suffix = unit
    if (!(max - min > 1e-12)) {
        const label = `${formatNumber(min, 1)} ${suffix}`
        const bin: HistogramBin = { index: 0, start: min, end: max, label, count: validCount }
        return {
            bins: [bin], counts: [validCount], binTotal: validCount, validCount, missingCount,
            min, max, degenerate: true, unit, unitScale,
        }
    }
    const step = (max - min) / binCount
    const counts = new Array<number>(binCount).fill(0)
    for (const value of values) {
        const index = Math.min(binCount - 1, Math.max(0, Math.floor((value - min) / step)))
        counts[index] += 1
    }
    const bins: HistogramBin[] = counts.map((count, index) => {
        const start = min + step * index
        const end = index === binCount - 1 ? max : start + step
        return {
            index,
            start,
            end,
            label: `${formatNumber(start, step)}–${formatNumber(end, step)}`,
            count,
        }
    })
    const binTotal = counts.reduce((sum, count) => sum + count, 0)
    return {
        bins, counts, binTotal, validCount, missingCount,
        min, max, degenerate: false, unit, unitScale,
    }
}

/**
 * 严格数值解析：null / undefined / 空串 / 非有限数都视为缺失，
 * 不能用 Number(null)=0 把“字段缺失”误当成真实 0。
 */
function finiteOrNull(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'string' && raw.trim() === '') return null
    if (typeof raw === 'boolean') return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
}

/** 从钻孔快照提取层厚样本：bottomDepthM − topDepthM；缺失字段计 missing。 */
export function extractThicknessSamples(boreholes: JavaBorehole[]): { values: Array<number | null>; missing: number } {
    const values: Array<number | null> = []
    let missing = 0
    for (const hole of Array.isArray(boreholes) ? boreholes : []) {
        const segments = Array.isArray(hole?.segments) ? hole.segments : []
        for (const segment of segments) {
            if (!segment || typeof segment !== 'object') {
                values.push(null)
                missing += 1
                continue
            }
            const top = finiteOrNull((segment as any).topDepthM)
            const bottom = finiteOrNull((segment as any).bottomDepthM)
            if (top !== null && bottom !== null) {
                values.push(bottom - top)
            } else {
                values.push(null)
                missing += 1
            }
        }
    }
    return { values, missing }
}

/** 从钻孔快照提取孔口高程样本：collarZM；缺失计 missing（0 为有效值）。 */
export function extractCollarSamples(boreholes: JavaBorehole[]): { values: Array<number | null>; missing: number } {
    const values: Array<number | null> = []
    let missing = 0
    for (const hole of Array.isArray(boreholes) ? boreholes : []) {
        const value = finiteOrNull((hole as any)?.collarZM)
        if (value !== null) values.push(value)
        else {
            values.push(null)
            missing += 1
        }
    }
    return { values, missing }
}

export function countSegments(boreholes: JavaBorehole[]): number {
    return (Array.isArray(boreholes) ? boreholes : []).reduce(
        (sum, hole) => sum + (Array.isArray(hole?.segments) ? hole.segments.length : 0), 0)
}

export function uniqueStratumCount(assets: JavaAssetView[]): number {
    const keys = new Set(filterStratumAssets(assets).map(asset => stratumLayerKey(asset)))
    return keys.size
}

export interface ComputeStatisticsInput {
    assets: JavaAssetView[] | null | undefined
    boreholes: JavaBorehole[] | null | undefined
    source?: StatisticsSource
    unit?: StatisticsUnit
    binCount?: number
    /** 资产接口是否失败：失败时对象/地层 KPI 为 null，不伪造 0 */
    assetsFailed?: boolean
    /** 钻孔接口是否失败：失败时孔/层段 KPI 与直方图为 null/空并带错误 */
    boreholesFailed?: boolean
}

export interface StatisticsComputed {
    kpis: {
        strataObjects: number | null
        strataLayers: number | null
        boreholes: number | null
        segments: number | null
    }
    strataAssets: JavaAssetView[]
    thickness: HistogramResult
    elevation: HistogramResult
    source: StatisticsSource
    unit: StatisticsUnit
    binCount: number
}

export function computeStatistics(input: ComputeStatisticsInput): StatisticsComputed {
    const source: StatisticsSource = input.source === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT'
    const unit: StatisticsUnit = input.unit === 'cm' ? 'cm' : 'm'
    const binCount = clampBinCount(input.binCount)
    const strataAssets = filterStratumAssets(input.assets ?? [])
    const holes = Array.isArray(input.boreholes) ? input.boreholes : []

    const thicknessSamples = extractThicknessSamples(holes)
    const collarSamples = extractCollarSamples(holes)
    const thicknessRaw = Array.isArray(input.boreholes) ? thicknessSamples.values : []
    const collarRaw = Array.isArray(input.boreholes) ? collarSamples.values : []
    // missing 计数：若接口失败不把失败当缺失样本（显示为空/错误）
    const thickness = buildHistogram(thicknessRaw, binCount, unit)
    const elevation = buildHistogram(collarRaw, binCount, unit)
    if (!Array.isArray(input.boreholes) || input.boreholesFailed) {
        thickness.missingCount = 0
        elevation.missingCount = 0
    }

    return {
        kpis: {
            strataObjects: input.assetsFailed ? null : strataAssets.length,
            strataLayers: input.assetsFailed ? null : uniqueStratumCount(strataAssets),
            boreholes: input.boreholesFailed || !Array.isArray(input.boreholes) ? null : holes.length,
            segments: input.boreholesFailed || !Array.isArray(input.boreholes) ? null : countSegments(holes),
        },
        strataAssets,
        thickness,
        elevation,
        source,
        unit,
        binCount,
    }
}
