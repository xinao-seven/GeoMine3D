/**
 * 勘探线剖面采样与扫掠几何（P6d）。
 *
 * 纯函数模块，不依赖 store / DOM，供图表、inspector 与自动化脚本共用：
 * - 沿剖线 s：逐站与环边求交（半开边规则），按环角色/嵌套扣除孔洞、合并重叠实区；
 * - 多段实区分别给顶底，厚度取各段之和，不允许用最高减最低跨空洞；
 * - 沿扫掠 d：A = A0 + d·n、B = B0 + d·n（n 为 A→B 左法向），判断整线是否为平行等长平移；
 * - 3D/图表双向定位：s = clamp((Q - A)·u, 0, L)，反向 A + s·u。
 *
 * 坐标均为工程米；环顶点为 (s, z) 全精度值，首尾点可能重复也可能不重复。
 */
import type { SectionObject, SectionPoint2, SectionRing, SectionResult } from '@/types'

/** 单段实区（沿高程 z 方向，从底到顶） */
export interface SectionInterval {
    bottom: number
    top: number
    thickness: number
}

export type SampleStatus = 'ok' | 'zero' | 'no-hit' | 'missing' | 'topology-error'

export interface LayerSampleAtS {
    s: number
    objectCode: string | null
    status: SampleStatus
    reason?: string
    /** 合并后的实区（按高程升序） */
    intervals: SectionInterval[]
    /** 分段顶底：与 intervals 同序；多段时不能合并为单段 */
    segments: SectionInterval[]
    /** 总厚度 = 各段厚度之和（多段不相加跨空洞） */
    thicknessM: number | null
    /** 最高/最低实区标高（仅供定位标记，不代表厚度） */
    topM: number | null
    bottomM: number | null
}

export interface LayerThicknessSeries {
    stations: number
    lengthM: number
    s: number[]
    thickness: Array<number | null>
    status: SampleStatus[]
    sampledAt: number
}

const EPS = 1e-9

/** 去掉末尾与首点重复的闭合点，并移除连续重复点 */
export function normalizeRingPoints(ring: SectionRing): number[][] {
    const raw = Array.isArray(ring.vertices) ? ring.vertices : []
    const points: number[][] = []
    for (const item of raw) {
        if (!Array.isArray(item) || item.length < 2) continue
        const s = Number(item[0])
        const z = Number(item[1])
        if (!Number.isFinite(s) || !Number.isFinite(z)) continue
        const prev = points[points.length - 1]
        if (prev && Math.abs(prev[0] - s) < EPS && Math.abs(prev[1] - z) < EPS) continue
        points.push([s, z])
    }
    while (points.length > 1) {
        const first = points[0]
        const last = points[points.length - 1]
        if (Math.abs(first[0] - last[0]) < EPS && Math.abs(first[1] - last[1]) < EPS) points.pop()
        else break
    }
    return points
}

/** 环在 s 处的交点标高（半开边规则：s1 > s 与 s2 > s 异或时计一次） */
export function ringCrossingsAtS(points: number[][], s: number): number[] {
    const out: number[] = []
    if (points.length < 3) return out
    for (let i = 0; i < points.length; i += 1) {
        const [s1, z1] = points[i]
        const [s2, z2] = points[(i + 1) % points.length]
        if ((s1 > s) === (s2 > s)) continue
        if (s1 === s2) continue
        out.push(z1 + ((z2 - z1) * (s - s1)) / (s2 - s1))
    }
    out.sort((a, b) => a - b)
    return out
}

/** 把环交点两两配对为实区；交点数为奇数视为拓扑异常 */
export function ringIntervalsAtS(
    points: number[][],
    s: number,
): { ok: boolean; intervals: SectionInterval[] } {
    const crossings = ringCrossingsAtS(points, s)
    if (!crossings.length) return { ok: true, intervals: [] }
    if (crossings.length % 2 !== 0) return { ok: false, intervals: [] }
    const intervals: SectionInterval[] = []
    for (let i = 0; i + 1 < crossings.length; i += 2) {
        const bottom = crossings[i]
        const top = crossings[i + 1]
        intervals.push({ bottom, top, thickness: Math.max(0, top - bottom) })
    }
    return { ok: true, intervals }
}

