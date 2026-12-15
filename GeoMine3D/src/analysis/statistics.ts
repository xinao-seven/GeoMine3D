/**
 * 工作台「统计」纯函数聚合（P6a，方案 §2 / §5）。
 *
 * 口径（与 Java `/api/v1` 元数据一一对应，不下载 GLB/位移二进制、不触发分析）：
 * - 地层：assets 经 domain/geology.ts 过滤，按 kind 计显式/隐式/其他，层位去重与目录；
 * - 钻孔：boreholes?scope=RESOURCE（默认全量）或冻结快照，孔/段/孔深/孔口高程/层厚；
 * - 层厚 = bottomDepthM − topDepthM（不使用 thicknessM 缓存字段）；
 *   负厚标异常并排除出直方图；真实 0 为有效样本且计零厚段；缺失/非有限不入箱；
 * - 直方图：默认 8 箱，以米计算等宽左闭右开，末箱含最大值；单位换算只影响展示；
 *   同值（min === max）合一箱，计数仍守恒；空数组 0 箱；
 * - 工程：auxiliary-models 按 roadway / workingFace 分组，列 shiftM / shiftApplied；
 * - 沉陷：settlement-fields 元数据与各期 maxSubsidenceM / affectedVertices（模拟数据）。
 */
import type { JavaAssetView, Auxiliary } from '@/api/javaAssets'
import type { JavaProjectInfo, JavaVersionInfo } from '@/api/javaClient'
import type { JavaBorehole } from '@/api/overview'
import type { SettlementFieldSummary } from '@/api/settlement'
import {
    filterStratumAssets,
    summarizeStratumAssets,
    stratumLayerKey,
    type StratumSummary,
} from '@/domain/geology'

export type StatisticsSource = 'SNAPSHOT' | 'RESOURCE'
export type StatisticsUnit = 'm' | 'cm'
export type StatisticsViewId = 'mine' | 'holes' | 'strata' | 'engineering'
export type BinKind = 'elevation' | 'thickness'

export interface HistogramBin {
    index: number
    /** 展示单位箱下限（含） */
    start: number
    /** 展示单位箱上限（末箱含最大值） */
    end: number
    /** 米制箱下限（含） */
    startM: number
    /** 米制箱上限（末箱含最大值） */
    endM: number
    label: string
    count: number
}

export interface HistogramResult {
    bins: HistogramBin[]
    counts: number[]
    binTotal: number
    validCount: number
    missingCount: number
    min: number | null
    max: number | null
    mean: number | null
    degenerate: boolean
    unit: StatisticsUnit
    unitScale: number
}

export interface SampleSeries {
    values: number[]
    missing: number
}

export interface ThicknessSamples extends SampleSeries {
    negative: number
    zero: number
}

export interface HoleSegmentRow {
    id: string
    sequenceNo: number | null
    layerName: string
    assetCode: string | null
    topDepthM: number | null
    bottomDepthM: number | null
    /** bottomDepthM − topDepthM；任一缺失为 null，负厚保留原值并标异常 */
    thicknessM: number | null
    missingThickness: boolean
    negativeThickness: boolean
    zeroThickness: boolean
    topElevationM: number | null
    bottomElevationM: number | null
    colorHex: string | null
    sourceRef: string
}

export interface HoleRow {
    id: string
    code: string
    name: string
    xM: number | null
    yM: number | null
    collarZM: number | null
    totalDepthM: number | null
    surfaceZM: number | null
    sourceVersionId: string | null
    sourceRef: string
    segments: HoleSegmentRow[]
    /** 原始层段数（筛选后用于展示命中/原始） */
    totalSegmentCount: number
    segmentCount: number
    /** segments 缺失（非数组或空数组）单列数据不全 */
    segmentsIncomplete: boolean
    coordinateMissing: boolean
    collarMissing: boolean
    depthMissing: boolean
}

