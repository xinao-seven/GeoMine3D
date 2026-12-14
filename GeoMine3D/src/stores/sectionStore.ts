import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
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
    /** 已发起请求数 */
    issued: number
    /** 已应用（成为当前 result）的响应数 */
    applied: number
    /** 被 AbortController 取消的请求数 */
    aborted: number
    /** 响应已返回但序号已过期、被丢弃的数 */
    dropped: number
    lastReason: string
    lastRequestedAt: number
    lastAppliedAt: number
    lastLatencyMs: number
}

/**
 * 剖面填充面会话状态。
 *
 * 一份环数据（SectionResult）同时驱动三维填充面与二维剖面图：
 * 三维侧由 SceneCanvas 把 result 交给 SectionFillManager 重建网格，
 * 二维侧由 SectionProfileChart 直接画环；两侧都不再各自计算嵌套层级
 * （后端 DTO 已带 depth/role/netSign），保证“图上和三维里看到的是同一组数字”。
 *
 * F3 追加的“同线联动”约定：
 * - `line` 是唯一权威的剖面线状态，拖动时由三维端点手柄写入；
 * - 每次请求带 AbortController，新请求会取消旧请求；即使旧响应晚到，
 *   也用序号判断丢弃，避免“拖到最后却显示中间结果”；
 * - 请求节流采用“立即发 + 冷却窗口”，拖动过程中也会持续刷新，而不是等松手。
 */
