/**
 * 分析同屏联动状态（P6c + P6d）。
 *
 * 轻量协调层：只保存目标/已算序号与位置、游标里程、悬停/锁定图层、扫掠趋势摘要与状态；
 * 剖面几何仍留在 sectionStore。所有入口带 origin / epoch / seq：
 * - 同 origin 同值忽略，防止图表 ↔ 三维程序性回写循环；
 * - 基准线变化/关工具/切版本由 sectionStore 递增 sessionEpoch，晚到结果不得回写；
 * - 书签恢复先暂停、恢复上下文/线/显隐后只提交一次（beginBookmarkRestore → setRestoredBase → requestSection）。
 *
 * 趋势只累计真实响应（环与走廊各自独立写点）；按 d 排序、同位置覆盖、反扫复用；
 * 每点保存各层摘要，换层/换量纲不重发请求；最多 256 点；停播/复位不改总数。
 */
import { computed, reactive, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSectionStore, type SectionGroupInfo, type SectionLineMutationInfo, type SectionResultHookInfo, type SectionTargetInfo } from '@/stores/sectionStore'
import { useAnimationStore } from '@/stores/animationStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useSceneStore } from '@/stores/sceneStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import { resolveStyle } from '@/api/visualPreferences'
import {
    classifyLineChange,
    compileLayerSampler,
    lineGeometry,
    offsetLine,
    sampleLayerAtS,
    summarizeResultLayers,
    type BaseLineSpec,
    type CompiledLayerSampler,
    type LayerSampleAtS,
} from '@/analysis/sectionSamples'
import type { SectionCorridor, SectionObject, SectionPoint2, SectionResult } from '@/types'

export type LinkTool = 'section' | null
export type LinkOrigin =
    | 'drag' | 'sweep' | 'chart' | 'scene3d' | '2d' | '3d' | 'ui' | 'remote' | 'bookmark' | 'trend' | 'system'
export type TrendMetric = 'layer' | 'full' | 'holes'

export interface BaseLineState extends BaseLineSpec {
    lengthM: number
    ux: number
    uy: number
    nx: number
    ny: number
    key: string
}

export interface LinkTarget {
    seq: number
    /** 相对基准线的有符号扫掠偏移 d（工程米） */
    position: number
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    key: string
    reason: string
    at: number
}

export interface LinkApplied {
    seq: number
    position: number
    snapshotKey: string
    a: SectionPoint2
    b: SectionPoint2
    at: number
}

export interface LinkPointState {
    d: number
    snapshotKey: string
    seq: number
    latencyMs: number
    at: number
}

export interface TrendLayerSummary {
    objectCode: string
    name: string
    colorHex: string
    netAreaM2: number
    ringCount: number
}

export interface TrendPoint {
    d: number
    snapshotKey: string
    ringSnapshotKey: string
    corridorSnapshotKey: string
    layers: Record<string, TrendLayerSummary>
    fullNetAreaM2: number | null
    holeCount: number | null
    segmentCount: number | null
    ringApplied: boolean
    corridorApplied: boolean
    ringError: string
    corridorError: string
    modelVersionId: string
    updatedAt: number
    order: number
}

export interface LinkEventRecord {
    action: string
    origin: LinkOrigin
    epoch: number
    seq: number
    detail: string
    at: number
}

const MAX_TREND_POINTS = 256
const TREND_SAME_D_TOL = 1e-4
const EPS = 1e-6

function clonePoint(point: SectionPoint2): SectionPoint2 {
    return { x: point.x, y: point.y }
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
}

function baseKey(spec: BaseLineSpec) {
    return `${spec.a.x},${spec.a.y},${spec.b.x},${spec.b.y},${spec.corridorHalfWidthM}`
}