export interface HolesAnalysis {
    available: boolean
    source: StatisticsSource
    unit: StatisticsUnit
    binCount: number
    count: number
    segmentCount: number
    rows: HoleRow[]
    incompleteHoles: string[]
    sourceVersionIds: string[]
    sourceVersion: string | null
    depth: {
        validCount: number
        missingCount: number
        sum: number
        mean: number | null
        min: number | null
        max: number | null
    }
    collar: {
        validCount: number
        missingCount: number
        min: number | null
        max: number | null
        mean: number | null
    }
    thickness: {
        validCount: number
        missingCount: number
        negativeCount: number
        zeroCount: number
        min: number | null
        max: number | null
        mean: number | null
    }
    xy: {
        validCount: number
        missingCount: number
        xMin: number | null
        xMax: number | null
        yMin: number | null
        yMax: number | null
        points: Array<{ code: string; xM: number; yM: number }>
    }
    elevationHistogram: HistogramResult
    thicknessHistogram: HistogramResult
}

export interface EngineeringAssetRow {
    id: string
    kind: string
    kindGroup: 'roadway' | 'workingFace' | 'other'
    code: string
    shiftM: number | null
    shiftApplied: boolean | null
    shiftMissing: boolean
}

export interface EngineeringGroup {
    count: number
    rows: EngineeringAssetRow[]
}

export interface EngineeringSummary {
    available: boolean
    total: number
    roadways: EngineeringGroup
    workingFaces: EngineeringGroup
    other: EngineeringGroup
    rows: EngineeringAssetRow[]
}

export interface SettlementStageRow {
    index: number
    months: number | null
    label: string
    maxSubsidenceM: number | null
    affectedVertices: number | null
    progress: number | null
    missingValue: boolean
    missingAffected: boolean
}

export interface SettlementFieldRow {
    id: string
    fieldName: string
    dataKind: string
    declaration: string
    simulated: boolean
    stageCount: number | null
    layerCount: number | null
    vertexCount: number | null
    maxSubsidenceM: number | null
    dataSha256: string
    manifestSha256: string
    stages: SettlementStageRow[]
    stagesMissing: boolean
}

export interface SettlementSummary {
    available: boolean
    fields: SettlementFieldRow[]
    count: number
}

export interface StatisticsBundleInput {
    source?: StatisticsSource
    unit?: StatisticsUnit
    binCount?: number
    project?: JavaProjectInfo | null
    version?: JavaVersionInfo | null
    assets?: JavaAssetView[] | null
    boreholes?: JavaBorehole[] | null
    auxiliary?: Auxiliary[] | null
    settlementFields?: SettlementFieldSummary[] | null
}

export interface StatisticsBundle {
    source: StatisticsSource
    unit: StatisticsUnit
    binCount: number
    project: JavaProjectInfo | null
    version: JavaVersionInfo | null
    sourceVersionIds: string[]
    sourceVersion: string | null
    assetsAvailable: boolean
    boreholesAvailable: boolean
    auxiliaryAvailable: boolean
    settlementAvailable: boolean
    strata: StratumSummary
    holes: HolesAnalysis
    engineering: EngineeringSummary
    settlement: SettlementSummary
    mine: {
        strataObjects: number | null
        strataLayers: number | null
        boreholes: number | null
        segments: number | null
        roadways: number | null
        workingFaces: number | null
        settlementFields: number | null
        explicitStratum: number | null
        implicitStratum: number | null
        otherStratum: number | null
        hashesComplete: number | null
        sharedGeometry: number | null
        unidentifiedStratum: number | null
    }
}

const clampBinCount = (value: unknown) => {
    const n = Math.round(Number(value))
    return Number.isFinite(n) ? Math.min(40, Math.max(1, n)) : 8
}

/** 严格数值解析：null / undefined / 空串 / 布尔 / 非有限数 → null；真实 0 保留。 */
export function parseFiniteNumber(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
    if (typeof raw === 'string') {
        const text = raw.trim()
        if (!text) return null
        const value = Number(text)
        return Number.isFinite(value) ? value : null
    }
    return null
}