/** 合并重叠或邻接实区 */
export function mergeIntervals(intervals: SectionInterval[]): SectionInterval[] {
    if (!intervals.length) return []
    const sorted = intervals
        .map(item => ({ bottom: Math.min(item.bottom, item.top), top: Math.max(item.bottom, item.top) }))
        .sort((a, b) => a.bottom - b.bottom || a.top - b.top)
    const merged: Array<{ bottom: number; top: number }> = []
    for (const item of sorted) {
        const last = merged[merged.length - 1]
        if (!last || item.bottom > last.top + 1e-7) {
            merged.push({ bottom: item.bottom, top: item.top })
        } else if (item.top > last.top) {
            last.top = item.top
        }
    }
    return merged.map(item => ({
        bottom: item.bottom,
        top: item.top,
        thickness: Math.max(0, item.top - item.bottom),
    }))
}

/** 从实区集合中扣除孔洞区间 */
export function subtractIntervals(base: SectionInterval[], holes: SectionInterval[]): SectionInterval[] {
    if (!base.length || !holes.length) return base.map(item => ({ ...item }))
    const cut = mergeIntervals(holes)
    let current: SectionInterval[] = base.map(item => ({
        bottom: Math.min(item.bottom, item.top), top: Math.max(item.bottom, item.top),
        thickness: Math.max(0, Math.abs(item.top - item.bottom)),
    }))
    for (const hole of cut) {
        const next: SectionInterval[] = []
        for (const piece of current) {
            if (hole.top <= piece.bottom + 1e-9 || hole.bottom >= piece.top - 1e-9) {
                next.push(piece)
                continue
            }
            if (hole.bottom > piece.bottom + 1e-9) {
                next.push({ bottom: piece.bottom, top: Math.min(piece.top, hole.bottom), thickness: 0 })
            }
            if (hole.top < piece.top - 1e-9) {
                next.push({ bottom: Math.max(piece.bottom, hole.top), top: piece.top, thickness: 0 })
            }
        }
        current = next
    }
    return mergeIntervals(current.map(item => ({ ...item, thickness: Math.max(0, item.top - item.bottom) })))
}

function ringDepth(ring: SectionRing): number {
    if (typeof ring.depth === 'number' && Number.isFinite(ring.depth)) return ring.depth
    return ring.role === 'HOLE' ? 1 : 0
}

/** 预编译某一图层的环边，避免逐站重复归一化顶点 */
export interface CompiledLayerSampler {
    object: SectionObject | undefined
    sampleAt: (s: number) => LayerSampleAtS
}

export function compileLayerSampler(object: SectionObject | undefined): CompiledLayerSampler {
    if (!object) {
        return {
            object,
            sampleAt: (s: number) => ({
                s, objectCode: null, status: 'missing', reason: '当前剖面缺少该图层',
                intervals: [], segments: [], thicknessM: null, topM: null, bottomM: null,
            }),
        }
    }
    const levels = new Map<number, Array<{ role: SectionRing['role']; points: number[][] }>>()
    for (const ring of object.rings) {
        const points = normalizeRingPoints(ring)
        if (points.length < 3) continue
        const depth = ringDepth(ring)
        const bucket = levels.get(depth) ?? []
        bucket.push({ role: ring.role, points })
        levels.set(depth, bucket)
    }
    const orderedLevels = [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([, rings]) => rings)
    const targetObject = object
    const ringCount = targetObject.rings.length

    function sampleAt(s: number): LayerSampleAtS {
        const base: LayerSampleAtS = {
            s, objectCode: targetObject.objectCode, status: 'ok', reason: undefined,
            intervals: [], segments: [], thicknessM: null, topM: null, bottomM: null,
        }
        if (!ringCount || !orderedLevels.length) {
            return { ...base, status: 'no-hit', reason: '该层在剖面中无有效环' }
        }
        let solid: SectionInterval[] = []
        let hitAny = false
        for (const level of orderedLevels) {
            const addParts: SectionInterval[] = []
            const holeParts: SectionInterval[] = []
            for (const ring of level) {
                const result = ringIntervalsAtS(ring.points, s)
                if (!result.ok) {
                    return {
                        ...base,
                        status: 'topology-error',
                        reason: `环在 s=${s.toFixed(2)} m 处交点数为奇数，无法确定实区`,
                    }
                }
                if (result.intervals.length) {
                    hitAny = true
                    if (ring.role === 'HOLE') holeParts.push(...result.intervals)
                    else addParts.push(...result.intervals)
                }
            }
            if (addParts.length) solid = mergeIntervals([...solid, ...addParts])
            if (holeParts.length) solid = subtractIntervals(solid, holeParts)
        }
        if (!solid.length) {
            if (hitAny) {
                return { ...base, status: 'no-hit', reason: '该层在此里程仅剩孔洞，无实区' }
            }
            return { ...base, status: 'no-hit', reason: '该层在此里程无相交' }
        }
        const thicknessM = solid.reduce((sum, item) => sum + item.thickness, 0)
        const topM = Math.max(...solid.map(item => item.top))
        const bottomM = Math.min(...solid.map(item => item.bottom))
        if (thicknessM <= 1e-9) {
            return {
                ...base,
                status: 'zero',
                reason: '该层在此里程实区退化（零厚）',
                intervals: solid,
                segments: solid,
                thicknessM: 0,
                topM,
                bottomM,
            }
        }
        return {
            ...base,
            status: 'ok',
            intervals: solid,
            segments: solid,
            thicknessM,
            topM,
            bottomM,
        }
    }
    return { object, sampleAt }
}