export const useAnalysisLinkStore = defineStore('analysisLink', () => {
    const sectionStore = useSectionStore()
    const animationStore = useAnimationStore()
    const workspaceStore = useWorkspaceStore()
    const sceneStore = useSceneStore()
    const styles = useVisualPreferencesStore()

    // ==================== 状态 ====================

    /** 会话代次镜像自 sectionStore（基准线变化/关工具/切版本递增） */
    const sessionEpoch = computed(() => sectionStore.sessionEpoch)

    const tool = ref<LinkTool>(null)
    const baseLine = ref<BaseLineState | null>(null)
    const target = ref<LinkTarget>({
        seq: 0, position: 0,
        a: { x: 0, y: 0 }, b: { x: 0, y: 0 },
        corridorHalfWidthM: 300, key: '', reason: '', at: 0,
    })
    const applied = ref<LinkApplied | null>(null)
    const appliedRing = ref<LinkPointState | null>(null)
    const appliedCorridor = ref<LinkPointState | null>(null)

    /** 锁定里程 s（图表点击/拖动游标写入） */
    const cursorS = ref<number | null>(null)
    /** 悬停预览里程（图表悬停写入，离开恢复锁定）；扫掠/拖动时 s 锁定 */
    const hoverS = ref<number | null>(null)
    const hoverCode = ref<string | null>(null)
    const pinnedCode = ref<string | null>(null)

    const trendMetric = ref<TrendMetric>('layer')
    const trendPoints = ref<TrendPoint[]>([])
    const trendStatus = reactive({
        state: 'idle' as 'idle' | 'sampling' | 'applied' | 'error',
        seriesKey: '',
        pointCount: 0,
        lastAppliedD: null as number | null,
        lastLatencyMs: 0,
        lastRingKey: '',
        lastCorridorKey: '',
        lastError: '',
        ringError: '',
        corridorError: '',
        pausedReason: '',
    })

    /**
     * 浮动扫掠趋势卡片（方案 A）：
     * - autoShown：拖动整线/播放扫掠/扫掠定位时自动出现；
     * - pinned：固定常显（切工具回来/未触发时仍显示）；
     * - collapsed：主动收起为小标签，之后自动触发不再弹开，点标签再展开；
     * - position：相对 3D 视口右上角的拖拽位置（null = 默认锚定）。
     */
    const trendCardPinned = ref(false)
    const trendCardCollapsed = ref(false)
    const trendCardAutoShown = ref(false)
    const trendCardPos = ref<{ left: number | null; top: number | null }>({ left: null, top: null })
    const trendCardVisible = computed(() => tool.value === 'section' && !trendCardCollapsed.value
        && (trendCardPinned.value || trendCardAutoShown.value))
    const trendCardTagVisible = computed(() => tool.value === 'section' && trendCardCollapsed.value)

    /** 提示信息（游标截断、图层隐藏切换、基准重置等），界面与测试读取 */
    const notice = ref('')
    const dragLock = ref(false)
    const restoring = ref(false)
    const eventLog = ref<LinkEventRecord[]>([])

    // ==================== 内部 ====================

    let eventSeq = 0
    let pointOrder = 0
    let activeOrigin: LinkOrigin = 'system'
    let lastOriginValues = new Map<string, string>()
    let ringLatencyMs = 0
    let corridorLatencyMs = 0
    let suppressFinalizeWhileHidden = false
    const samplerCache = new WeakMap<SectionObject, CompiledLayerSampler>()

    function recordEvent(action: string, origin: LinkOrigin, detail = '') {
        eventSeq += 1
        const entry: LinkEventRecord = {
            action, origin, epoch: sessionEpoch.value, seq: eventSeq, detail, at: Date.now(),
        }
        const log = eventLog.value
        log.push(entry)
        if (log.length > 160) log.splice(0, log.length - 160)
        return entry
    }

    /** 同 origin 同值忽略：返回 true 表示应忽略此事件 */
    function sameOriginValue(kind: string, origin: LinkOrigin, signature: string) {
        const key = `${kind}|${origin}`
        if (lastOriginValues.get(key) === signature) return true
        lastOriginValues.set(key, signature)
        return false
    }

    function runWithOrigin<T>(origin: LinkOrigin, fn: () => T): T {
        const previous = activeOrigin
        activeOrigin = origin
        try {
            return fn()
        } finally {
            activeOrigin = previous
        }
    }

    function getSampler(object: SectionObject | undefined): CompiledLayerSampler {
        if (!object) return compileLayerSampler(undefined)
        let sampler = samplerCache.get(object)
        if (!sampler) {
            sampler = compileLayerSampler(object)
            samplerCache.set(object, sampler)
        }
        return sampler
    }

    /**
     * P6e：模型总开关（表示可见性/一级图层/模型级开关）与剖面局部开关取交集。
     * 局部开关只写 sectionStore.objectStates，绝不反写这里读取的任何总开关。
     */
    function isModelLayerVisible(code: string | null) {
        if (!code) return false
        const style = resolveStyle(styles.preferences.representation, 'stratum', `stratum:${code}`)
        if (!style.visible) return false
        const modelIds = sceneStore.stratumObjectModels[code] ?? []
        if (modelIds.length && !modelIds.some(id => sceneStore.isModelVisible(id))) return false
        return true
    }

    function isLayerVisible(code: string | null) {
        if (!code) return false
        if (!isModelLayerVisible(code)) return false
        const state = sectionStore.objectStates[code]
        return state ? state.visible : true
    }

    /** 仅依赖对象编码集合签名（新剖面响应同 8 层时不触发重复重渲染） */
    const resultLayerSignature = computed(() => (sectionStore.result?.objects ?? [])
        .map(object => object.objectCode).join('|'))
    const resultLayerCodes = computed<string[]>(() => (
        resultLayerSignature.value ? resultLayerSignature.value.split('|') : []
    ))

    /** 场景/剖面共用的有效对象状态（交集）：用于三维填充、拾取与选层曲线 */
    const objectStatesEffective = computed<Record<string, { visible: boolean; opacity: number }>>(() => {
        const codes = new Set<string>([
            ...resultLayerCodes.value,
            ...Object.keys(sectionStore.objectStates),
        ])
        const out: Record<string, { visible: boolean; opacity: number }> = {}
        for (const code of codes) {
            const state = sectionStore.objectStates[code]
            out[code] = { visible: isLayerVisible(code), opacity: state?.opacity ?? 1 }
        }
        return out
    })

    function resultObject(code: string | null) {
        if (!code) return undefined
        return sectionStore.result?.objects.find(object => object.objectCode === code)
    }

    function buildBase(spec: BaseLineSpec): BaseLineState {
        const geo = lineGeometry(spec.a, spec.b)
        return {
            a: clonePoint(spec.a), b: clonePoint(spec.b),
            corridorHalfWidthM: spec.corridorHalfWidthM,
            lengthM: geo.lengthM, ux: geo.ux, uy: geo.uy, nx: geo.nx, ny: geo.ny,
            key: baseKey(spec),
        }
    }

    const seriesKey = computed(() => (baseLine.value ? `${sessionEpoch.value}|${baseLine.value.key}` : ''))

    /** 默认选层：首个可见且与当前剖面相距的图层（优先当前里程相交，其次首个可见有效环） */
    function pickFallbackLayer(exclude?: string | null): string | null {
        const result = sectionStore.result
        if (!result) return null
        const visible = result.objects.filter(object => isLayerVisible(object.objectCode)
            && object.objectCode !== exclude && object.rings.length > 0)
        if (!visible.length) return null
        const s = effectiveS.value
        if (s != null) {
            const intersecting = visible.find(object => {
                const sampler = getSampler(object)
                const sample = sampler.sampleAt(s)
                return sample.status === 'ok' || sample.status === 'zero'
            })
            if (intersecting) return intersecting.objectCode
        }
        return visible[0].objectCode
    }

    const resultObjectCodes = computed(() => new Set(
        (sectionStore.result?.objects ?? []).map(object => object.objectCode),
    ))

    const selectedLayerCode = computed<string | null>(() => {
        const result = sectionStore.result
        const pinned = pinnedCode.value
        // 选层暂未相交（该对象在本剖面没有环）：保留锁定并断线，不自动换层
        if (pinned && result?.objects.some(object => object.objectCode === pinned) && isLayerVisible(pinned)) {
            return pinned
        }
        return pickFallbackLayer(null)
    })

    const visibleResultCodes = computed(() => {
        const set = new Set<string>()
        const result = sectionStore.result
        if (!result) return set
        for (const object of result.objects) {
            if (isLayerVisible(object.objectCode) && object.rings.length > 0) set.add(object.objectCode)
        }
        return set
    })

    /** 界面显示选层：悬停预览优先，移出恢复锁定 */
    const displayLayerCode = computed<string | null>(() => {
        const hovered = hoverCode.value
        if (hovered && visibleResultCodes.value.has(hovered)) return hovered
        return selectedLayerCode.value
    })

    const effectiveS = computed<number | null>(() => hoverS.value ?? cursorS.value)

    /** 剖线长度（当前目标线） */
    const currentLengthM = computed(() => sectionStore.lineLengthM)
    /** 当前应用的响应几何（缺失时退回目标线） */
    const appliedGeometryLine = computed(() => {
        const result = sectionStore.result
        if (result) return { a: result.a, b: result.b }
        return { a: sectionStore.line.a, b: sectionStore.line.b }
    })

    const stale = computed(() => sectionStore.stale)

    function clampCursorsForLength(lengthM: number, notify = true) {
        if (!Number.isFinite(lengthM) || lengthM <= 0) return
        if (cursorS.value != null && cursorS.value > lengthM + EPS) {
            cursorS.value = lengthM
            if (notify) notice.value = `里程游标超出新剖线长度，已截到 ${lengthM.toFixed(2)} m`
        }
        if (hoverS.value != null && hoverS.value > lengthM + EPS) {
            hoverS.value = lengthM
        }
    }

    // ==================== 基准线与扫掠序列 ====================

    function setBase(spec: BaseLineSpec, reason: string, origin: LinkOrigin = 'system') {
        baseLine.value = buildBase(spec)
        trendPoints.value = []
        pointOrder = 0
        applied.value = null
        appliedRing.value = null
        appliedCorridor.value = null
        trendStatus.seriesKey = seriesKey.value
        trendStatus.pointCount = 0
        trendStatus.state = 'idle'
        trendStatus.lastAppliedD = null
        trendStatus.lastError = ''
        trendStatus.ringError = ''
        trendStatus.corridorError = ''
        // 扫掠基准跟随新线（复位回到该线）
        animationStore.setSectionBaseline(spec.a, spec.b)
        if (animationStore.sweep.playing) animationStore.setPlaying(false)
        clampCursorsForLength(baseLine.value.lengthM)
        recordEvent('base-change', origin, `${reason}:${trendStatus.seriesKey}`)
    }

    // ==================== sectionStore 钩子 ====================

    function onLineMutated(info: SectionLineMutationInfo): { baseChanged: boolean } {
        const next: BaseLineSpec = {
            a: { ...info.a }, b: { ...info.b }, corridorHalfWidthM: info.corridorHalfWidthM,
        }
        const origin = activeOrigin
        if (!baseLine.value) {
            setBase(next, 'init', origin)
            return { baseChanged: true }
        }
        const cls = classifyLineChange(
            { a: baseLine.value.a, b: baseLine.value.b, corridorHalfWidthM: baseLine.value.corridorHalfWidthM },
            next,
        )
        if (cls.kind === 'same') return { baseChanged: false }
        if (cls.kind === 'translation') {
            if (dragLock.value) clampCursorsForLength(lineGeometry(next.a, next.b).lengthM)
            return { baseChanged: false }
        }
        const cursorBefore = cursorS.value
        setBase(next, cls.reason ?? 'base-change', origin)
        const clamped = cursorBefore != null && cursorS.value != null && cursorS.value < cursorBefore - EPS
        const baseNotice = cls.reason
            ? `${cls.reason.startsWith('剖线') ? cls.reason : `剖线${cls.reason}`}，扫掠趋势已从 d=0 重新开始`
            : ''
        const clampNotice = clamped && cursorS.value != null
            ? `里程游标超出新剖线长度，已截到 ${cursorS.value.toFixed(2)} m` : ''
        notice.value = [baseNotice, clampNotice].filter(Boolean).join('；')
        return { baseChanged: true }
    }

    function targetInfoToTarget(info: SectionTargetInfo): { d: number; key: string } {
        const base = baseLine.value
        const lineSpec: BaseLineSpec = {
            a: info.a, b: info.b, corridorHalfWidthM: info.corridorHalfWidthM,
        }
        if (!base) return { d: 0, key: baseKey(lineSpec) }
        const cls = classifyLineChange(
            { a: base.a, b: base.b, corridorHalfWidthM: base.corridorHalfWidthM }, lineSpec,
        )
        const d = cls.kind === 'translation' ? cls.d : 0
        return { d, key: baseKey(lineSpec) }
    }

    function onTargetScheduled(info: SectionTargetInfo) {
        const { d, key } = targetInfoToTarget(info)
        target.value = {
            seq: info.targetSeq,
            position: d,
            a: { ...info.a },
            b: { ...info.b },
            corridorHalfWidthM: info.corridorHalfWidthM,
            key,
            reason: info.reason,
            at: Date.now(),
        }
        if (dragLock.value || info.corridorHalfWidthM === sectionStore.line.corridorHalfWidthM) {
            const geo = lineGeometry(info.a, info.b)
            clampCursorsForLength(geo.lengthM)
        }
        if (trendStatus.state === 'idle' && tool.value === 'section') {
            trendStatus.state = 'sampling'
        }
    }

    function onTargetSatisfied(info: SectionTargetInfo & { snapshotKey: string }) {
        const { d } = targetInfoToTarget(info)
        applied.value = {
            seq: info.targetSeq,
            position: d,
            snapshotKey: info.snapshotKey,
            a: { ...info.a },
            b: { ...info.b },
            at: Date.now(),
        }
        target.value = {
            ...target.value,
            seq: info.targetSeq,
            position: d,
            a: { ...info.a },
            b: { ...info.b },
            corridorHalfWidthM: info.corridorHalfWidthM,
            reason: info.reason,
        }
    }

    function onGroupStart(info: SectionGroupInfo) {
        if (tool.value === 'section') {
            trendStatus.state = 'sampling'
            trendStatus.lastError = ''
        }
        void info
    }

    function computeResponseD(a: SectionPoint2, b: SectionPoint2, corridorHalfWidthM: number): number | null {
        const base = baseLine.value
        if (!base) {
            setBase({ a: { ...a }, b: { ...b }, corridorHalfWidthM }, 'result-init', 'system')
            return 0
        }
        const cls = classifyLineChange(
            { a: base.a, b: base.b, corridorHalfWidthM: base.corridorHalfWidthM },
            { a, b, corridorHalfWidthM },
        )
        if (cls.kind === 'same') return 0
        if (cls.kind === 'translation') return cls.d
        return null
    }

    function upsertTrendPoint(d: number, patch: {
        result?: SectionResult
        corridor?: SectionCorridor
        ringError?: string
        corridorError?: string
        snapshotKey?: string
        targetSeq?: number
    }): TrendPoint {
        let point = trendPoints.value.find(item => Math.abs(item.d - d) <= TREND_SAME_D_TOL)
        if (!point) {
            point = {
                d,
                snapshotKey: '',
                ringSnapshotKey: '',
                corridorSnapshotKey: '',
                layers: {},
                fullNetAreaM2: null,
                holeCount: null,
                segmentCount: null,
                ringApplied: false,
                corridorApplied: false,
                ringError: '',
                corridorError: '',
                modelVersionId: '',
                updatedAt: Date.now(),
                order: ++pointOrder,
            }
            trendPoints.value.push(point)
            if (trendPoints.value.length > MAX_TREND_POINTS) {
                // 超过 256 点：移除最早写入的点
                let oldestIndex = 0
                for (let i = 1; i < trendPoints.value.length; i += 1) {
                    if (trendPoints.value[i].order < trendPoints.value[oldestIndex].order) oldestIndex = i
                }
                trendPoints.value.splice(oldestIndex, 1)
            }
        }
        const key = patch.snapshotKey ?? ''
        if (patch.result) {
            point.layers = summarizeResultLayers(patch.result)
            point.fullNetAreaM2 = patch.result.netAreaM2
            point.ringApplied = true
            point.ringError = ''
            point.ringSnapshotKey = key
            point.modelVersionId = String(patch.result.modelVersionId ?? '')
            if (!point.snapshotKey) point.snapshotKey = key
        }
        if (patch.corridor) {
            point.holeCount = patch.corridor.holeCount
            point.segmentCount = patch.corridor.segmentCount
            point.corridorApplied = true
            point.corridorError = ''
            point.corridorSnapshotKey = key
            if (!point.snapshotKey) point.snapshotKey = key
        }
        if (patch.ringError) {
            point.ringError = patch.ringError
            point.ringApplied = false
            point.fullNetAreaM2 = null
            point.layers = {}
            point.ringSnapshotKey = key
        }
        if (patch.corridorError) {
            point.corridorError = patch.corridorError
            point.corridorApplied = false
            point.holeCount = null
            point.segmentCount = null
            point.corridorSnapshotKey = key
        }
        point.updatedAt = Date.now()
        trendPoints.value.sort((a, b) => a.d - b.d)
        trendStatus.pointCount = trendPoints.value.length
        return point
    }

    function onRingApplied(info: SectionResultHookInfo & { result: SectionResult }) {
        if (info.epoch !== sessionEpoch.value) return
        const result = info.result
        const d = computeResponseD(result.a, result.b, info.corridorHalfWidthM)
        if (d == null) return
        const latency = info.latencyMs
        ringLatencyMs = latency
        appliedRing.value = { d, snapshotKey: info.snapshotKey, seq: info.targetSeq, latencyMs: latency, at: Date.now() }
        if (!applied.value || info.targetSeq >= applied.value.seq) {
            applied.value = {
                seq: info.targetSeq, position: d, snapshotKey: info.snapshotKey,
                a: { ...result.a }, b: { ...result.b }, at: Date.now(),
            }
        }
        upsertTrendPoint(d, { result, snapshotKey: info.snapshotKey, targetSeq: info.targetSeq })
        trendStatus.state = 'applied'
        trendStatus.lastAppliedD = d
        trendStatus.lastLatencyMs = latency
        trendStatus.lastRingKey = info.snapshotKey
        trendStatus.ringError = ''
        if (!trendStatus.corridorError) trendStatus.lastError = ''
    }

    function onCorridorApplied(info: SectionResultHookInfo & { corridor: SectionCorridor }) {
        if (info.epoch !== sessionEpoch.value) return
        const corridor = info.corridor
        const d = computeResponseD(corridor.a, corridor.b, corridor.corridorHalfWidthM)
        if (d == null) return
        const latency = info.latencyMs
        corridorLatencyMs = latency
        appliedCorridor.value = { d, snapshotKey: info.snapshotKey, seq: info.targetSeq, latencyMs: latency, at: Date.now() }
        if (!applied.value || info.targetSeq >= applied.value.seq) {
            applied.value = {
                seq: info.targetSeq, position: d, snapshotKey: info.snapshotKey,
                a: { ...corridor.a }, b: { ...corridor.b }, at: Date.now(),
            }
        }
        upsertTrendPoint(d, { corridor, snapshotKey: info.snapshotKey, targetSeq: info.targetSeq })
        if (trendStatus.state !== 'applied') trendStatus.state = 'applied'
        trendStatus.lastAppliedD = appliedRing.value?.d ?? d
        trendStatus.lastLatencyMs = Math.max(ringLatencyMs, latency)
        trendStatus.lastCorridorKey = info.snapshotKey
        trendStatus.corridorError = ''
        if (!trendStatus.ringError) trendStatus.lastError = ''
    }

    function onRingError(info: SectionResultHookInfo & { message: string }) {
        if (info.epoch !== sessionEpoch.value) return
        const d = computeResponseD(info.a, info.b, info.corridorHalfWidthM)
        trendStatus.ringError = info.message
        trendStatus.lastError = info.message
        trendStatus.state = 'error'
        if (d != null) upsertTrendPoint(d, { ringError: info.message, snapshotKey: info.snapshotKey })
    }

    function onCorridorError(info: SectionResultHookInfo & { message: string }) {
        if (info.epoch !== sessionEpoch.value) return
        const d = computeResponseD(info.a, info.b, info.corridorHalfWidthM)
        trendStatus.corridorError = info.message
        trendStatus.lastError = info.message
        if (d != null) upsertTrendPoint(d, { corridorError: info.message, snapshotKey: info.snapshotKey })
    }

    function resetLinkState(reason: string) {
        tool.value = null
        baseLine.value = null
        applied.value = null
        appliedRing.value = null
        appliedCorridor.value = null
        trendPoints.value = []
        pointOrder = 0
        trendStatus.seriesKey = ''
        trendStatus.pointCount = 0
        trendStatus.state = 'idle'
        trendStatus.lastAppliedD = null
        trendStatus.lastError = ''
        trendStatus.ringError = ''
        trendStatus.corridorError = ''
        cursorS.value = null
        hoverS.value = null
        hoverCode.value = null
        pinnedCode.value = null
        notice.value = ''
        dragLock.value = false
        restoring.value = false
        trendMetric.value = 'layer'
        trendCardPinned.value = false
        trendCardCollapsed.value = false
        trendCardAutoShown.value = false
        trendCardPos.value = { left: null, top: null }
        lastOriginValues = new Map()
        ringLatencyMs = 0
        corridorLatencyMs = 0
        recordEvent('reset-link', 'system', reason)
    }

    function onEpochChanged(epoch: number, reason: string) {
        hoverS.value = null
        if (reason === 'tool-close' || reason === 'session-reset' || reason === 'version-change') {
            resetLinkState(reason)
            return
        }
        if (reason === 'base-line') {
            dragLock.value = false
            if (baseLine.value) clampCursorsForLength(baseLine.value.lengthM)
        }
        recordEvent('epoch', 'system', `${epoch}:${reason}`)
    }

    // 注册钩子（SceneCanvas setup 时 store 即创建）
    sectionStore.setLinkHooks({
        onLineMutated,
        onTargetScheduled,
        onTargetSatisfied,
        onEpochChanged,
        onGroupStart,
        onRingApplied,
        onCorridorApplied,
        onRingError,
        onCorridorError,
    })

    // ==================== 会话 ====================

    function beginSession(spec: BaseLineSpec, origin: LinkOrigin = 'system') {
        tool.value = 'section'
        notice.value = ''
        cursorS.value = null
        hoverS.value = null
        hoverCode.value = null
        pinnedCode.value = null
        dragLock.value = false
        restoring.value = false
        trendMetric.value = 'layer'
        trendCardPinned.value = false
        trendCardCollapsed.value = false
        trendCardAutoShown.value = false
        trendCardPos.value = { left: null, top: null }
        lastOriginValues = new Map()
        setBase(spec, 'session-start', origin)
        sectionStore.markLineNotified()
        sectionStore.bumpEpoch('session-start')
        recordEvent('session-begin', origin)
    }

    function endSession(origin: LinkOrigin = 'system') {
        if (animationStore.sweep.playing && animationStore.sweep.target === 'section') {
            animationStore.setPlaying(false)
        }
        recordEvent('session-end', origin)
        resetLinkState('session-end')
    }

    function beginBookmarkRestore() {
        restoring.value = true
        if (animationStore.sweep.target === 'section') animationStore.setPlaying(false)
        cursorS.value = null
        hoverS.value = null
        hoverCode.value = null
        sectionStore.bumpEpoch('bookmark-restore')
        recordEvent('bookmark-restore-begin', 'bookmark')
    }

    /** 书签：先暂停并恢复线与显隐，再以恢复后的线作为新基准只提交一次 */
    function setRestoredBase(spec: BaseLineSpec) {
        tool.value = 'section'
        setBase(spec, 'bookmark-restore', 'bookmark')
        sectionStore.markLineNotified()
        recordEvent('bookmark-restore-base', 'bookmark', baseKey(spec))
    }

    function finishBookmarkRestore() {
        restoring.value = false
        recordEvent('bookmark-restore-end', 'bookmark')
    }

    // ==================== 图层选择 / 悬停 / 锁定 ====================

    function ensurePinnedValidity() {
        const result = sectionStore.result
        const codes = new Set(result?.objects.map(object => object.objectCode) ?? [])
        if (hoverCode.value && (!codes.has(hoverCode.value) || !isLayerVisible(hoverCode.value))) {
            hoverCode.value = null
            restorePinnedHighlight()
        }
        const pinned = pinnedCode.value
        if (!pinned) return
        if (codes.has(pinned) && isLayerVisible(pinned)) return
        const previous = pinned
        const next = pickFallbackLayer(previous)
        pinnedCode.value = next
        if (next) {
            notice.value = `图层 ${previous} 已隐藏或不存在，已切换到 ${next}`
            if (!hoverCode.value) sectionStore.setHighlightedExact(next, 'external')
        } else {
            notice.value = '全部图层已隐藏，请选择要显示的图层'
            if (!hoverCode.value) sectionStore.setHighlightedExact(null)
        }
        recordEvent('layer-fallback', 'system', `${previous}->${next ?? 'none'}`)
    }

    function restorePinnedHighlight() {
        const pinned = pinnedCode.value
        if (pinned && resultObjectCodes.value.has(pinned) && isLayerVisible(pinned)) {
            sectionStore.setHighlightedExact(pinned, '2d')
        } else {
            sectionStore.setHighlightedExact(null)
        }
    }

    function hover(code: string | null, origin: LinkOrigin = 'chart') {
        if (tool.value !== 'section' && tool.value !== null) return false
        const sig = code ?? ''
        if (sameOriginValue('hover', origin, sig) && hoverCode.value === code) return false
        if (code && !visibleResultCodes.value.has(code)) return false
        hoverCode.value = code
        if (code) {
            sectionStore.setHighlightedExact(code, (origin === 'scene3d' || origin === '3d') ? '3d' : '2d')
        } else {
            restorePinnedHighlight()
        }
        recordEvent(code ? 'hover' : 'hover-clear', origin, code ?? '')
        return true
    }

    function pin(code: string | null, origin: LinkOrigin = 'ui') {
        const sig = code ?? ''
        if (sameOriginValue('pin', origin, sig) && pinnedCode.value === code) return false
        if (code && sectionStore.result && !sectionStore.result.objects.some(object => object.objectCode === code)) {
            return false
        }
        if (code && !isLayerVisible(code)) {
            notice.value = `图层 ${code} 已隐藏，不能选择`
            return false
        }
        pinnedCode.value = code
        notice.value = ''
        if (code) {
            sectionStore.setHighlightedExact(code, (origin === 'scene3d' || origin === '3d') ? '3d' : '2d')
        } else {
            hoverCode.value = null
            sectionStore.setHighlightedExact(null, (origin === 'scene3d' || origin === '3d') ? '3d' : '2d')
        }
        recordEvent(code ? 'pin' : 'unpin', origin, code ?? '')
        return true
    }

    function setMetric(metric: TrendMetric, origin: LinkOrigin = 'ui') {
        if (!['layer', 'full', 'holes'].includes(metric)) return false
        if (sameOriginValue('metric', origin, metric) && trendMetric.value === metric) return false
        trendMetric.value = metric
        recordEvent('metric', origin, metric)
        return true
    }

    // ==================== 浮动趋势卡片显隐 / 固定 / 收起 ====================

    /** 拖动整线 / 播放扫掠 / 扫掠定位时自动出现；主动收起后不自动弹开 */
    function showTrendCard(reason = '') {
        if (tool.value !== 'section') return false
        if (trendCardCollapsed.value) return false
        if (trendCardPinned.value || trendCardAutoShown.value) return false
        trendCardAutoShown.value = true
        recordEvent('trend-card-show', 'system', reason)
        return true
    }

    function toggleTrendCardPin(origin: LinkOrigin = 'ui') {
        if (tool.value !== 'section') return false
        trendCardPinned.value = !trendCardPinned.value
        recordEvent(trendCardPinned.value ? 'trend-card-pin' : 'trend-card-unpin', origin)
        return trendCardPinned.value
    }

    /** 主动收起为小标签「扫掠趋势」：保留状态，后续自动触发不弹开 */
    function collapseTrendCard(origin: LinkOrigin = 'ui') {
        if (tool.value !== 'section') return false
        if (trendCardCollapsed.value) return false
        trendCardCollapsed.value = true
        recordEvent('trend-card-collapse', origin)
        return true
    }

    /** 点小标签再展开（即使未固定也保持可见直到再次收起） */
    function expandTrendCard(origin: LinkOrigin = 'ui') {
        if (tool.value !== 'section') return false
        if (!trendCardCollapsed.value) return false
        trendCardCollapsed.value = false
        trendCardAutoShown.value = true
        recordEvent('trend-card-expand', origin)
        return true
    }

    function setTrendCardPos(left: number | null, top: number | null) {
        const safeLeft = left == null || !Number.isFinite(left) ? null : Math.round(left)
        const safeTop = top == null || !Number.isFinite(top) ? null : Math.round(top)
        trendCardPos.value = { left: safeLeft, top: safeTop }
    }

    // ==================== 游标 / 图表交互 ====================

    function seek(s: number, origin: LinkOrigin = 'chart') {
        if (!Number.isFinite(s)) return false
        if (dragLock.value) return false
        const lengthM = currentLengthM.value || 0
        const clamped = clamp(s, 0, lengthM)
        const sig = `${clamped.toFixed(6)}|${lengthM.toFixed(6)}`
        // 点击锁定里程：清除悬停预览，读数按锁定精确 s 重算
        hoverS.value = null
        if (sameOriginValue('seek', origin, sig) && cursorS.value === clamped) return false
        cursorS.value = clamped
        if (Math.abs(clamped - s) > 1e-6) notice.value = `里程超出剖线范围，已截到 ${clamped.toFixed(2)} m`
        recordEvent('seek', origin, clamped.toFixed(3))
        return true
    }

    function hoverSAt(s: number | null, origin: LinkOrigin = 'chart') {
        if (dragLock.value) return false
        if (s === null) {
            if (hoverS.value === null) return false
            hoverS.value = null
            return true
        }
        if (!Number.isFinite(s)) return false
        const lengthM = currentLengthM.value || 0
        const clamped = clamp(s, 0, lengthM)
        const sig = clamped.toFixed(6)
        if (sameOriginValue('hoverS', origin, sig) && hoverS.value === clamped) return false
        hoverS.value = clamped
        return true
    }

    // ==================== 剖线拖动 / 扫掠 ====================

    function ensureDockExpanded() {
        if (!workspaceStore.dockShown || workspaceStore.activeDock !== 'section') {
            workspaceStore.openDock('section')
        }
    }

    function dragLine(a: SectionPoint2, b: SectionPoint2, phase: 'drag' | 'end', origin: LinkOrigin = 'drag') {
        if (tool.value !== 'section') return false
        // 拖动整线（含远程/三维手柄）自动出现趋势卡片；主动收起（collapsed）时不弹
        if (origin !== 'sweep') showTrendCard('drag')
        if (phase === 'drag' && origin !== 'sweep') {
            if (!dragLock.value) {
                dragLock.value = true
                hoverS.value = null
                if (animationStore.sweep.playing) animationStore.setPlaying(false)
                ensureDockExpanded()
                recordEvent('drag-begin', origin)
            }
        }
        if (origin === 'sweep') {
            runWithOrigin(origin, () => sectionStore.updateLine(a, b, phase === 'end', phase === 'end' ? 'sweep-end' : 'sweep'))
        } else {
            runWithOrigin(origin, () => sectionStore.updateLine(a, b, phase === 'end', phase === 'end' ? 'drag-end' : 'drag'))
        }
        clampCursorsForLength(lineGeometry(sectionStore.line.a, sectionStore.line.b).lengthM)
        if (phase === 'end') {
            dragLock.value = false
            recordEvent('drag-end', origin, `${a.x.toFixed(2)},${a.y.toFixed(2)}`)
        }
        return true
    }

    /** 扫掠 rAF 每步写入目标线（非 urgent，走合并调度） */
    function sweepLine(a: SectionPoint2, b: SectionPoint2, immediate = false) {
        if (tool.value !== 'section') return false
        ensureDockExpanded()
        showTrendCard('sweep')
        runWithOrigin('sweep', () => sectionStore.updateLine(a, b, immediate, immediate ? 'sweep-end' : 'sweep'))
        return true
    }

    /** 直接定位到相对基准线的有符号偏移 d（趋势点/滑块/演示） */
    function setSweepOffset(d: number, origin: LinkOrigin = 'ui', immediate = true) {
        const base = baseLine.value
        if (!base) return false
        if (origin !== 'sweep' && animationStore.sweep.playing) animationStore.setPlaying(false)
        // 播放入口已展开底栏。后续动画帧不能覆盖退出专注时恢复的收起状态。
        if (origin !== 'sweep' || !animationStore.sweep.playing) ensureDockExpanded()
        showTrendCard('sweep')
        const line = offsetLine(base.a, base.b, d)
        if (animationStore.sweep.target === 'section' && !animationStore.sweep.playing) {
            animationStore.setCurrent(d)
        }
        const reason = immediate ? (origin === 'trend' ? 'trend-seek' : 'seek') : 'sweep'
        runWithOrigin(origin, () => sectionStore.updateLine(line.a, line.b, immediate, reason))
        return true
    }

    function play(origin: LinkOrigin = 'ui') {
        if (tool.value !== 'section' || !baseLine.value) return false
        ensureDockExpanded()
        if (animationStore.sweep.target !== 'section') return false
        showTrendCard('play')
        animationStore.setSectionOrigin(baseLine.value.a, baseLine.value.b)
        animationStore.setPlaying(true)
        recordEvent('play', origin, animationStore.sweep.playing ? 'playing' : 'blocked')
        return animationStore.sweep.playing
    }

    function pause(origin: LinkOrigin = 'ui'): Promise<boolean> {
        if (animationStore.sweep.target === 'section' && animationStore.sweep.playing) {
            animationStore.setPlaying(false)
        }
        recordEvent('pause', origin)
        return finalizeForPause(`pause:${origin}`)
    }

    function reset(origin: LinkOrigin = 'ui') {
        if (animationStore.sweep.playing && origin !== 'sweep') animationStore.setPlaying(false)
        ensureDockExpanded()
        const base = baseLine.value
        if (base) {
            animationStore.resetProgress()
            runWithOrigin(origin, () => sectionStore.updateLine({ ...base.a }, { ...base.b }, true, 'reset'))
        } else {
            animationStore.requestReset()
        }
        clampCursorsForLength(sectionStore.lineLengthM)
        recordEvent('reset', origin)
        return true
    }

    function finalizeForPause(reason: string): Promise<boolean> {
        if (tool.value !== 'section' || !sectionStore.enabled || dragLock.value) return Promise.resolve(false)
        return runWithOrigin('system', () => sectionStore.finalizePending(reason))
    }

    /** 收起/切工具/切模块/页面隐藏：暂停播放并只允许最终目标落定，不自动续播 */
    function pauseForUser(reason: string) {
        trendStatus.pausedReason = reason
        if (animationStore.sweep.target === 'section' && animationStore.sweep.playing) {
            animationStore.setPlaying(false)
        } else if (animationStore.sweep.playing) {
            animationStore.setPlaying(false)
        }
        recordEvent('pause-user', 'system', reason)
        void finalizeForPause(`pause:${reason}`)
    }

    function handleVisibilityChange(hidden: boolean) {
        if (hidden) pauseForUser('visibility-hidden')
    }

    /** 点击趋势实点：暂停并回到该平面（立即提交最终目标） */
    function selectTrendPoint(d: number, origin: LinkOrigin = 'trend') {
        const point = trendPoints.value.find(item => Math.abs(item.d - d) <= TREND_SAME_D_TOL)
        if (!point) return false
        return setSweepOffset(point.d, origin, true)
    }

    /** 拖动游标（主图/厚度图拖动）：同 seek */
    function dragCursor(s: number, origin: LinkOrigin = 'chart') {
        return seek(s, origin)
    }

    // ==================== 视口/模块联动 ====================

    watch(() => animationStore.sweep.playing, (playing, previous) => {
        if (previous && !playing && animationStore.sweep.target === 'section') {
            if (suppressFinalizeWhileHidden) return
            void finalizeForPause('pause:natural-or-external')
        }
    })

    watch(() => workspaceStore.bottomVisible, (visible) => {
        if (!visible && tool.value === 'section') pauseForUser('dock-collapsed')
    })

    watch(() => workspaceStore.activeModule, (module) => {
        if (tool.value !== 'section') return
        if (module === 'stats') {
            // 切入统计：隐藏场景并静止调度，不提交后台请求、不推进游标；回来保留位置且不自动续播
            suppressFinalizeWhileHidden = true
            if (animationStore.sweep.playing) animationStore.setPlaying(false)
            sectionStore.quiesce('stats-hidden')
            recordEvent('quiesce', 'system', 'stats')
            return
        }
        suppressFinalizeWhileHidden = false
        if (module !== 'analysis') pauseForUser('module-change')
    })

    watch(() => workspaceStore.activeDock, (dock) => {
        if (dock !== 'section' && tool.value === 'section') {
            pauseForUser('tool-change')
            // 切到其它工具：未固定的自动显示隐藏（回来需重新拖动/播放或点固定）；固定常显保留
            if (!trendCardPinned.value) trendCardAutoShown.value = false
        }
    })

    // 仅监听图层编码/显隐签名（避免对 result 环顶点做深度遍历）：
    // 剖面局部开关 × 模型表示可见性 × 一级图层 × 模型级开关 × objectCode 模型映射
    const layerCodesSignature = computed(() => (sectionStore.result?.objects ?? [])
        .map(object => `${object.objectCode}:${object.rings.length}`).join('|'))
    const visibilitySignature = computed(() => {
        const codes = new Set<string>([
            ...resultLayerCodes.value,
            ...Object.keys(sectionStore.objectStates),
        ])
        return [...codes].sort().map(code => {
            const local = sectionStore.objectStates[code]?.visible !== false ? 1 : 0
            const styleVis = resolveStyle(styles.preferences.representation, 'stratum', `stratum:${code}`).visible ? 1 : 0
            const modelIds = sceneStore.stratumObjectModels[code] ?? []
            const modelVis = modelIds.length
                ? modelIds.map(id => (sceneStore.isModelVisible(id) ? 1 : 0)).join('')
                : '-'
            return `${code}:${local}:${styleVis}:${modelVis}`
        }).join('|')
    })
    watch([layerCodesSignature, visibilitySignature], () => { ensurePinnedValidity() })

    // 拖动中锁定 s；改线长超界截到新端点并提示
    watch(() => sectionStore.lineLengthM, (length) => {
        if (dragLock.value) clampCursorsForLength(length)
    })

    // ==================== 读数与趋势派生 ====================

    const metricUnit = computed(() => (trendMetric.value === 'holes' ? '孔' : 'm²'))
    const metricLabel = computed(() => {
        if (trendMetric.value === 'full') return '全剖面净面积（全部对象）'
        if (trendMetric.value === 'holes') return '走廊孔数'
        return '选层净面积'
    })

    function sampleAt(s: number, code?: string | null): LayerSampleAtS {
        const result = sectionStore.result
        const targetCode = code ?? displayLayerCode.value
        const object = resultObject(targetCode)
        const lengthM = result?.lengthM ?? 0
        const clamped = clamp(s, 0, lengthM)
        if (!object) {
            return sampleLayerAtS(undefined, clamped)
        }
        return getSampler(object).sampleAt(clamped)
    }

    function readoutAt(s: number | null, code?: string | null) {
        const result = sectionStore.result
        const targetCode = code ?? displayLayerCode.value
        const object = resultObject(targetCode)
        const lengthM = result?.lengthM ?? 0
        const activeS = s == null ? null : clamp(s, 0, lengthM)
        const sample = activeS == null ? null : (object ? getSampler(object).sampleAt(activeS) : sampleLayerAtS(undefined, activeS))
        const corridorValue = sectionStore.corridor
        const paired = Boolean(result && corridorValue
            && sectionStore.ringSnapshotKey && sectionStore.ringSnapshotKey === sectionStore.corridorSnapshotKey)
        return {
            layerCode: targetCode,
            layerName: object?.name ?? null,
            colorHex: object?.colorHex ?? null,
            s: activeS,
            status: sample?.status ?? 'missing',
            reason: sample?.reason ?? (sample?.status === 'ok' ? '' : (result ? '当前剖面缺少该图层' : '尚未取得剖面环数据')),
            thicknessM: sample?.thicknessM ?? null,
            topM: sample?.topM ?? null,
            bottomM: sample?.bottomM ?? null,
            segments: sample?.segments ?? [],
            intervals: sample?.intervals ?? [],
            appliedD: appliedRing.value?.d ?? null,
            corridorD: appliedCorridor.value?.d ?? null,
            targetD: target.value.position,
            appliedSeq: applied.value?.seq ?? null,
            targetSeq: target.value.seq,
            ringSnapshotKey: sectionStore.ringSnapshotKey,
            corridorSnapshotKey: sectionStore.corridorSnapshotKey,
            paired,
            stale: sectionStore.stale,
            hasResult: Boolean(result),
            hasCorridor: Boolean(corridorValue),
            ringError: sectionStore.ringError,
            corridorError: sectionStore.corridorError,
            fullNetAreaM2: result?.netAreaM2 ?? null,
            layerNetAreaM2: object?.netAreaM2 ?? null,
            holeCount: corridorValue?.holeCount ?? null,
            segmentCount: corridorValue?.segmentCount ?? null,
        }
    }

    const readout = computed(() => readoutAt(effectiveS.value, selectedLayerCode.value))

    const trendSeries = computed(() => {
        const metric = trendMetric.value
        const layerCode = selectedLayerCode.value
        const layerName = resultObject(layerCode)?.name ?? layerCode ?? ''
        const sorted = [...trendPoints.value].sort((a, b) => a.d - b.d)
        const entries = sorted.map(point => {
            let value: number | null
            if (metric === 'full') {
                value = point.fullNetAreaM2
            } else if (metric === 'holes') {
                value = point.holeCount
            } else {
                value = layerCode ? (point.layers[layerCode]?.netAreaM2 ?? null) : null
            }
            return { d: point.d, value, point }
        })
        const valid = entries.filter(entry => typeof entry.value === 'number' && Number.isFinite(entry.value))
        return {
            metric,
            unit: metricUnit.value,
            label: metricLabel.value,
            seriesKey: seriesKey.value,
            layerCode,
            layerName,
            entries,
            valid,
            pointCount: entries.length,
            minD: valid.length ? valid[0].d : null,
            maxD: valid.length ? valid[valid.length - 1].d : null,
            latest: valid.length ? { d: valid[valid.length - 1].d, value: valid[valid.length - 1].value } : null,
            first: valid.length ? { d: valid[0].d, value: valid[0].value } : null,
        }
    })

    const trendSummary = computed(() => ({
        seriesKey: seriesKey.value,
        metric: trendMetric.value,
        unit: metricUnit.value,
        label: metricLabel.value,
        layerCode: selectedLayerCode.value,
        layerName: resultObject(selectedLayerCode.value)?.name ?? null,
        pointCount: trendPoints.value.length,
        validCount: trendSeries.value.valid.length,
        minD: trendSeries.value.minD,
        maxD: trendSeries.value.maxD,
        first: trendSeries.value.first,
        latest: trendSeries.value.latest,
        appliedD: appliedRing.value?.d ?? null,
        appliedCorridorD: appliedCorridor.value?.d ?? null,
        targetD: target.value.position,
        state: trendStatus.state,
        lastError: trendStatus.lastError,
        ringError: trendStatus.ringError,
        corridorError: trendStatus.corridorError,
        lastLatencyMs: trendStatus.lastLatencyMs,
        pausedReason: trendStatus.pausedReason,
    }))

    const stateSnapshot = computed(() => ({
        sessionEpoch: sessionEpoch.value,
        tool: tool.value,
        baseLine: baseLine.value
            ? { a: baseLine.value.a, b: baseLine.value.b, corridorHalfWidthM: baseLine.value.corridorHalfWidthM, lengthM: baseLine.value.lengthM }
            : null,
        target: target.value,
        applied: applied.value,
        appliedRing: appliedRing.value,
        appliedCorridor: appliedCorridor.value,
        cursorS: cursorS.value,
        hoverS: hoverS.value,
        effectiveS: effectiveS.value,
        hoverCode: hoverCode.value,
        pinnedCode: pinnedCode.value,
        selectedLayerCode: selectedLayerCode.value,
        displayLayerCode: displayLayerCode.value,
        effectiveVisibility: Object.fromEntries(
            Object.entries(objectStatesEffective.value).map(([code, state]) => [code, state.visible]),
        ),
        modelLayerVisibility: Object.fromEntries(
            Object.keys(objectStatesEffective.value).map(code => [code, isModelLayerVisible(code)]),
        ),
        trendMetric: trendMetric.value,
        trendPointCount: trendPoints.value.length,
        trendCard: {
            pinned: trendCardPinned.value,
            collapsed: trendCardCollapsed.value,
            autoShown: trendCardAutoShown.value,
            visible: trendCardVisible.value,
            tagVisible: trendCardTagVisible.value,
            position: { ...trendCardPos.value },
        },
        seriesKey: seriesKey.value,
        dragLock: dragLock.value,
        restoring: restoring.value,
        notice: notice.value,
        stale: stale.value,
        requestInfo: { ...sectionStore.requestInfo },
        cacheStats: { ...sectionStore.cacheStats },
        ringSnapshotKey: sectionStore.ringSnapshotKey,
        corridorSnapshotKey: sectionStore.corridorSnapshotKey,
        pairedSnapshotKey: sectionStore.pairedSnapshotKey,
        playing: animationStore.sweep.playing && animationStore.sweep.target === 'section',
        sweep: { ...animationStore.sweep },
    }))

    return {
        // state
        sessionEpoch,
        tool,
        baseLine,
        target,
        applied,
        appliedRing,
        appliedCorridor,
        cursorS,
        hoverS,
        effectiveS,
        hoverCode,
        pinnedCode,
        selectedLayerCode,
        displayLayerCode,
        objectStatesEffective,
        isLayerVisible,
        isModelLayerVisible,
        trendMetric,
        metricUnit,
        metricLabel,
        trendPoints,
        trendSeries,
        trendSummary,
        trendStatus,
        readout,
        notice,
        trendCardPinned,
        trendCardCollapsed,
        trendCardAutoShown,
        trendCardPos,
        trendCardVisible,
        trendCardTagVisible,
        dragLock,
        restoring,
        stale,
        sessionState: stateSnapshot,
        // lifecycle
        beginSession,
        endSession,
        beginBookmarkRestore,
        setRestoredBase,
        finishBookmarkRestore,
        // actions
        dragLine,
        sweepLine,
        setSweepOffset,
        play,
        pause,
        reset,
        seek,
        dragCursor,
        hoverSAt,
        hover,
        pin,
        setMetric,
        showTrendCard,
        toggleTrendCardPin,
        collapseTrendCard,
        expandTrendCard,
        setTrendCardPos,
        selectTrendPoint,
        sampleAt,
        readoutAt,
        handleVisibilityChange,
        pauseForUser,
    }
})