function trimmed(value: unknown): string {
    if (typeof value === 'string') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    return ''
}

function formatNumber(value: number, step: number): string {
    const absStep = Math.abs(step)
    if (absStep >= 100) return value.toFixed(0)
    if (absStep >= 10) return value.toFixed(1)
    if (absStep >= 1) return value.toFixed(2)
    if (absStep >= 0.1) return value.toFixed(2)
    return value.toFixed(3)
}

/** 通用直方图输入：按原值（米）分箱，非法值计缺失。 */
export function buildHistogram(
    rawValues: unknown[],
    binCountInput: number,
    unit: StatisticsUnit = 'm',
): HistogramResult {
    const values: number[] = []
    let missing = 0
    for (const item of Array.isArray(rawValues) ? rawValues : []) {
        const value = parseFiniteNumber(item)
        if (value === null) missing += 1
        else values.push(value)
    }
    return buildHistogramFromValues(values, missing, binCountInput, unit)
}

/**
 * 已知有效样本（米）与独立缺失计数时构建直方图。
 * 分箱在米制完成：左闭右开，末箱含最大值；展示时再乘 unitScale。
 */
export function buildHistogramFromValues(
    validValuesM: number[],
    missingCount: number,
    binCountInput: number,
    unit: StatisticsUnit = 'm',
): HistogramResult {
    const binCount = clampBinCount(binCountInput)
    const unitScale = unit === 'cm' ? 100 : 1
    const values = (Array.isArray(validValuesM) ? validValuesM : [])
        .filter(value => typeof value === 'number' && Number.isFinite(value))
    const validCount = values.length
    const missing = Math.max(0, Math.round(Number(missingCount) || 0))
    if (!validCount) {
        return {
            bins: [], counts: [], binTotal: 0, validCount: 0, missingCount: missing,
            min: null, max: null, mean: null, degenerate: false, unit, unitScale,
        }
    }
    const minM = Math.min(...values)
    const maxM = Math.max(...values)
    const meanM = values.reduce((sum, value) => sum + value, 0) / validCount
    const displayMin = minM * unitScale
    const displayMax = maxM * unitScale
    const displayMean = meanM * unitScale
    if (!(maxM - minM > 1e-12)) {
        const label = `${formatNumber(displayMin, 1)} ${unit}`
        const bin: HistogramBin = {
            index: 0, start: displayMin, end: displayMax,
            startM: minM, endM: maxM, label, count: validCount,
        }
        return {
            bins: [bin], counts: [validCount], binTotal: validCount, validCount,
            missingCount: missing, min: displayMin, max: displayMax, mean: displayMean,
            degenerate: true, unit, unitScale,
        }
    }
    const stepM = (maxM - minM) / binCount
    const counts = new Array<number>(binCount).fill(0)
    for (const value of values) {
        const rawIndex = Math.floor((value - minM) / stepM)
        const index = Math.min(binCount - 1, Math.max(0, rawIndex))
        counts[index] += 1
    }
    const stepDisplay = stepM * unitScale
    const bins: HistogramBin[] = counts.map((count, index) => {
        const startM = minM + stepM * index
        const endM = index === binCount - 1 ? maxM : minM + stepM * (index + 1)
        const start = startM * unitScale
        const end = endM * unitScale
        return {
            index,
            start,
            end,
            startM,
            endM,
            label: `${formatNumber(start, stepDisplay)}–${formatNumber(end, stepDisplay)}`,
            count,
        }
    })
    const binTotal = counts.reduce((sum, count) => sum + count, 0)
    return {
        bins, counts, binTotal, validCount, missingCount: missing,
        min: displayMin, max: displayMax, mean: displayMean,
        degenerate: false, unit, unitScale,
    }
}