export function sampleLayerAtS(object: SectionObject | undefined, s: number): LayerSampleAtS {
    return compileLayerSampler(object).sampleAt(s)
}

/** 按像素宽度取 256–512 个站点 */
export function stationCountForWidth(widthPx: number, min = 256, max = 512): number {
    const n = Math.round(Number.isFinite(widthPx) ? widthPx : 360)
    return Math.min(max, Math.max(min, n))
}

export function sampleLayerThicknessSeries(
    object: SectionObject | undefined,
    lengthM: number,
    stations = 384,
): LayerThicknessSeries {
    const count = Math.max(2, Math.round(stations))
    const sampler = compileLayerSampler(object)
    const length = Number.isFinite(lengthM) && lengthM > 0 ? lengthM : 0
    const s: number[] = []
    const thickness: Array<number | null> = []
    const status: SampleStatus[] = []
    for (let i = 0; i < count; i += 1) {
        const at = count === 1 ? 0 : (length * i) / (count - 1)
        const sample = sampler.sampleAt(at)
        s.push(at)
        thickness.push(sample.thicknessM)
        status.push(sample.status)
    }
    return { stations: count, lengthM: length, s, thickness, status, sampledAt: Date.now() }
}

// ==================== 剖线几何与扫掠偏移 ====================

export interface LineGeometry {
    lengthM: number
    /** 单位方向 A→B */
    ux: number
    uy: number
    /** A→B 左法向 (-uy, ux) */
    nx: number
    ny: number
}

export function lineGeometry(a: SectionPoint2, b: SectionPoint2): LineGeometry {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthM = Math.hypot(dx, dy)
    if (lengthM < 1e-12) {
        return { lengthM: 0, ux: 1, uy: 0, nx: 0, ny: 1 }
    }
    const ux = dx / lengthM
    const uy = dy / lengthM
    return { lengthM, ux, uy, nx: -uy, ny: ux }
}

/** A = A0 + d·n、B = B0 + d·n（有符号 d，工程米） */
export function offsetLine(a: SectionPoint2, b: SectionPoint2, d: number): { a: SectionPoint2; b: SectionPoint2 } {
    const geo = lineGeometry(a, b)
    const ox = geo.nx * d
    const oy = geo.ny * d
    return {
        a: { x: a.x + ox, y: a.y + oy },
        b: { x: b.x + ox, y: b.y + oy },
    }
}

export interface BaseLineSpec {
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
}

export interface LineChangeClass {
    kind: 'same' | 'translation' | 'base-change'
    /** 相对基准线的有符号偏移 d（工程米）；base-change 时为 0 */
    d: number
    reason?: string
}

/**
 * 判断新线相对基准线的几何关系：
 * - 端点全同 → same；
 * - 平行等长平移 → translation，d = (A - A0)·n；
 * - 旋转 / 变长 / 交换 A/B / 改半宽 → base-change（结束旧趋势序列，从 0 重新开始）。
 */