export const useSectionStore = defineStore('section', () => {
    const workContext = useWorkContextStore()

    /** 后端（夹具或 Java W4 接口）返回的完整剖面环数据 */
    const result = ref<SectionResult | null>(null)
    const corridor = ref<SectionCorridor | null>(null)
    const ringLoading = ref(false)
    const corridorLoading = ref(false)
    const ringError = ref<string | null>(null)
    const corridorError = ref<string | null>(null)
    const loading = computed(() => ringLoading.value || corridorLoading.value)
    const loadError = computed(() => ringError.value ?? corridorError.value)
    let currentSnapshot: SectionSnapshot | null = null
    let lastAppliedKey = ''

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

    let controller: AbortController | null = null
    let corridorController: AbortController | null = null
    let requestSeq = 0
    let snapshotSeq = 0
    let throttleTimer: ReturnType<typeof setTimeout> | null = null
    const REQUEST_THROTTLE_MS = 110

    function snapshotKey(snapshot: SectionSnapshot) {
        // 项目也进键：同一端点在不同项目里不是同一份结果。
        return `${snapshot.projectId}|${JSON.stringify(sectionBody(snapshot))}`
    }

    /**
     * 只有 Java 正式接口才冻结快照并请求走廊。
     * 注入测试 provider / 显式夹具模式保留原有的单请求路径（无走廊数据）。
     */
    function usesJavaSnapshot() {
        return getSectionDataSource() === 'java' && !hasSectionProviderOverride()
    }

    /** 当前走廊结果是否就是这份快照的（用于“同快照不重复计算”判断）。 */
    function corridorMatchesSnapshot(snapshot: SectionSnapshot) {
        const data = corridor.value
        return Boolean(data
            && String(data.modelVersionId) === snapshot.modelVersionId
            && Math.abs(data.a.x - snapshot.a.x) <= 1e-6 && Math.abs(data.a.y - snapshot.a.y) <= 1e-6
            && Math.abs(data.b.x - snapshot.b.x) <= 1e-6 && Math.abs(data.b.y - snapshot.b.y) <= 1e-6
            && Math.abs(data.corridorHalfWidthM - snapshot.corridorHalfWidthM) <= 1e-9)
    }

    function isAbortError(err: unknown) {
        return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
    }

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

    /**
     * 发起一次剖面请求（带取消与过期丢弃）。
     * 返回是否把本次响应真正应用为当前结果。
     */
    async function requestSection(reason = 'manual'): Promise<boolean> {
        const mySeq = ++requestSeq
        requestInfo.issued += 1
        requestInfo.lastReason = reason
        requestInfo.lastRequestedAt = Date.now()
        controller?.abort()
        corridorController?.abort()
        ringError.value = null
        corridorError.value = null
        const startedAt = performance.now()
        // 冻结调用发生时的端点/半宽：拖动期间 store 会继续变，但本次请求只认这一份。
        const requestLine = {
            a: { ...line.a }, b: { ...line.b }, corridorHalfWidthM: line.corridorHalfWidthM,
        }
        const pinned = pinnedModelVersionId.value || undefined

        // 夹具/注入 provider：沿用单请求路径（无走廊接口），保证既有验证脚本不回归。
        if (!usesJavaSnapshot()) {
            currentSnapshot = null
            corridor.value = null
            corridorLoading.value = false
            const current = new AbortController()
            controller = current
            ringLoading.value = true
            try {
                const next = await fetchSectionResult({ ...requestLine, modelVersionId: pinned }, { signal: current.signal })
                if (current.signal.aborted || mySeq !== requestSeq) {
                    requestInfo.dropped += 1
                    return false
                }
                applyResult(next)
                requestInfo.applied += 1
                requestInfo.lastAppliedAt = Date.now()
                requestInfo.lastLatencyMs = performance.now() - startedAt
                return true
            } catch (err) {
                if (isAbortError(err)) {
                    requestInfo.aborted += 1
                } else if (mySeq === requestSeq) {
                    ringError.value = err instanceof Error ? err.message : String(err)
                } else {
                    requestInfo.dropped += 1
                }
                return false
            } finally {
                if (mySeq === requestSeq) ringLoading.value = false
            }
        }

        const freezeSeq = ++snapshotSeq
        let snapshot: SectionSnapshot
        try {
            snapshot = await freezeSectionSnapshot({ ...requestLine, modelVersionId: pinned })
        } catch (err) {
            if (mySeq === requestSeq) {
                ringError.value = err instanceof Error ? err.message : String(err)
            }
            return false
        }
        if (mySeq !== requestSeq || freezeSeq !== snapshotSeq) return false
        // 同快照且走廊也齐了才跳过；只缺走廊时仍走下方“重发两路”，由单接口失败独立处理。
        if (snapshotKey(snapshot) === lastAppliedKey && corridorMatchesSnapshot(snapshot)) return true
        currentSnapshot = snapshot
        const current = new AbortController()
        controller = current
        const corridorCurrent = new AbortController()
        corridorController = corridorCurrent
        ringLoading.value = true
        corridorLoading.value = true

        const ringTask = (async () => {
            try {
                const next = await fetchSectionResultForSnapshot(snapshot, current.signal)
                if (current.signal.aborted || mySeq !== requestSeq) {
                    requestInfo.dropped += 1
                    return false
                }
                applyResult(next)
                lastAppliedKey = snapshotKey(snapshot)
                requestInfo.applied += 1
                requestInfo.lastAppliedAt = Date.now()
                requestInfo.lastLatencyMs = performance.now() - startedAt
                return true
            } catch (err) {
                if (isAbortError(err)) {
                    requestInfo.aborted += 1
                } else if (mySeq === requestSeq) {
                    ringError.value = err instanceof Error ? err.message : String(err)
                } else {
                    requestInfo.dropped += 1
                }
                return false
            } finally {
                if (mySeq === requestSeq) ringLoading.value = false
            }
        })()

        const corridorTask = (async () => {
            try {
                const next = await fetchSectionCorridor(snapshot, corridorCurrent.signal)
                if (corridorCurrent.signal.aborted || mySeq !== requestSeq) {
                    requestInfo.dropped += 1
                    return
                }
                corridor.value = next
                corridorError.value = null
            } catch (err) {
                if (isAbortError(err)) {
                    requestInfo.aborted += 1
                } else if (mySeq === requestSeq) {
                    corridorError.value = `走廊加载失败：${err instanceof Error ? err.message : String(err)}`
                } else {
                    requestInfo.dropped += 1
                }
            } finally {
                if (mySeq === requestSeq) corridorLoading.value = false
            }
        })()
        const [ok] = await Promise.all([ringTask, corridorTask])
        return ok
    }

    /** 走廊失败只重试当前冻结快照，不重新取端点/版本。 */
    async function retryCorridor() {
        const snapshot = currentSnapshot
        if (!snapshot) return requestSection('corridor-retry')
        corridorController?.abort()
        const current = new AbortController()
        corridorController = current
        corridorLoading.value = true
        corridorError.value = null
        try {
            const next = await fetchSectionCorridor(snapshot, current.signal)
            if (!current.signal.aborted && corridorController === current) corridor.value = next
        } catch (err) {
            if (!isAbortError(err) && !current.signal.aborted && corridorController === current) {
                corridorError.value = `走廊加载失败：${err instanceof Error ? err.message : String(err)}`
            }
        } finally {
            if (corridorController === current) corridorLoading.value = false
        }
    }

    /**
     * 联调/拖动用的请求节流：立即发一次，随后 110ms 内不再发。
     * `immediate` 用于松手/书签恢复，强制覆盖冷却窗口并发最后一帧。
     */
    function queueSectionRequest(reason = 'line-change', immediate = false) {
        if (throttleTimer) {
            if (!immediate) return
            clearTimeout(throttleTimer)
            throttleTimer = null
        }
        void requestSection(reason)
        if (immediate) return
        throttleTimer = setTimeout(() => {
            throttleTimer = null
        }, REQUEST_THROTTLE_MS)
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
    function updateLine(a: SectionPoint2, b: SectionPoint2, immediate = false) {
        setLine(a, b)
        // 末帧必须发：即使坐标与上一帧相同，也由 requestSection 的快照去重决定是否真的出网，
        // 否则节流窗口内的最后一帧可能永远不提交。
        queueSectionRequest(immediate ? 'drag-end' : 'drag', immediate)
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
     * 与 `setEnabled(false)` 区分：后者只关显示，供轴切互斥/脚本开关复用缓存结果。
     */
    function close() {
        requestSeq += 1
        snapshotSeq += 1
        if (throttleTimer) {
            clearTimeout(throttleTimer)
            throttleTimer = null
        }
        controller?.abort()
        corridorController?.abort()
        controller = null
        corridorController = null
        currentSnapshot = null
        lastAppliedKey = ''
        result.value = null
        corridor.value = null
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
        requestSeq += 1
        snapshotSeq += 1
        if (throttleTimer) {
            clearTimeout(throttleTimer)
            throttleTimer = null
        }
        controller?.abort()
        corridorController?.abort()
        controller = null
        corridorController = null
        currentSnapshot = null
        lastAppliedKey = ''
        result.value = null
        corridor.value = null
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
        ensureLoaded,
        requestSection,
        retryCorridor,
        queueSectionRequest,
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
        setSectionProvider,
        resetSession,
    }
})