/** 孔口高程样本：每孔一个 collarZM；缺失/非有限计 missing，真实 0 有效。 */
export function extractCollarSamples(boreholes: JavaBorehole[] | null | undefined): SampleSeries {
    const values: number[] = []
    let missing = 0
    for (const hole of Array.isArray(boreholes) ? boreholes : []) {
        const value = parseFiniteNumber((hole as any)?.collarZM)
        if (value === null) missing += 1
        else values.push(value)
    }
    return { values, missing }
}

/**
 * 层厚样本：bottomDepthM − topDepthM，每段一个样本。
 * 负厚单独计 negative 且不进入 values；零厚计 zero 且仍是有效样本；缺失计 missing。
 */
export function extractThicknessSamples(boreholes: JavaBorehole[] | null | undefined): ThicknessSamples {
    const values: number[] = []
    let missing = 0
    let negative = 0
    let zero = 0
    for (const hole of Array.isArray(boreholes) ? boreholes : []) {
        const segments = Array.isArray((hole as any)?.segments) ? (hole as any).segments : []
        for (const segment of segments) {
            if (!segment || typeof segment !== 'object') {
                missing += 1
                continue
            }
            const top = parseFiniteNumber((segment as any).topDepthM)
            const bottom = parseFiniteNumber((segment as any).bottomDepthM)
            if (top === null || bottom === null) {
                missing += 1
                continue
            }
            const diff = bottom - top
            if (!Number.isFinite(diff)) {
                missing += 1
                continue
            }
            if (diff < 0) {
                negative += 1
                continue
            }
            if (diff === 0) {
                zero += 1
                values.push(0)
            } else {
                values.push(diff)
            }
        }
    }
    return { values, missing, negative, zero }
}

export function countSegments(boreholes: JavaBorehole[] | null | undefined): number {
    return (Array.isArray(boreholes) ? boreholes : []).reduce(
        (sum, hole) => sum + (Array.isArray((hole as any)?.segments) ? (hole as any).segments.length : 0), 0)
}

export function uniqueStratumCount(assets: JavaAssetView[] | null | undefined): number {
    const filtered = filterStratumAssets(assets)
    const keys = new Set(filtered.map((asset, index) => stratumLayerKey(asset as any, String(index))))
    return keys.size
}

function summarizeDepth(values: number[], missing: number) {
    const sum = values.reduce((acc, value) => acc + value, 0)
    return {
        validCount: values.length,
        missingCount: missing,
        sum,
        mean: values.length ? sum / values.length : null,
        min: values.length ? Math.min(...values) : null,
        max: values.length ? Math.max(...values) : null,
    }
}