export function classifyLineChange(base: BaseLineSpec, next: BaseLineSpec, tol = 1e-3): LineChangeClass {
    const baseGeo = lineGeometry(base.a, base.b)
    if (Math.abs(base.corridorHalfWidthM - next.corridorHalfWidthM) > 1e-9) {
        return { kind: 'base-change', d: 0, reason: '走廊半宽变化' }
    }
    const dax = next.a.x - base.a.x
    const day = next.a.y - base.a.y
    const dbx = next.b.x - base.b.x
    const dby = next.b.y - base.b.y
    if (Math.hypot(dax, day) < 1e-9 && Math.hypot(dbx, dby) < 1e-9) {
        return { kind: 'same', d: 0 }
    }
    const nextGeo = lineGeometry(next.a, next.b)
    if (!baseGeo.lengthM || !nextGeo.lengthM) {
        return { kind: 'base-change', d: 0, reason: '剖线长度过短' }
    }
    const lengthTol = Math.max(1e-4, baseGeo.lengthM * 1e-9)
    if (Math.abs(nextGeo.lengthM - baseGeo.lengthM) > lengthTol) {
        return { kind: 'base-change', d: 0, reason: '剖线长度变化' }
    }
    const dot = baseGeo.ux * nextGeo.ux + baseGeo.uy * nextGeo.uy
    const cross = baseGeo.ux * nextGeo.uy - baseGeo.uy * nextGeo.ux
    if (dot < 0) {
        return { kind: 'base-change', d: 0, reason: '端点 A/B 交换或反向' }
    }
    if (Math.abs(cross) > 1e-6) {
        return { kind: 'base-change', d: 0, reason: '剖线旋转' }
    }
    if (Math.hypot(dax - dbx, day - dby) > tol) {
        return { kind: 'base-change', d: 0, reason: '剖线非整线平移' }
    }
    const d = dax * baseGeo.nx + day * baseGeo.ny
    return { kind: 'translation', d }
}

/** 工程点 Q → 沿线里程 s（截到 [0, L]）与带符号偏距 */
export function projectPointToSection(
    a: SectionPoint2,
    b: SectionPoint2,
    point: SectionPoint2,
): { s: number; rawS: number; offsetM: number; lengthM: number } {
    const geo = lineGeometry(a, b)
    const dx = point.x - a.x
    const dy = point.y - a.y
    const rawS = dx * geo.ux + dy * geo.uy
    const s = Math.min(geo.lengthM, Math.max(0, rawS))
    const offsetM = dx * geo.nx + dy * geo.ny
    return { s, rawS, offsetM, lengthM: geo.lengthM }
}

/** 里程 s → 工程平面点 A + s·u */
export function sectionPointAtS(a: SectionPoint2, b: SectionPoint2, s: number): SectionPoint2 {
    const geo = lineGeometry(a, b)
    const clamped = Math.min(geo.lengthM, Math.max(0, s))
    return { x: a.x + geo.ux * clamped, y: a.y + geo.uy * clamped }
}

/** 图层在当前剖面是否有环（按外包围范围粗判） */
export function objectHasRings(object: SectionObject | undefined): boolean {
    return Boolean(object && object.rings.some(ring => normalizeRingPoints(ring).length >= 3))
}

/** 图层是否覆盖某个里程（用于默认选层的“可见相交层”判断） */
export function objectIntersectsAtS(object: SectionObject | undefined, s: number): boolean {
    if (!object) return false
    for (const ring of object.rings) {
        const points = normalizeRingPoints(ring)
        if (points.length < 3) continue
        let min = Infinity
        let max = -Infinity
        for (const [ps] of points) {
            if (ps < min) min = ps
            if (ps > max) max = ps
        }
        if (s >= min - 1e-6 && s <= max + 1e-6) {
            const sample = ringIntervalsAtS(points, s)
            if (sample.ok && sample.intervals.length) return true
        }
    }
    return false
}

/** 从剖面结果中按对象编码取对象 */
export function findSectionObject(result: SectionResult | null | undefined, code: string | null | undefined) {
    if (!result || !code) return undefined
    return result.objects.find(item => item.objectCode === code)
}

/** 各层净面积摘要（趋势点用） */
export function summarizeResultLayers(result: SectionResult) {
    const layers: Record<string, { objectCode: string; name: string; colorHex: string; netAreaM2: number; ringCount: number }> = {}
    for (const object of result.objects) {
        layers[object.objectCode] = {
            objectCode: object.objectCode,
            name: object.name,
            colorHex: object.colorHex,
            netAreaM2: object.netAreaM2,
            ringCount: object.rings.length,
        }
    }
    return layers
}

/** 环集合粗略字节数（缓存容量估算：顶点双精度 + 结构开销） */
export function estimateSectionBytes(result: SectionResult | null | undefined, corridor: unknown): number {
    let bytes = 512
    if (result) {
        bytes += 1024
        for (const object of result.objects) {
            bytes += 256
            for (const ring of object.rings) {
                bytes += 128 + (Array.isArray(ring.vertices) ? ring.vertices.length : 0) * 16
            }
        }
    }
    if (corridor) bytes += 4096
    return bytes
}
