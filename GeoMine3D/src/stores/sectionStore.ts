import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef } from 'vue'
import {
    DEFAULT_SECTION_REQUEST,
    fetchSectionResult,
    fetchSectionResultForSnapshot,
    fetchSectionCorridor,
    freezeSectionSnapshot,
    getSectionDataSource,
    getSectionSourceInfo,
    hasSectionProviderOverride,
    setSectionProviderOverride,
    sectionBody,
    type SectionProvider,
    type SectionSnapshot,
} from '@/api/section'
import { useWorkContextStore } from '@/stores/workContextStore'
import { estimateSectionBytes } from '@/analysis/sectionSamples'
import type { SectionCorridor, SectionObject, SectionPoint2, SectionResult } from '@/types'

/** 剖面线状态：端点、走廊半宽与保留侧（保留侧随 A→B 方向定义） */
export interface SectionLineState {
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    retainedSide: 'LEFT' | 'RIGHT'
}

/** 高亮来源：用于区分三维点击、二维点击与程序调用（F3 双向联动取证） */
export type SectionHighlightSource = '3d' | '2d' | 'external' | null

/** 请求流水账：拖动时便于核对“过期响应被丢弃/被取消” */
export interface SectionRequestInfo {
    /** 已发起请求组数（一组双 POST 计 1） */
    issued: number
    /** 已应用（成为当前 result）的响应组数 */
    applied: number
    /** 被取消的请求组数 */
    aborted: number
    /** 响应已返回但序号/代次已过期、被丢弃的请求组数 */
    dropped: number
    lastReason: string
    lastRequestedAt: number
    lastAppliedAt: number
    lastLatencyMs: number
}

/** 环缓存上限：最近 8 组或 32 MiB，先到为限 */
export const RING_CACHE_MAX_ENTRIES = 8
export const RING_CACHE_MAX_BYTES = 32 * 1024 * 1024
/** 连续输入至多每 150 ms 发一组双 POST（≤ 7 组/秒） */
export const SECTION_GROUP_INTERVAL_MS = 150

export interface SectionLineMutationInfo {
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    previous: { a: SectionPoint2; b: SectionPoint2; corridorHalfWidthM: number } | null
    reason: string
    immediate: boolean
}

export interface SectionTargetInfo {
    targetSeq: number
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    reason: string
    immediate: boolean
}

export interface SectionGroupInfo {
    seq: number
    targetSeq: number
    epoch: number
    reason: string
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    snapshotKey: string
    pinnedModelVersionId: string | null
}

export interface SectionResultHookInfo extends SectionGroupInfo {
    latencyMs: number
    result?: SectionResult
    corridor?: SectionCorridor
    message?: string
}

/** 同屏联动钩子（analysisLinkStore 注入；sectionStore 不反向 import 状态 store） */
export interface SectionLinkHooks {
    onLineMutated?: (info: SectionLineMutationInfo) => { baseChanged: boolean } | void
    onTargetScheduled?: (info: SectionTargetInfo) => void
    onTargetSatisfied?: (info: SectionTargetInfo & { snapshotKey: string }) => void
    onEpochChanged?: (epoch: number, reason: string) => void
    onGroupStart?: (info: SectionGroupInfo) => void
    onRingApplied?: (info: SectionResultHookInfo & { result: SectionResult }) => void
    onCorridorApplied?: (info: SectionResultHookInfo & { corridor: SectionCorridor }) => void
    onRingError?: (info: SectionResultHookInfo & { message: string }) => void
    onCorridorError?: (info: SectionResultHookInfo & { message: string }) => void
    onRingCached?: (info: SectionResultHookInfo & { result: SectionResult }) => void
}

interface LineTarget {
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
}

interface DesiredTarget {
    line: LineTarget
    pinned: string | null
    targetSeq: number
    reason: string
    key: string
}

interface FlightGroup {
    seq: number
    epoch: number
    targetSeq: number
    requestLine: LineTarget
    pinned: string | null
    lineKey: string
    reason: string
    snapshot: SectionSnapshot | null
    snapshotKey: string
    controller: AbortController
    ringController: AbortController
    corridorController: AbortController
    startedAt: number
    cancelled: boolean
    settled: boolean
    allowCache: boolean
    resolve: (ok: boolean) => void
    promise: Promise<boolean>
}

interface CacheEntry {
    key: string
    result: SectionResult | null
    corridor: SectionCorridor | null
    bytes: number
    at: number
}

/** 仅连续交互（拖动/扫掠/回点）复用环缓存；显式编辑/初始/书签始终重新请求 */
const CACHE_REASONS = new Set(['drag', 'drag-end', 'sweep', 'trend-seek', 'sweep-seek', 'seek'])

/**
 * 剖面填充面会话状态（含 P6c 请求调度）。
 *
 * 一份环数据（SectionResult）同时驱动三维填充面与二维剖面图：
 * - 三维由 SceneCanvas 交给 SectionFillManager 重建网格；
 * - 二维由 SectionProfileChart 直接画环与选层厚度曲线；
 * - 两条 POST（section 与 section-boreholes）使用同一冻结快照，单路失败只禁用依赖项。
 *
 * P6c 调度约定：
 * - 连续输入（拖动/扫掠）合并到至多每 150 ms 一组双 POST；同一时间仅一组在途，
 *   一个可覆盖的待发目标；
 * - 松手、暂停、自然结束、反向定位立即清待发并优先提交最终目标；
 *   若在途组与最终目标同键则复用，否则取消旧组并使旧结果失效；
 * - 基准线变化、关闭工具、切版本递增 sessionEpoch，取消定时器/请求/缓存并通知监听方；
 * - 晚到/过期 epoch 的结果不得回写。
 */