/** 完整分析一套钻孔快照（纯函数，来源之间绝不混用）。 */
export function analyzeHoles(
    boreholes: JavaBorehole[] | null | undefined,
    options: { source?: StatisticsSource; unit?: StatisticsUnit; binCount?: number } = {},
): HolesAnalysis {
    const source: StatisticsSource = options.source === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT'
    const unit: StatisticsUnit = options.unit === 'cm' ? 'cm' : 'm'
    const binCount = clampBinCount(options.binCount)
    const available = Array.isArray(boreholes)
    const list = available ? boreholes as JavaBorehole[] : []

    const rows: HoleRow[] = []
    const sourceVersionSet = new Set<string>()
    const incompleteHoles: string[] = []
    const depthValues: number[] = []
    let depthMissing = 0
    const xyPoints: Array<{ code: string; xM: number; yM: number }> = []
    let xyMissing = 0
    let xMin = Infinity
    let xMax = -Infinity
    let yMin = Infinity
    let yMax = -Infinity

    list.forEach((rawHole, holeIndex) => {
        const hole: any = rawHole && typeof rawHole === 'object' ? rawHole : {}
        const code = trimmed(hole.code) || trimmed(hole.name) || `hole:${trimmed(hole.id) || holeIndex + 1}`
        const name = trimmed(hole.name) || code
        const xM = parseFiniteNumber(hole.xM)
        const yM = parseFiniteNumber(hole.yM)
        const collarZM = parseFiniteNumber(hole.collarZM)
        const totalDepthM = parseFiniteNumber(hole.totalDepthM)
        const surfaceZM = parseFiniteNumber(hole.surfaceZM)
        const versionId = trimmed(hole.modelVersionId)
        if (versionId) sourceVersionSet.add(versionId)

        const coordinateMissing = xM === null || yM === null
        if (coordinateMissing) {
            xyMissing += 1
        } else {
            xyPoints.push({ code, xM: xM as number, yM: yM as number })
            xMin = Math.min(xMin, xM as number)
            xMax = Math.max(xMax, xM as number)
            yMin = Math.min(yMin, yM as number)
            yMax = Math.max(yMax, yM as number)
        }
        const depthMissingFlag = totalDepthM === null
        if (depthMissingFlag) depthMissing += 1
        else depthValues.push(totalDepthM as number)

        const segmentsArray = Array.isArray(hole.segments) ? hole.segments : null
        const segmentsIncomplete = !segmentsArray || segmentsArray.length === 0
        if (segmentsIncomplete) incompleteHoles.push(code)
        const segments: HoleSegmentRow[] = (segmentsArray ?? []).map((rawSegment: any, segmentIndex: number) => {
            const segment: any = rawSegment && typeof rawSegment === 'object' ? rawSegment : {}
            const top = parseFiniteNumber(segment.topDepthM)
            const bottom = parseFiniteNumber(segment.bottomDepthM)
            const rawThickness = top !== null && bottom !== null ? bottom - top : null
            const thicknessValid = rawThickness !== null && Number.isFinite(rawThickness)
            const thicknessM = thicknessValid ? rawThickness : null
            const negativeThickness = thicknessValid && (rawThickness as number) < 0
            const zeroThickness = thicknessValid && !negativeThickness && Math.abs(rawThickness as number) < 1e-12
            return {
                id: trimmed(segment.id) || `${code}:seg:${segmentIndex + 1}`,
                sequenceNo: parseFiniteNumber(segment.sequenceNo),
                layerName: trimmed(segment.layerName) || '—',
                assetCode: trimmed(segment.assetCode) || null,
                topDepthM: top,
                bottomDepthM: bottom,
                thicknessM,
                missingThickness: thicknessM === null,
                negativeThickness,
                zeroThickness,
                topElevationM: parseFiniteNumber(segment.topElevationM),
                bottomElevationM: parseFiniteNumber(segment.bottomElevationM),
                colorHex: typeof segment.colorHex === 'string' ? segment.colorHex : null,
                sourceRef: trimmed(segment.sourceRef),
            }
        })

        rows.push({
            id: trimmed(hole.id) || `hole:${holeIndex + 1}`,
            code,
            name,
            xM,
            yM,
            collarZM,
            totalDepthM,
            surfaceZM,
            sourceVersionId: versionId || null,
            sourceRef: trimmed(hole.sourceRef),
            segments,
            totalSegmentCount: segments.length,
            segmentCount: segments.length,
            segmentsIncomplete,
            coordinateMissing,
            collarMissing: collarZM === null,
            depthMissing: depthMissingFlag,
        })
    })

    const collarSamples = extractCollarSamples(list)
    const thicknessSamples = extractThicknessSamples(list)
    const collarSum = collarSamples.values.reduce((sum, value) => sum + value, 0)
    const thicknessSum = thicknessSamples.values.reduce((sum, value) => sum + value, 0)
    const elevationHistogram = buildHistogramFromValues(
        collarSamples.values, collarSamples.missing, binCount, unit)
    const thicknessHistogram = buildHistogramFromValues(
        thicknessSamples.values, thicknessSamples.missing, binCount, unit)
    const sourceVersionIds = [...sourceVersionSet]
    return {
        available,
        source,
        unit,
        binCount,
        count: list.length,
        segmentCount: countSegments(list),
        rows,
        incompleteHoles,
        sourceVersionIds,
        sourceVersion: sourceVersionIds.length ? sourceVersionIds.join(',') : null,
        depth: summarizeDepth(depthValues, depthMissing),
        collar: {
            validCount: collarSamples.values.length,
            missingCount: collarSamples.missing,
            min: collarSamples.values.length ? Math.min(...collarSamples.values) : null,
            max: collarSamples.values.length ? Math.max(...collarSamples.values) : null,
            mean: collarSamples.values.length ? collarSum / collarSamples.values.length : null,
        },
        thickness: {
            validCount: thicknessSamples.values.length,
            missingCount: thicknessSamples.missing,
            negativeCount: thicknessSamples.negative,
            zeroCount: thicknessSamples.zero,
            min: thicknessSamples.values.length ? Math.min(...thicknessSamples.values) : null,
            max: thicknessSamples.values.length ? Math.max(...thicknessSamples.values) : null,
            mean: thicknessSamples.values.length ? thicknessSum / thicknessSamples.values.length : null,
        },
        xy: {
            validCount: xyPoints.length,
            missingCount: xyMissing,
            xMin: xyPoints.length ? xMin : null,
            xMax: xyPoints.length ? xMax : null,
            yMin: xyPoints.length ? yMin : null,
            yMax: xyPoints.length ? yMax : null,
            points: xyPoints,
        },
        elevationHistogram,
        thicknessHistogram,
    }
}

function binContains(valueM: number, bin: HistogramBin, isLast: boolean): boolean {
    if (!Number.isFinite(valueM)) return false
    if (bin.endM - bin.startM <= 1e-12) return Math.abs(valueM - bin.startM) <= 1e-9
    if (isLast) return valueM >= bin.startM - 1e-12 && valueM <= bin.endM + 1e-12
    return valueM >= bin.startM - 1e-12 && valueM < bin.endM - 1e-12
}

export interface HoleBinFilter {
    kind: BinKind
    binIndex: number
}

/**
 * 按直方图箱筛选孔表：
 * - 孔口高程箱：筛命中的孔，展开仍看全部层段；
 * - 层厚箱：仅列命中孔及命中层段（负厚不参与）；不修改全量统计卡片。
 */
export function filterHoleRows(
    analysis: HolesAnalysis,
    filter: HoleBinFilter | null | undefined,
): { rows: HoleRow[]; hitCount: number; totalCount: number; active: boolean } {
    const totalCount = analysis.rows.length
    if (!filter) return { rows: analysis.rows, hitCount: totalCount, totalCount, active: false }
    const histogram = filter.kind === 'elevation'
        ? analysis.elevationHistogram
        : analysis.thicknessHistogram
    const bin = histogram.bins[filter.binIndex]
    if (!bin) return { rows: analysis.rows, hitCount: totalCount, totalCount, active: false }
    const isLast = filter.binIndex === histogram.bins.length - 1
    if (filter.kind === 'elevation') {
        const rows = analysis.rows.filter(row =>
            row.collarZM !== null && binContains(row.collarZM, bin, isLast))
        return { rows, hitCount: rows.length, totalCount, active: true }
    }
    const rows: HoleRow[] = []
    for (const row of analysis.rows) {
        const matchedSegments = row.segments.filter(segment =>
            segment.thicknessM !== null && !segment.negativeThickness
            && binContains(segment.thicknessM, bin, isLast))
        if (!matchedSegments.length) continue
        rows.push({
            ...row,
            segments: matchedSegments,
            segmentCount: matchedSegments.length,
        })
    }
    return { rows, hitCount: rows.length, totalCount, active: true }
}