export const useSectionStore = defineStore('section', () => {
    const workContext = useWorkContextStore()

    /** 后端（夹具或 Java W4 接口）返回的完整剖面环数据（最近一次已应用结果）；
     * shallowRef：环顶点数据量大且只整体替换，避免 Vue 深度代理造成逐顶点 get 开销 */
    const result = shallowRef<SectionResult | null>(null)
    const corridor = shallowRef<SectionCorridor | null>(null)
    const ringLoading = ref(false)
    const corridorLoading = ref(false)
    const ringError = ref<string | null>(null)
    const corridorError = ref<string | null>(null)
    const loading = computed(() => ringLoading.value || corridorLoading.value)
    const loadError = computed(() => ringError.value ?? corridorError.value)

    /** 结果与走廊各自的快照键：不同键绝不拼图 */
    const ringSnapshotKey = ref('')
    const corridorSnapshotKey = ref('')
    const pairedSnapshotKey = computed(() => (
        ringSnapshotKey.value && ringSnapshotKey.value === corridorSnapshotKey.value ? ringSnapshotKey.value : ''
    ))

    /** 会话代次：基准线变化/关工具/切版本递增 */
    const sessionEpoch = ref(0)
    const sessionEpochReason = ref('')
    /** 目标序号：每次目标线变化递增；结果应用时带同一序号 */
    const targetSeq = ref(0)

    const cacheStats = reactive({
        entries: 0,
        bytes: 0,
        hits: 0,
        misses: 0,
        limitEntries: RING_CACHE_MAX_ENTRIES,
        limitBytes: RING_CACHE_MAX_BYTES,
    })

    /**
     * 本次数据源信息（fixture | java + 项目/版本/端点），供面板与取证脚本读取。
     * 依赖响应式的 contextKey：版本解析完成或切换项目后，面板文字立刻跟着变。
     */
    const sourceInfo = computed(() => {
        void workContext.contextKey
        return getSectionSourceInfo()
    })

    /** 是否注入了测试/联调 provider（决定 fixture 下能否编辑任意线） */
    const hasCustomProvider = ref(hasSectionProviderOverride())

    /** 三维填充面显示开关（关闭时释放网格，开启时按环数据重建） */
    const enabled = ref(false)

    /** 剖面线端点拖动开关（F3） */
    const lineEditing = ref(false)
    const picking = ref(false)

    /** 当前高亮的剖面对象编码（三维点击与二维点击双向同步） */
    const highlightedObjectCode = ref<string | null>(null)

    /** 最近一次高亮是由哪一侧触发的（取证用） */
    const highlightSource = ref<SectionHighlightSource>(null)

    /** 按对象的显隐与透明度（0.05~1），key 为 objectCode */
    const objectStates = reactive<Record<string, { visible: boolean; opacity: number }>>({})

    /** 剖面线（端点使用项目 CRS 真实坐标，与 W4 接口一致） */
    const line = reactive<SectionLineState>({
        a: { ...DEFAULT_SECTION_REQUEST.a },
        b: { ...DEFAULT_SECTION_REQUEST.b },
        corridorHalfWidthM: DEFAULT_SECTION_REQUEST.corridorHalfWidthM ?? 300,
        retainedSide: 'LEFT',
    })

    /** 计算中保留旧图，但明确标注它不属于当前线。 */
    const stale = computed(() => Boolean(result.value && (
        Math.abs(result.value.a.x - line.a.x) > 1e-6 || Math.abs(result.value.a.y - line.a.y) > 1e-6
        || Math.abs(result.value.b.x - line.b.x) > 1e-6 || Math.abs(result.value.b.y - line.b.y) > 1e-6
        || Math.abs(result.value.corridorHalfWidthM - line.corridorHalfWidthM) > 1e-9)))

    /**
     * 固定版本：书签恢复旧版本时置为书签的 modelVersionId，
     * 保证“保存后发布新版本，旧书签仍可读原版本”（BREAKDOWN §5 W6-01）。
     * null 表示跟随项目当前版本。
     */
    const pinnedModelVersionId = ref<string | null>(null)

    /** 请求流水账（不参与渲染，仅面板/自动化读取） */
    const requestInfo = reactive<SectionRequestInfo>({
        issued: 0,
        applied: 0,
        aborted: 0,
        dropped: 0,
        lastReason: '',
        lastRequestedAt: 0,
        lastAppliedAt: 0,
        lastLatencyMs: 0,
    })

    const objects = computed<SectionObject[]>(() => result.value?.objects ?? [])

    /** 沿线长度（m），二维图横轴与书签校验共用 */
    const lineLengthM = computed(() => Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y))

    /** 任意线请求能力：Java 正式接口或注入的测试 provider */
    const canEditLine = computed(() => {
        void workContext.contextKey
        return getSectionSourceInfo().source === 'java' || hasCustomProvider.value
    })

    // ==================== 调度器内部状态 ====================

    let linkHooks: SectionLinkHooks | null = null
    let inFlight: FlightGroup | null = null
    let pending: DesiredTarget | null = null
    let throttleTimer: ReturnType<typeof setTimeout> | null = null
    let lastIssueAt = 0
    let requestSeq = 0
    let appliedSeq = 0
    let currentSnapshot: SectionSnapshot | null = null
    let lastAppliedKey = ''
    let lastAppliedRawKey = ''
    let lastAppliedEpoch = -1
    let lastNotifiedLine: LineTarget | null = null
    const ringCache = new Map<string, CacheEntry>()
    let cacheBytes = 0

    function snapshotKey(snapshot: SectionSnapshot) {
        // 项目也进键：同一端点在不同项目里不是同一份结果。
        return `${snapshot.projectId}|${JSON.stringify(sectionBody(snapshot))}`
    }

    function rawKey(target: { a: SectionPoint2; b: SectionPoint2; corridorHalfWidthM: number }, pinned: string | null) {
        return `${pinned ?? ''}|${target.a.x}|${target.a.y}|${target.b.x}|${target.b.y}|${target.corridorHalfWidthM}`
    }

    function captureLine(): LineTarget {
        return {
            a: { x: line.a.x, y: line.a.y },
            b: { x: line.b.x, y: line.b.y },
            corridorHalfWidthM: line.corridorHalfWidthM,
        }
    }

    function cloneLine(target: LineTarget): LineTarget {
        return {
            a: { x: target.a.x, y: target.a.y },
            b: { x: target.b.x, y: target.b.y },
            corridorHalfWidthM: target.corridorHalfWidthM,
        }
    }

    function lineChanged(target: LineTarget) {
        if (!lastNotifiedLine) return true
        return lastNotifiedLine.a.x !== target.a.x || lastNotifiedLine.a.y !== target.a.y
            || lastNotifiedLine.b.x !== target.b.x || lastNotifiedLine.b.y !== target.b.y
            || lastNotifiedLine.corridorHalfWidthM !== target.corridorHalfWidthM
    }

    /**
     * 只有 Java 正式接口才冻结快照并请求走廊。
     * 注入测试 provider / 显式夹具模式保留原有的单请求路径（无走廊数据）。
     */
    function usesJavaSnapshot() {
        return getSectionDataSource() === 'java' && !hasSectionProviderOverride()
    }

    function isAbortError(err: unknown) {
        return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
    }

    function clearTimer() {
        if (throttleTimer) {
            clearTimeout(throttleTimer)
            throttleTimer = null
        }
    }

    function scheduleTimer(delay: number, fn: () => void) {
        clearTimer()
        throttleTimer = setTimeout(() => {
            throttleTimer = null
            fn()
        }, Math.max(0, delay))
    }

    // ==================== 环缓存（最近 8 组或 32 MiB） ====================

    function refreshCacheStats() {
        cacheStats.entries = ringCache.size
        cacheStats.bytes = cacheBytes
    }

    function clearCache() {
        ringCache.clear()
        cacheBytes = 0
        refreshCacheStats()
    }

    function cacheTouch(key: string) {
        const entry = ringCache.get(key)
        if (!entry) return
        ringCache.delete(key)
        ringCache.set(key, entry)
    }

    function evictCache() {
        while (ringCache.size > RING_CACHE_MAX_ENTRIES || cacheBytes > RING_CACHE_MAX_BYTES) {
            const oldestKey = ringCache.keys().next().value as string | undefined
            if (oldestKey === undefined) break
            const entry = ringCache.get(oldestKey)
            if (entry) cacheBytes -= entry.bytes
            ringCache.delete(oldestKey)
        }
        refreshCacheStats()
    }

    function cacheWritePart(key: string, patch: { result?: SectionResult; corridor?: SectionCorridor }) {
        if (!key) return
        const previous = ringCache.get(key)
        const result = patch.result ?? previous?.result ?? null
        const corridorNext = patch.corridor ?? previous?.corridor ?? null
        const bytes = estimateSectionBytes(result, corridorNext)
        if (previous) cacheBytes -= previous.bytes
        ringCache.delete(key)
        ringCache.set(key, { key, result, corridor: corridorNext, bytes, at: Date.now() })
        cacheBytes += bytes
        evictCache()
    }

    function cacheReadComplete(key: string): CacheEntry | null {
        const entry = ringCache.get(key)
        if (entry && entry.result && entry.corridor && entry.result.corridorHalfWidthM === entry.corridor.corridorHalfWidthM
            && Math.abs(entry.result.a.x - entry.corridor.a.x) < 1e-9
            && Math.abs(entry.result.a.y - entry.corridor.a.y) < 1e-9
            && Math.abs(entry.result.b.x - entry.corridor.b.x) < 1e-9
            && Math.abs(entry.result.b.y - entry.corridor.b.y) < 1e-9) {
            cacheTouch(key)
            cacheStats.hits += 1
            return entry
        }
        cacheStats.misses += 1
        return null
    }

    // ==================== 会话代次与取消 ====================

    function abortGroupControllers(group: FlightGroup) {
        try { group.controller.abort() } catch { /* ignore */ }
        try { group.ringController.abort() } catch { /* ignore */ }
        try { group.corridorController.abort() } catch { /* ignore */ }
    }

    /** 取消在途组：标记取消、计数 aborted、解析 false，后续响应不得回写 */
    function cancelGroup(group: FlightGroup | null, reason = 'superseded') {
        if (!group || group.settled) return
        group.cancelled = true
        group.settled = true
        requestInfo.aborted += 1
        requestInfo.lastReason = reason
        abortGroupControllers(group)
        if (inFlight === group) {
            inFlight = null
            ringLoading.value = false
            corridorLoading.value = false
        }
        group.resolve(false)
    }

    /**
     * 递增会话代次：取消定时器、待发目标与在途请求，清空环缓存，通知联动层。
     * 基准线变化 / 关工具 / 切版本 / 书签恢复调用。
     */
    function bumpEpoch(reason = 'epoch') {
        sessionEpoch.value += 1
        sessionEpochReason.value = reason
        clearTimer()
        pending = null
        const group = inFlight
        if (group) {
            inFlight = null
            cancelGroup(group, `epoch:${reason}`)
        }
        ringLoading.value = false
        corridorLoading.value = false
        currentSnapshot = null
        lastAppliedKey = ''
        lastAppliedRawKey = ''
        lastAppliedEpoch = -1
        appliedSeq = 0
        clearCache()
        linkHooks?.onEpochChanged?.(sessionEpoch.value, reason)
    }

    function setLinkHooks(hooks: SectionLinkHooks | null) {
        linkHooks = hooks
    }

    /**
     * 让当前请求调度静止但不销毁会话（切入统计隐藏场景时用）：
     * 清定时器/待发并在途取消；已算结果、趋势、缓存与代次保留，回来不自动续播也不补发请求。
     */
    function quiesce(reason = 'quiesce') {
        clearTimer()
        pending = null
        const group = inFlight
        if (group) {
            inFlight = null
            cancelGroup(group, reason)
        }
        ringLoading.value = false
        corridorLoading.value = false
    }

    /** 书签恢复/外部同步：把当前线记为已通知，不触发基准线判定 */
    function markLineNotified(target?: Partial<LineTarget> | null) {
        const current = captureLine()
        if (target) {
            if (typeof target.corridorHalfWidthM === 'number') current.corridorHalfWidthM = target.corridorHalfWidthM
            if (target.a) current.a = { ...target.a }
            if (target.b) current.b = { ...target.b }
        }
        lastNotifiedLine = current
    }

    /** 通知联动层线变化；返回基准线是否变化（用于决定 epoch 递增） */
    function notifyLineMutation(reason: string, immediate: boolean): boolean {
        const current = captureLine()
        if (!lineChanged(current)) return false
        const previous = lastNotifiedLine ? cloneLine(lastNotifiedLine) : null
        lastNotifiedLine = cloneLine(current)
        const hookResult = linkHooks?.onLineMutated?.({
            a: { ...current.a }, b: { ...current.b }, corridorHalfWidthM: current.corridorHalfWidthM,
            previous, reason, immediate,
        })
        const baseChanged = Boolean(hookResult && hookResult.baseChanged)
        if (baseChanged) bumpEpoch('base-line')
        return baseChanged
    }

    // ==================== 结果应用 ====================

    /** 把新结果写入会话，并保留仍存在的对象显隐/透明度设置 */
    function applyResult(next: SectionResult) {
        result.value = next
        const codes = new Set(next.objects.map(obj => obj.objectCode))
        for (const obj of next.objects) {
            if (!objectStates[obj.objectCode]) {
                objectStates[obj.objectCode] = { visible: true, opacity: 1 }
            }
        }
        for (const key of Object.keys(objectStates)) {
            if (!codes.has(key)) delete objectStates[key]
        }
        if (highlightedObjectCode.value && !codes.has(highlightedObjectCode.value)) {
            highlightedObjectCode.value = null
            highlightSource.value = null
        }
        ringError.value = null
    }

    function groupInfo(group: FlightGroup, snapshotKeyValue: string): SectionGroupInfo {
        return {
            seq: group.seq,
            targetSeq: group.targetSeq,
            epoch: group.epoch,
            reason: group.reason,
            a: { ...group.requestLine.a },
            b: { ...group.requestLine.b },
            corridorHalfWidthM: group.requestLine.corridorHalfWidthM,
            snapshotKey: snapshotKeyValue,
            pinnedModelVersionId: group.pinned,
        }
    }

    function canSkipDesired(desired: DesiredTarget) {
        if (lastAppliedRawKey !== desired.key || lastAppliedEpoch !== sessionEpoch.value) return false
        if (ringError.value) return false
        if (usesJavaSnapshot()) {
            return Boolean(corridor.value && corridorSnapshotKey.value && corridorSnapshotKey.value === ringSnapshotKey.value)
        }
        return true
    }

    function finishGroup(group: FlightGroup, ok: boolean) {
        if (group.settled) return
        group.settled = true
        if (inFlight === group) {
            inFlight = null
            ringLoading.value = false
            corridorLoading.value = false
        }
        group.resolve(ok)
        if (pending && !inFlight) pump()
    }

    function pump() {
        if (!pending || inFlight) return
        const now = performance.now()
        const wait = Math.max(0, SECTION_GROUP_INTERVAL_MS - (now - lastIssueAt))
        if (wait > 0) {
            scheduleTimer(wait, pump)
            return
        }
        const desired = pending
        pending = null
        if (canSkipDesired(desired)) {
            lastAppliedEpoch = sessionEpoch.value
            linkHooks?.onTargetSatisfied?.({ ...desiredTargetInfo(desired), snapshotKey: lastAppliedKey })
            return
        }
        void startGroup(desired)
    }

    function desiredTargetInfo(desired: DesiredTarget): SectionTargetInfo {
        return {
            targetSeq: desired.targetSeq,
            a: { ...desired.line.a },
            b: { ...desired.line.b },
            corridorHalfWidthM: desired.line.corridorHalfWidthM,
            reason: desired.reason,
            immediate: false,
        }
    }

    function startGroup(desired: DesiredTarget): Promise<boolean> {
        const seq = ++requestSeq
        const controller = new AbortController()
        let resolveFn!: (ok: boolean) => void
        const promise = new Promise<boolean>((resolve) => { resolveFn = resolve })
        const group: FlightGroup = {
            seq,
            epoch: sessionEpoch.value,
            targetSeq: desired.targetSeq,
            requestLine: cloneLine(desired.line),
            pinned: desired.pinned,
            lineKey: desired.key,
            reason: desired.reason,
            snapshot: null,
            snapshotKey: '',
            controller,
            ringController: new AbortController(),
            corridorController: new AbortController(),
            startedAt: performance.now(),
            cancelled: false,
            settled: false,
            allowCache: CACHE_REASONS.has(desired.reason) && usesJavaSnapshot(),
            resolve: resolveFn,
            promise,
        }
        inFlight = group
        lastIssueAt = performance.now()
        linkHooks?.onGroupStart?.(groupInfo(group, ''))
        if (!usesJavaSnapshot()) {
            void runProviderGroup(group)
        } else {
            void runJavaGroup(group)
        }
        return promise
    }

    async function runProviderGroup(group: FlightGroup) {
        requestInfo.issued += 1
        requestInfo.lastReason = group.reason
        requestInfo.lastRequestedAt = Date.now()
        ringLoading.value = true
        corridorLoading.value = false
        ringError.value = null
        corridorError.value = null
        corridor.value = null
        corridorSnapshotKey.value = ''
        try {
            const next = await fetchSectionResult(
                { ...cloneLine(group.requestLine), modelVersionId: group.pinned || undefined },
                { signal: group.ringController.signal },
            )
            if (group.cancelled || group.epoch !== sessionEpoch.value || appliedSeq > group.seq) {
                if (!group.cancelled) requestInfo.dropped += 1
                finishGroup(group, false)
                return
            }
            const key = `${group.lineKey}|${next.modelVersionId ?? 'fixture'}`
            group.snapshotKey = key
            const latencyMs = performance.now() - group.startedAt
            applyResult(next)
            lastAppliedKey = key
            lastAppliedRawKey = group.lineKey
            lastAppliedEpoch = group.epoch
            appliedSeq = Math.max(appliedSeq, group.seq)
            ringSnapshotKey.value = key
            requestInfo.applied += 1
            requestInfo.lastAppliedAt = Date.now()
            requestInfo.lastLatencyMs = latencyMs
            linkHooks?.onRingApplied?.({
                ...groupInfo(group, key), result: next, latencyMs,
            })
            finishGroup(group, true)
        } catch (err) {
            if (isAbortError(err)) {
                if (!group.cancelled) requestInfo.aborted += 1
            } else if (!group.cancelled && group.epoch === sessionEpoch.value) {
                const message = err instanceof Error ? err.message : String(err)
                ringError.value = message
                linkHooks?.onRingError?.({
                    ...groupInfo(group, group.snapshotKey), message, latencyMs: performance.now() - group.startedAt,
                })
            } else if (!group.cancelled) {
                requestInfo.dropped += 1
            }
            finishGroup(group, false)
        } finally {
            if (inFlight === group) ringLoading.value = false
        }
    }

    async function runJavaGroup(group: FlightGroup) {
        corridor.value = null
        corridorSnapshotKey.value = ''
        corridorError.value = null
        ringError.value = null
        let snapshot: SectionSnapshot
        try {
            snapshot = await freezeSectionSnapshot(
                { ...cloneLine(group.requestLine), modelVersionId: group.pinned || undefined },
                group.controller.signal,
            )
        } catch (err) {
            if (isAbortError(err)) {
                if (!group.cancelled) requestInfo.aborted += 1
            } else if (!group.cancelled && group.epoch === sessionEpoch.value) {
                const message = err instanceof Error ? err.message : String(err)
                ringError.value = message
                corridorError.value = message
                linkHooks?.onRingError?.({
                    ...groupInfo(group, ''), message, latencyMs: performance.now() - group.startedAt,
                })
            } else if (!group.cancelled) {
                requestInfo.dropped += 1
            }
            finishGroup(group, false)
            return
        }
        if (group.cancelled || group.settled || group.epoch !== sessionEpoch.value) {
            if (!group.cancelled) requestInfo.dropped += 1
            finishGroup(group, false)
            return
        }
        const key = snapshotKey(snapshot)
        group.snapshot = snapshot
        group.snapshotKey = key
        currentSnapshot = snapshot

        // 环缓存命中（仅连续拖动/扫掠/回点）：直接应用完整环+走廊，不占网络
        if (group.allowCache) {
            const cached = cacheReadComplete(key)
            if (cached && cached.result && cached.corridor) {
                if (group.cancelled || group.settled || group.epoch !== sessionEpoch.value || appliedSeq > group.seq) {
                    finishGroup(group, false)
                    return
                }
                ringLoading.value = true
                corridorLoading.value = true
                const latencyMs = performance.now() - group.startedAt
                applyResult(cached.result)
                corridor.value = cached.corridor
                corridorError.value = null
                lastAppliedKey = key
                lastAppliedRawKey = group.lineKey
                lastAppliedEpoch = group.epoch
                appliedSeq = Math.max(appliedSeq, group.seq)
                ringSnapshotKey.value = key
                corridorSnapshotKey.value = key
                requestInfo.applied += 1
                requestInfo.lastAppliedAt = Date.now()
                requestInfo.lastLatencyMs = latencyMs
                const info = groupInfo(group, key)
                linkHooks?.onRingApplied?.({ ...info, result: cached.result, latencyMs })
                linkHooks?.onRingCached?.({ ...info, result: cached.result, latencyMs })
                linkHooks?.onCorridorApplied?.({ ...info, corridor: cached.corridor, latencyMs })
                finishGroup(group, true)
                return
            }
        }

        requestInfo.issued += 1
        requestInfo.lastReason = group.reason
        requestInfo.lastRequestedAt = Date.now()
        ringLoading.value = true
        corridorLoading.value = true

        const ringTask = (async () => {
            try {
                const next = await fetchSectionResultForSnapshot(snapshot, group.ringController.signal)
                if (group.cancelled || group.epoch !== sessionEpoch.value || appliedSeq > group.seq) {
                    if (!group.cancelled) requestInfo.dropped += 1
                    return false
                }
                const latencyMs = performance.now() - group.startedAt
                applyResult(next)
                lastAppliedKey = key
                lastAppliedRawKey = group.lineKey
                lastAppliedEpoch = group.epoch
                appliedSeq = Math.max(appliedSeq, group.seq)
                ringSnapshotKey.value = key
                requestInfo.applied += 1
                requestInfo.lastAppliedAt = Date.now()
                requestInfo.lastLatencyMs = latencyMs
                cacheWritePart(key, { result: next })
                linkHooks?.onRingApplied?.({ ...groupInfo(group, key), result: next, latencyMs })
                return true
            } catch (err) {
                if (isAbortError(err)) {
                    if (!group.cancelled) requestInfo.aborted += 1
                } else if (!group.cancelled && group.epoch === sessionEpoch.value) {
                    const message = err instanceof Error ? err.message : String(err)
                    ringError.value = message
                    linkHooks?.onRingError?.({
                        ...groupInfo(group, key), message, latencyMs: performance.now() - group.startedAt,
                    })
                } else if (!group.cancelled) {
                    requestInfo.dropped += 1
                }
                return false
            } finally {
                if (inFlight === group) ringLoading.value = false
            }
        })()

        const corridorTask = (async () => {
            try {
                const next = await fetchSectionCorridor(snapshot, group.corridorController.signal)
                if (group.cancelled || group.epoch !== sessionEpoch.value || appliedSeq > group.seq) {
                    if (!group.cancelled) requestInfo.dropped += 1
                    return false
                }
                const latencyMs = performance.now() - group.startedAt
                corridor.value = next
                corridorSnapshotKey.value = key
                corridorError.value = null
                cacheWritePart(key, { corridor: next })
                linkHooks?.onCorridorApplied?.({ ...groupInfo(group, key), corridor: next, latencyMs })
                return true
            } catch (err) {
                if (isAbortError(err)) {
                    if (!group.cancelled) requestInfo.aborted += 1
                } else if (!group.cancelled && group.epoch === sessionEpoch.value) {
                    const message = err instanceof Error ? err.message : String(err)
                    const text = `走廊加载失败：${message}`
                    corridorError.value = text
                    linkHooks?.onCorridorError?.({
                        ...groupInfo(group, key), message: text, latencyMs: performance.now() - group.startedAt,
                    })
                } else if (!group.cancelled) {
                    requestInfo.dropped += 1
                }
                return false
            } finally {
                if (inFlight === group) corridorLoading.value = false
            }
        })()

        const [ringOk] = await Promise.all([ringTask, corridorTask])
        finishGroup(group, ringOk)
    }

    async function submitUrgent(desired: DesiredTarget): Promise<boolean> {
        clearTimer()
        pending = null
        const current = inFlight
        if (current && !current.settled && current.epoch === sessionEpoch.value && current.lineKey === desired.key) {
            // 复用相同在途键，并把目标序号提升为最终目标（末帧收敛）
            current.targetSeq = desired.targetSeq
            current.reason = desired.reason
            return current.promise
        }
        if (current) cancelGroup(current, 'superseded-urgent')
        if (canSkipDesired(desired)) {
            lastAppliedEpoch = sessionEpoch.value
            linkHooks?.onTargetSatisfied?.({ ...desiredTargetInfo(desired), snapshotKey: lastAppliedKey })
            return true
        }
        return startGroup(desired)
    }

    function scheduleDesired(desired: DesiredTarget, urgent: boolean) {
        if (urgent) {
            void submitUrgent(desired)
            return
        }
        pending = desired
        pump()
    }

    // ==================== 对外请求入口 ====================

    /**
     * 立即提交当前线（初始加载/手动编辑/书签恢复/两点选线/重试）。
     * 返回是否把本次响应真正应用为当前结果。
     */
    async function requestSection(reason = 'manual'): Promise<boolean> {
        notifyLineMutation(reason, true)
        targetSeq.value += 1
        const seq = targetSeq.value
        const lineSnap = captureLine()
        const desired: DesiredTarget = {
            line: lineSnap,
            pinned: pinnedModelVersionId.value,
            targetSeq: seq,
            reason,
            key: rawKey(lineSnap, pinnedModelVersionId.value),
        }
        linkHooks?.onTargetScheduled?.({
            targetSeq: seq, a: { ...lineSnap.a }, b: { ...lineSnap.b },
            corridorHalfWidthM: lineSnap.corridorHalfWidthM, reason, immediate: true,
        })
        return submitUrgent(desired)
    }

    /** 走廊失败只重试当前冻结快照，不重新取端点/版本。 */
    async function retryCorridor() {
        const snapshot = currentSnapshot
        if (!snapshot) return requestSection('corridor-retry')
        const key = snapshotKey(snapshot)
        const epochAtStart = sessionEpoch.value
        corridorControllerRetry?.abort()
        const controller = new AbortController()
        corridorControllerRetry = controller
        corridorLoading.value = true
        corridorError.value = null
        try {
            const next = await fetchSectionCorridor(snapshot, controller.signal)
            if (controller.signal.aborted || epochAtStart !== sessionEpoch.value) return
            corridor.value = next
            corridorSnapshotKey.value = key
            corridorError.value = null
            cacheWritePart(key, { corridor: next })
            const targetSeqNow = targetSeq.value
            const info: SectionGroupInfo = {
                seq: requestSeq, targetSeq: targetSeqNow, epoch: epochAtStart, reason: 'corridor-retry',
                a: { ...line.a }, b: { ...line.b }, corridorHalfWidthM: line.corridorHalfWidthM,
                snapshotKey: key, pinnedModelVersionId: pinnedModelVersionId.value,
            }
            linkHooks?.onCorridorApplied?.({ ...info, corridor: next, latencyMs: 0 })
        } catch (err) {
            if (!isAbortError(err) && !controller.signal.aborted && epochAtStart === sessionEpoch.value) {
                const message = err instanceof Error ? err.message : String(err)
                corridorError.value = `走廊加载失败：${message}`
                const info: SectionGroupInfo = {
                    seq: requestSeq, targetSeq: targetSeq.value, epoch: epochAtStart, reason: 'corridor-retry',
                    a: { ...line.a }, b: { ...line.b }, corridorHalfWidthM: line.corridorHalfWidthM,
                    snapshotKey: key, pinnedModelVersionId: pinnedModelVersionId.value,
                }
                linkHooks?.onCorridorError?.({ ...info, message: corridorError.value, latencyMs: 0 })
            }
        } finally {
            if (corridorControllerRetry === controller) {
                corridorLoading.value = false
                corridorControllerRetry = null
            }
        }
    }
    let corridorControllerRetry: AbortController | null = null

    /**
     * 联调/拖动用的合并请求：非 immediate 时连续输入合并到至多每 150 ms 一组；
     * `immediate` 用于松手/书签恢复/手动编辑，清待发并优先提交最终目标。
     */
    function queueSectionRequest(reason = 'line-change', immediate = false) {
        notifyLineMutation(reason, immediate)
        targetSeq.value += 1
        const seq = targetSeq.value
        const lineSnap = captureLine()
        const desired: DesiredTarget = {
            line: lineSnap,
            pinned: pinnedModelVersionId.value,
            targetSeq: seq,
            reason,
            key: rawKey(lineSnap, pinnedModelVersionId.value),
        }
        linkHooks?.onTargetScheduled?.({
            targetSeq: seq, a: { ...lineSnap.a }, b: { ...lineSnap.b },
            corridorHalfWidthM: lineSnap.corridorHalfWidthM, reason, immediate,
        })
        scheduleDesired(desired, immediate)
    }

    /** 暂停/自然结束/收起：清待发并优先提交当前目标（复用相同在途键） */
    function finalizePending(reason = 'finalize'): Promise<boolean> {
        notifyLineMutation(reason, true)
        clearTimer()
        const lineSnap = captureLine()
        const pinned = pinnedModelVersionId.value
        const keyNow = rawKey(lineSnap, pinned)
        const desired: DesiredTarget = {
            line: lineSnap,
            pinned,
            targetSeq: pending && pending.key === keyNow ? pending.targetSeq : targetSeq.value,
            reason,
            key: keyNow,
        }
        pending = null
        return submitUrgent(desired)
    }

    /** 拉取默认剖面（幂等：已有结果或正在拉取时不重复请求） */
    async function ensureLoaded(): Promise<boolean> {
        if (result.value) return true
        if (loading.value) return false
        return requestSection('initial')
    }

    /** 更新剖面线（不自动发请求，由调用方决定节流时机） */
    function setLine(a: SectionPoint2, b: SectionPoint2) {
        line.a = { x: a.x, y: a.y }
        line.b = { x: b.x, y: b.y }
    }

    /** 更新剖面线并发起联动请求（三维端点拖动的主入口） */
    function updateLine(a: SectionPoint2, b: SectionPoint2, immediate = false, reason?: string) {
        setLine(a, b)
        queueSectionRequest(reason ?? (immediate ? 'drag-end' : 'drag'), immediate)
    }

    /** 工程坐标手输：校验通过才一次性替换整条线。 */
    function editLine(a: SectionPoint2, b: SectionPoint2, corridorHalfWidthM: number) {
        pinnedModelVersionId.value = null
        if (![a.x, a.y, b.x, b.y, corridorHalfWidthM].every(Number.isFinite)) {
            ringError.value = '端点与走廊半宽必须是有限数字'
            return false
        }
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1 || corridorHalfWidthM <= 0) {
            ringError.value = 'A、B 间距须至少 1 m，走廊半宽须大于 0'
            return false
        }
        setLine(a, b)
        line.corridorHalfWidthM = corridorHalfWidthM
        queueSectionRequest('manual-edit', true)
        return true
    }

    /** 恢复默认 B—B′ 线（不自动请求） */
    function resetLine() {
        setLine(DEFAULT_SECTION_REQUEST.a, DEFAULT_SECTION_REQUEST.b)
        line.corridorHalfWidthM = DEFAULT_SECTION_REQUEST.corridorHalfWidthM ?? 300
    }

    /** 切换保留侧：LEFT/RIGHT 随 A→B 方向定义（BREAKDOWN §2.2 P0-6） */
    function setRetainedSide(side: 'LEFT' | 'RIGHT') {
        line.retainedSide = side
    }

    /** 固定/解除固定剖面版本（书签恢复旧版本时使用） */
    function setPinnedModelVersion(versionId: string | null) {
        pinnedModelVersionId.value = versionId ? String(versionId) : null
    }

    function startPicking() {
        if (!canEditLine.value) return false
        enabled.value = true
        lineEditing.value = false
        picking.value = true
        return true
    }

    function setPicking(value: boolean) { picking.value = value }

    function cancelPicking() { picking.value = false }

    function setEnabled(value: boolean) {
        enabled.value = value
        if (!value) { lineEditing.value = false; picking.value = false }
    }

    /**
     * V2 工具开关关闭（P5-1）：除了释放三维填充面，还中止在途请求并清空环/走廊结果，
     * 保证“关闭即释放分析状态”，再次开启会重新向 Java 取数。
     */
    function close() {
        bumpEpoch('tool-close')
        if (inFlight) cancelGroup(inFlight, 'tool-close')
        clearTimer()
        pending = null
        currentSnapshot = null
        lastAppliedKey = ''
        lastAppliedRawKey = ''
        lastAppliedEpoch = -1
        lastNotifiedLine = null
        result.value = null
        corridor.value = null
        ringSnapshotKey.value = ''
        corridorSnapshotKey.value = ''
        ringLoading.value = false
        corridorLoading.value = false
        ringError.value = null
        corridorError.value = null
        enabled.value = false
        lineEditing.value = false
        picking.value = false
        highlightedObjectCode.value = null
        highlightSource.value = null
        for (const key of Object.keys(objectStates)) delete objectStates[key]
    }

    function setLineEditing(value: boolean) {
        // fixture 没有任意线数据源时不允许拖动，避免拿 B—B′ 的环冒充新剖面
        lineEditing.value = Boolean(value) && canEditLine.value
    }

    function setObjectVisible(objectCode: string, visible: boolean) {
        const state = objectStates[objectCode]
        if (state) state.visible = visible
    }

    function setObjectOpacity(objectCode: string, opacity: number) {
        const state = objectStates[objectCode]
        if (state) state.opacity = Math.min(1, Math.max(0.05, opacity))
    }

    /** 批量写回按对象状态（书签恢复用；结果尚未加载时也先落库，等新结果到达后保留） */
    function applyObjectStates(states: Array<{ objectCode: string; visible: boolean; opacity: number }>) {
        for (const item of states) {
            objectStates[item.objectCode] = {
                visible: Boolean(item.visible),
                opacity: Math.min(1, Math.max(0.05, item.opacity)),
            }
        }
    }

    /** 高亮切换：传同值编码重复点击即取消；source 记录触发侧 */
    function setHighlighted(objectCode: string | null, source: Exclude<SectionHighlightSource, null> = 'external') {
        if (objectCode !== null && objectCode === highlightedObjectCode.value) {
            highlightedObjectCode.value = null
            highlightSource.value = null
            return
        }
        setHighlightedExact(objectCode, source)
    }

    /** 非切换式高亮写入（悬停预览/锁定恢复用，不触发重复点击取消） */
    function setHighlightedExact(objectCode: string | null, source: Exclude<SectionHighlightSource, null> = 'external') {
        highlightedObjectCode.value = objectCode
        highlightSource.value = objectCode === null ? null : source
    }

    /** 注入测试/联调 provider（远程控制桥暴露；传 null 还原默认数据源） */
    function setSectionProvider(provider: SectionProvider | null) {
        setSectionProviderOverride(provider)
        hasCustomProvider.value = provider !== null
        if (!canEditLine.value) lineEditing.value = false
    }

    /** 离开工作区时清空会话（三维网格由 SceneCanvas 负责释放） */
    function resetSession() {
        bumpEpoch('session-reset')
        if (inFlight) cancelGroup(inFlight, 'session-reset')
        clearTimer()
        pending = null
        currentSnapshot = null
        lastAppliedKey = ''
        lastAppliedRawKey = ''
        lastAppliedEpoch = -1
        lastNotifiedLine = null
        result.value = null
        corridor.value = null
        ringSnapshotKey.value = ''
        corridorSnapshotKey.value = ''
        ringLoading.value = false
        corridorLoading.value = false
        ringError.value = null
        corridorError.value = null
        enabled.value = false
        lineEditing.value = false
        picking.value = false
        highlightedObjectCode.value = null
        highlightSource.value = null
        resetLine()
        pinnedModelVersionId.value = null
        // 上下文切换/离开工作区时清掉测试 provider，避免把上一个项目的模拟数据带进新上下文
        setSectionProviderOverride(null)
        hasCustomProvider.value = false
        requestInfo.issued = 0
        requestInfo.applied = 0
        requestInfo.aborted = 0
        requestInfo.dropped = 0
        requestInfo.lastReason = ''
        requestInfo.lastRequestedAt = 0
        requestInfo.lastAppliedAt = 0
        requestInfo.lastLatencyMs = 0
        for (const key of Object.keys(objectStates)) delete objectStates[key]
    }

    return {
        result,
        corridor,
        ringLoading,
        corridorLoading,
        ringError,
        corridorError,
        loading,
        loadError,
        stale,
        sourceInfo,
        hasCustomProvider,
        enabled,
        lineEditing,
        picking,
        highlightedObjectCode,
        highlightSource,
        objectStates,
        line,
        requestInfo,
        pinnedModelVersionId,
        objects,
        lineLengthM,
        canEditLine,
        sessionEpoch,
        sessionEpochReason,
        targetSeq,
        ringSnapshotKey,
        corridorSnapshotKey,
        pairedSnapshotKey,
        cacheStats,
        ensureLoaded,
        requestSection,
        retryCorridor,
        queueSectionRequest,
        finalizePending,
        setLine,
        updateLine,
        editLine,
        resetLine,
        setRetainedSide,
        setPinnedModelVersion,
        setEnabled,
        close,
        setLineEditing,
        startPicking,
        setPicking,
        cancelPicking,
        setObjectVisible,
        setObjectOpacity,
        applyObjectStates,
        setHighlighted,
        setHighlightedExact,
        setSectionProvider,
        resetSession,
        setLinkHooks,
        quiesce,
        bumpEpoch,
        markLineNotified,
    }
})