/** 工程辅助模型分组（不据文件推断巷道条数/长度/工作面个数/面积）。 */
export function summarizeAuxiliary(auxiliary: Auxiliary[] | null | undefined): EngineeringSummary {
    const available = Array.isArray(auxiliary)
    const list = available ? auxiliary as any[] : []
    const rows: EngineeringAssetRow[] = list.map((raw, index) => {
        const item: any = raw && typeof raw === 'object' ? raw : {}
        const kind = trimmed(item.kind)
        const kindLower = kind.toLowerCase()
        const kindGroup: EngineeringAssetRow['kindGroup'] =
            kindLower === 'roadway' || kindLower === 'roadways' ? 'roadway'
                : kindLower === 'workingface' || kindLower === 'working_face'
                    || kindLower === 'workingfaces' || kindLower === 'working_faces' ? 'workingFace'
                    : 'other'
        const shiftM = parseFiniteNumber(item.shiftM)
        return {
            id: trimmed(item.id) || `aux:${index + 1}`,
            kind,
            kindGroup,
            code: trimmed(item.code) || '（缺 code）',
            shiftM,
            shiftApplied: typeof item.shiftApplied === 'boolean' ? item.shiftApplied : null,
            shiftMissing: shiftM === null,
        }
    })
    return {
        available,
        total: rows.length,
        roadways: { count: rows.filter(row => row.kindGroup === 'roadway').length, rows: rows.filter(row => row.kindGroup === 'roadway') },
        workingFaces: { count: rows.filter(row => row.kindGroup === 'workingFace').length, rows: rows.filter(row => row.kindGroup === 'workingFace') },
        other: { count: rows.filter(row => row.kindGroup === 'other').length, rows: rows.filter(row => row.kindGroup === 'other') },
        rows,
    }
}

export function summarizeSettlementFields(fields: SettlementFieldSummary[] | null | undefined): SettlementSummary {
    const available = Array.isArray(fields)
    const list = available ? fields as any[] : []
    const rows: SettlementFieldRow[] = list.map((raw, index) => {
        const field: any = raw && typeof raw === 'object' ? raw : {}
        const stagesRaw = Array.isArray(field.stages) ? field.stages : []
        const stages: SettlementStageRow[] = stagesRaw.map((rawStage: any, stageOffset: number) => {
            const stage: any = rawStage && typeof rawStage === 'object' ? rawStage : {}
            const months = parseFiniteNumber(stage.months)
            const max = parseFiniteNumber(stage.maxSubsidenceM)
            const affected = parseFiniteNumber(stage.affectedVertices)
            const idx = parseFiniteNumber(stage.index)
            return {
                index: idx !== null ? idx : stageOffset,
                months,
                label: trimmed(stage.label) || (months !== null ? `${months} 个月` : `阶段 ${stageOffset + 1}`),
                maxSubsidenceM: max,
                affectedVertices: affected,
                progress: parseFiniteNumber(stage.progress),
                missingValue: months === null || max === null,
                missingAffected: affected === null,
            }
        }).sort((a: SettlementStageRow, b: SettlementStageRow) => a.index - b.index)
        const stageMaxes = stages.map(stage => stage.maxSubsidenceM).filter((v): v is number => v !== null)
        const maxSubsidenceM = parseFiniteNumber(field.maxSubsidenceM)
            ?? (stageMaxes.length ? Math.max(...stageMaxes) : null)
        const dataKind = trimmed(field.dataKind)
        const declaration = trimmed(field.declaration)
        const stageCount = parseFiniteNumber(field.stageCount)
        const layerCount = parseFiniteNumber(field.layerCount)
        const vertexCount = parseFiniteNumber(field.vertexCount)
        return {
            id: trimmed(field.id) || `field:${index + 1}`,
            fieldName: trimmed(field.fieldName) || `沉陷场 ${index + 1}`,
            dataKind,
            declaration,
            simulated: dataKind.toLowerCase() === 'simulated'
                || /模拟|非实测/.test(declaration),
            stageCount: stageCount !== null ? Math.round(stageCount) : stages.length,
            layerCount: layerCount !== null ? Math.round(layerCount) : null,
            vertexCount: vertexCount !== null ? Math.round(vertexCount) : null,
            maxSubsidenceM,
            dataSha256: trimmed(field.dataSha256),
            manifestSha256: trimmed(field.manifestSha256),
            stages,
            stagesMissing: !Array.isArray(field.stages) || stages.length === 0,
        }
    })
    return { available, fields: rows, count: rows.length }
}

/** 聚合统计全部视图数据（纯函数；各端点 null 表示不可用，[] 表示真实空数组计 0）。 */
export function computeStatisticsBundle(input: StatisticsBundleInput): StatisticsBundle {
    const source: StatisticsSource = input.source === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT'
    const unit: StatisticsUnit = input.unit === 'cm' ? 'cm' : 'm'
    const binCount = clampBinCount(input.binCount)
    const assetsAvailable = Array.isArray(input.assets)
    const boreholesAvailable = Array.isArray(input.boreholes)
    const auxiliaryAvailable = Array.isArray(input.auxiliary)
    const settlementAvailable = Array.isArray(input.settlementFields)

    const strata = summarizeStratumAssets(input.assets)
    const holes = analyzeHoles(input.boreholes, { source, unit, binCount })
    const engineering = summarizeAuxiliary(input.auxiliary)
    const settlement = summarizeSettlementFields(input.settlementFields)
    const sourceVersionIds = holes.sourceVersionIds

    return {
        source,
        unit,
        binCount,
        project: input.project ?? null,
        version: input.version ?? null,
        sourceVersionIds,
        sourceVersion: holes.sourceVersion,
        assetsAvailable,
        boreholesAvailable,
        auxiliaryAvailable,
        settlementAvailable,
        strata,
        holes,
        engineering,
        settlement,
        mine: {
            strataObjects: assetsAvailable ? strata.objectsCount : null,
            strataLayers: assetsAvailable ? strata.layersCount : null,
            boreholes: boreholesAvailable ? holes.count : null,
            segments: boreholesAvailable ? holes.segmentCount : null,
            roadways: auxiliaryAvailable ? engineering.roadways.count : null,
            workingFaces: auxiliaryAvailable ? engineering.workingFaces.count : null,
            settlementFields: settlementAvailable ? settlement.count : null,
            explicitStratum: assetsAvailable ? strata.explicitCount : null,
            implicitStratum: assetsAvailable ? strata.implicitCount : null,
            otherStratum: assetsAvailable ? strata.otherCount : null,
            hashesComplete: assetsAvailable ? strata.hashesCompleteCount : null,
            sharedGeometry: assetsAvailable ? strata.sharedGeometryCount : null,
            unidentifiedStratum: assetsAvailable ? strata.unidentifiedCount : null,
        },
    }
}

/** 兼容旧调用：4 KPI + 两张直方图（P6a 起默认来源由 store 决定，函数按传入 source 计算）。 */
export interface ComputeStatisticsInput {
    assets: JavaAssetView[] | null | undefined
    boreholes: JavaBorehole[] | null | undefined
    source?: StatisticsSource
    unit?: StatisticsUnit
    binCount?: number
    assetsFailed?: boolean
    boreholesFailed?: boolean
}
export function computeStatistics(input: ComputeStatisticsInput) {
    const assets = input.assetsFailed ? null : (input.assets ?? null)
    const boreholes = input.boreholesFailed ? null : (input.boreholes ?? null)
    const bundle = computeStatisticsBundle({
        source: input.source,
        unit: input.unit,
        binCount: input.binCount,
        assets,
        boreholes,
    })
    return {
        kpis: {
            strataObjects: bundle.mine.strataObjects,
            strataLayers: bundle.mine.strataLayers,
            boreholes: bundle.mine.boreholes,
            segments: bundle.mine.segments,
        },
        strataAssets: bundle.strata.rows,
        thickness: bundle.holes.thicknessHistogram,
        elevation: bundle.holes.elevationHistogram,
        source: bundle.source,
        unit: bundle.unit,
        binCount: bundle.binCount,
    }
}
