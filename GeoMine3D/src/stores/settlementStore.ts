import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { getWorkContext } from '@/api/workContext'
import { isAbortError } from '@/api/errors'
import {
    fetchSettlementProfile,
    listSettlementFields,
    resolveSettlementContext,
    type SettlementFieldContext,
    type SettlementFieldSummary,
    type SettlementManifest,
    type SettlementProfile,
    type SettlementStageInfo,
} from '@/api/settlement'
import { useSectionStore } from '@/stores/sectionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

export type SettlementColorMode = 'original' | 'dz' | 'magnitude'
/** 入口能力：Java 版本是否登记了沉陷场。 */
export type SettlementCapability = 'unknown' | 'loading' | 'ready' | 'missing' | 'error'
/** GPU 浮点纹理能力；不足时禁用入口并说明原因。 */
export type SettlementGpuState = 'unknown' | 'supported' | 'unsupported'

export interface SettlementBindIssue {
    label: string
    detail: string
}

export interface SettlementProfileLine {
    a: { x: number; y: number }
    b: { x: number; y: number }
}

export interface SettlementGpuStats {
    meshes: number
    texels: number
    bytes: number
    patchedPrograms: number
}

interface ProfileCacheEntry {
    key: string
    fieldKey: string
    lineKey: string
    layer: string
    stage: number
    line: SettlementProfileLine
    profile: SettlementProfile
    at: number
}

interface ProfileFlight {
    key: string
    kind: 'current' | 'prefetch'
    controller: AbortController
    promise: Promise<SettlementProfile | null>
}

const PROFILE_SAMPLES = 201
const PROFILE_CACHE_LIMIT = 96

function cloneLine(line: SettlementProfileLine): SettlementProfileLine {
    return { a: { x: line.a.x, y: line.a.y }, b: { x: line.b.x, y: line.b.y } }
}

function lineKeyOf(line: SettlementProfileLine) {
    return `${line.a.x},${line.a.y},${line.b.x},${line.b.y}`
}

function lineValid(line: SettlementProfileLine | null) {
    if (!line) return false
    const length = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y)
    return Number.isFinite(length) && length > 1e-6
}

/**
 * 沉陷对比会话状态（P4 + P6e）。
 *
 * 数据来源只有 Java `/settlement-fields`：store 负责“能力状态 + 参数 + 剖面请求/缓存”，
 * `SceneCanvas` 负责把 manifest + float32 字节交给 `SettlementFieldManager` 上 GPU。
 *
 * P6e 剖面缓存规则：
 * - GET `V/settlement-fields/{id}/profile` 参数 ax/ay/bx/by、stage 索引、layer、samples=201；
 * - 缓存键 = 场哈希（dataSha256/字段 id）+ 线端点全精度 + 层 + 期；
 * - 开启后按有效 A/B（无编辑即当前 B—B′）自动取样：当前期优先，空闲时预取其余三期；
 * - 拖动勘探线过程中不逐帧发请求，停稳后按新线取当前期；不每步扫掠再打四期请求；
 * - 倍率/颜色/基线对比只改 GPU 显示，不触发 profile 请求、不改缓存曲线。
 */
export const useSettlementStore = defineStore('settlement', () => {
    const sectionStore = useSectionStore()
    const workspaceStore = useWorkspaceStore()

    /** 勘探线任务激活时由 SectionProfileChart 的叠加细条按当前选层驱动取样（仅当前期、不预取） */
    function settlementPanelContext() {
        return workspaceStore.activeDock !== 'section'
    }

    const capability = ref<SettlementCapability>('unknown')
    const capabilityError = ref<string | null>(null)
    const fields = ref<SettlementFieldSummary[]>([])
    const activeFieldId = ref<string | null>(null)
    /** 当前解析到的项目/版本；切上下文时整体失效。 */
    const context = shallowRef<SettlementFieldContext | null>(null)

    const enabled = ref(false)
    /** P5-3b：阶段动画播放状态（仅在 enabled 且已加载阶段时有效）。 */
    const playing = ref(false)
    const fieldLoading = ref(false)
    const fieldLoaded = ref(false)
    const loadError = ref<string | null>(null)

    const fieldName = ref('')
    const dataKind = ref('simulated')
    const declaration = ref('模拟数据 · 非实测')
    const unit = ref('m')
    const maxSubsidenceM = ref(0)
    const stages = ref<SettlementStageInfo[]>([])
    const stageIndex = ref(0)
    const layerCode = ref('L01')
    /** P6e：场 manifest 登记的图层编码（用于判定“该层可采样”） */
    const availableLayers = ref<string[]>([])
    const dataSha256 = ref('')

    /** 沉陷夸大（纯显示端）；|dz| 色带与读数始终是真实米。 */
    const exaggeration = ref(8)
    const colorMode = ref<SettlementColorMode>('dz')
    /** 基线对比：位移与着色同时关闭，几何回到未变形画面。 */
    const baselineCompare = ref(false)

    const boundLayers = ref(0)
    const boundVertices = ref(0)
    const bindIssues = ref<SettlementBindIssue[]>([])
    const gpuStats = ref<SettlementGpuStats | null>(null)
    const appliedMaxDz = ref(0)

    const gpuState = ref<SettlementGpuState>('unknown')
    const gpuReason = ref('')

    // ==================== P6e 曲线缓存与共享游标 ====================

    const profile = ref<SettlementProfile | null>(null)
    const profileLoading = ref(false)
    const profileError = ref<string | null>(null)
    /** 当前显示的曲线属于哪条线/层/期（界面标注与“本期采样中”判定） */
    const profileKey = ref('')
    const profileLineKey = ref('')
    const profileMatchKey = ref('')
    /** 沿线共享里程 s（沉陷曲线 ↔ 三维悬停共用；与勘探线工具游标独立） */
    const hoverS = ref<number | null>(null)
    const hoverOrigin = ref('')
    /** 当前已知有效线（默认取 sectionStore.line = B—B′，编辑后跟随） */
    const lastLine = shallowRef<SettlementProfileLine | null>(null)

    const cache = new Map<string, ProfileCacheEntry>()
    const flights = new Map<string, ProfileFlight>()
    let currentFlightKey = ''
    let currentController: AbortController | null = null
    let prefetchGeneration = 0
    let prefetchContextKey = ''
    let prefetchTimer: ReturnType<typeof setTimeout> | null = null
    let prefetchRunning: Promise<void> | null = null
    let syncTimer: ReturnType<typeof setTimeout> | null = null
    let lineTimer: ReturnType<typeof setTimeout> | null = null

    const profileCacheInfo = reactive({
        entries: 0,
        hits: 0,
        misses: 0,
        totalRequests: 0,
        currentRequests: 0,
        prefetchRequests: 0,
        aborted: 0,
        inFlight: 0,
        prefetchCompleted: 0,
        prefetchGeneration: 0,
        lastKey: '',
        lastLineKey: '',
        lastLayer: '',
        lastStage: -1,
        lastError: '',
        keys: [] as string[],
    })
    const prefetchState = reactive({
        scheduled: false,
        running: false,
        completed: 0,
        generation: 0,
        stages: [] as number[],
        lastCompletedStage: -1,
    })

    const activeField = computed(() => fields.value.find(field => field.id === activeFieldId.value) ?? null)
    const activeStage = computed<SettlementStageInfo | null>(() => stages.value[stageIndex.value] ?? null)
    const stageMaxSubsidenceM = computed(() => activeStage.value?.maxSubsidenceM ?? maxSubsidenceM.value)
    const stageLabel = computed(() => activeStage.value?.label ?? '')
    const stageOptions = computed(() => stages.value.map(stage => ({
        value: stage.index,
        label: stage.label || `${stage.months} 个月`,
    })))
    const canEnable = computed(() => capability.value === 'ready' && gpuState.value !== 'unsupported')
    const isSimulated = computed(() => dataKind.value === 'simulated')
    const capabilityLabel = computed(() => {
        switch (capability.value) {
            case 'loading': return '正在读取沉陷场清单…'
            case 'ready': return `已登记 ${fields.value.length} 份模拟沉陷场`
            case 'missing': return '当前版本未登记沉陷场'
            case 'error': return '沉陷场读取失败'
            default: return '沉陷场能力未检测'
        }
    })
    const boundVersionLabel = computed(() => {
        const versionId = context.value?.versionId
        return versionId ? `版本 ${versionId}` : '版本未解析'
    })

    function fieldHashKey() {
        return `${context.value?.versionId ?? ''}:${activeFieldId.value ?? ''}:${dataSha256.value || activeFieldId.value || ''}`
    }

    function makeProfileKey(line: SettlementProfileLine, layer: string, stage: number) {
        return `${fieldHashKey()}|${lineKeyOf(line)}|${layer}|${stage}`
    }

    function refreshCacheInfo() {
        profileCacheInfo.entries = cache.size
        profileCacheInfo.inFlight = flights.size
        profileCacheInfo.prefetchGeneration = prefetchGeneration
        profileCacheInfo.keys = [...cache.keys()]
        profileCacheInfo.lastLineKey = lastLine.value ? lineKeyOf(lastLine.value) : ''
        profileCacheInfo.lastLayer = layerCode.value
        profileCacheInfo.lastStage = stageIndex.value
    }

    function cacheEntryPut(key: string, entry: ProfileCacheEntry) {
        if (cache.has(key)) cache.delete(key)
        cache.set(key, entry)
        while (cache.size > PROFILE_CACHE_LIMIT) {
            const oldest = cache.keys().next().value as string | undefined
            if (oldest === undefined) break
            cache.delete(oldest)
        }
        refreshCacheInfo()
    }

    /** 精确匹配缓存（按场哈希、线、层、期） */
    function cachedProfile(line: SettlementProfileLine, layer: string, stage: number): SettlementProfile | null {
        if (!lineValid(line)) return null
        const key = makeProfileKey(line, layer, stage)
        const entry = cache.get(key)
        return entry ? entry.profile : null
    }

    /**
     * 最近匹配缓存：同一场哈希 + 层 + 期，取线中点最近的一条（拖动中先展示旧线或“待采样”）。
     * 返回 null 表示无可用缓存。
     */
    function nearestCachedProfile(line: SettlementProfileLine | null, layer?: string, stage?: number) {
        const targetLayer = layer ?? layerCode.value
        const targetStage = stage ?? stageIndex.value
        const fieldKey = fieldHashKey()
        let best: ProfileCacheEntry | null = null
        let bestDist = Infinity
        if (line && lineValid(line)) {
            const exact = cache.get(makeProfileKey(line, targetLayer, targetStage))
            if (exact) return { profile: exact.profile, exact: true, entry: exact }
        }
        const mx = line ? (line.a.x + line.b.x) / 2 : 0
        const my = line ? (line.a.y + line.b.y) / 2 : 0
        for (const entry of cache.values()) {
            if (entry.fieldKey !== fieldKey || entry.layer !== targetLayer || entry.stage !== targetStage) continue
            const emx = (entry.line.a.x + entry.line.b.x) / 2
            const emy = (entry.line.a.y + entry.line.b.y) / 2
            const dist = Math.hypot(emx - mx, emy - my)
            if (dist < bestDist) {
                bestDist = dist
                best = entry
            }
        }
        return best ? { profile: best.profile, exact: false, entry: best } : null
    }

    function findCached(line: SettlementProfileLine, layer: string, stage: number, fieldKey = fieldHashKey()) {
        const key = `${fieldKey}|${lineKeyOf(line)}|${layer}|${stage}`
        return cache.get(key) ?? null
    }

    // ==================== 能力与场元信息 ====================

    /** 读取当前项目/版本的沉陷场清单；非 Java 上下文标记为 missing 而不是报错。 */
    async function refreshCapability(signal?: AbortSignal) {
        if (getWorkContext().source !== 'java') {
            capability.value = 'missing'
            capabilityError.value = '当前数据源不是 Java 项目，沉陷场只从 Java 版本读取。'
            fields.value = []
            activeFieldId.value = null
            context.value = null
            return
        }
        capability.value = 'loading'
        capabilityError.value = null
        try {
            const resolved = await resolveSettlementContext(signal)
            if (signal?.aborted) return
            const rows = await listSettlementFields(resolved, signal)
            if (signal?.aborted) return
            context.value = resolved
            fields.value = rows
            if (!rows.length) {
                capability.value = 'missing'
                activeFieldId.value = null
                applyFieldSummary(null)
                return
            }
            capability.value = 'ready'
            const keep = rows.find(field => field.id === activeFieldId.value)
            applyFieldSummary(keep ?? rows[0])
        } catch (error) {
            if (isAbortError(error)) return
            capability.value = 'error'
            capabilityError.value = error instanceof Error ? error.message : String(error)
            fields.value = []
            activeFieldId.value = null
            context.value = null
        }
    }

    function selectField(fieldId: string) {
        const field = fields.value.find(item => item.id === fieldId)
        if (!field) return
        applyFieldSummary(field)
        disable()
        clearProfile()
        clearCache()
    }

    function applyFieldSummary(field: SettlementFieldSummary | null) {
        activeFieldId.value = field?.id ?? null
        if (!field) {
            fieldName.value = ''
            stages.value = []
            stageIndex.value = 0
            maxSubsidenceM.value = 0
            return
        }
        fieldName.value = field.fieldName
        dataKind.value = field.dataKind
        declaration.value = field.declaration || '模拟数据 · 非实测'
        maxSubsidenceM.value = field.maxSubsidenceM
        stages.value = [...(field.stages ?? [])].sort((a, b) => a.index - b.index)
        stageIndex.value = Math.max(0, stages.value.length - 1)
        dataSha256.value = field.dataSha256
        layerCode.value = 'L01'
        clearCache()
    }

    /** SceneCanvas 成功读取 manifest 后回填完整元信息（阶段、对象、单位、可采样层）。 */
    function applyManifest(manifest: SettlementManifest) {
        fieldName.value = String(manifest.fieldName || fieldName.value)
        dataKind.value = String(manifest.dataKind || 'simulated')
        declaration.value = String(manifest.declaration || '模拟数据 · 非实测')
        unit.value = String(manifest.unit || 'm')
        maxSubsidenceM.value = Number(manifest.maxSubsidenceM || maxSubsidenceM.value)
        dataSha256.value = String(manifest.data?.sha256 || dataSha256.value)
        if (Array.isArray(manifest.stages) && manifest.stages.length) {
            stages.value = [...manifest.stages].sort((a, b) => a.index - b.index)
            stageIndex.value = Math.min(stageIndex.value, stages.value.length - 1)
            if (stageIndex.value < 0) stageIndex.value = stages.value.length - 1
        }
        const layers = (manifest.layers || [])
            .map(layer => String(layer.code || '').trim().toUpperCase())
            .filter(Boolean)
        availableLayers.value = layers
        if (layers.length && !layers.includes(layerCode.value)) {
            layerCode.value = layers[0]
        }
        refreshCacheInfo()
    }

    function setLayer(code: string) {
        const next = String(code || '').trim().toUpperCase()
        if (!next) return false
        if (next === layerCode.value) return false
        layerCode.value = next
        return true
    }

    function enable() {
        if (!canEnable.value) return
        enabled.value = true
        // 开启后按有效 A/B（无编辑即 B—B′）自动取样
        ensureLastLine()
        scheduleSync(0)
    }

    function disable() {
        playing.value = false
        enabled.value = false
        abortAllFlights()
        clearSyncTimers()
        clearBind()
    }

    /** P5-3b：开始/暂停 0/3/6/12 月阶段播放；只在沉陷对比开启时允许。 */
    function setPlaying(value: boolean) {
        playing.value = Boolean(value) && enabled.value && stages.value.length > 1
    }

    function togglePlayback() {
        setPlaying(!playing.value)
    }

    function setStage(index: number) {
        if (!stages.value.length) return
        const next = Math.min(stages.value.length - 1, Math.max(0, Math.round(index)))
        if (next === stageIndex.value) return
        stageIndex.value = next
        if (enabled.value) scheduleSync(0)
    }

    function setExaggeration(value: number) {
        exaggeration.value = Math.min(50, Math.max(1, Math.round(value)))
    }

    function setColorMode(mode: SettlementColorMode) {
        colorMode.value = mode
    }

    function setBaselineCompare(value: boolean) {
        baselineCompare.value = Boolean(value)
    }

    function setBindStats(bound: number, vertices: number, issues: SettlementBindIssue[]) {
        boundLayers.value = bound
        boundVertices.value = vertices
        bindIssues.value = issues
        if (!bound) appliedMaxDz.value = 0
    }

    function setGpuInfo(stats: SettlementGpuStats | null, applied: number) {
        gpuStats.value = stats
        appliedMaxDz.value = applied
    }

    function setGpuSupport(supported: boolean, reason = '') {
        gpuState.value = supported ? 'supported' : 'unsupported'
        gpuReason.value = reason
    }

    function clearBind() {
        boundLayers.value = 0
        boundVertices.value = 0
        bindIssues.value = []
        gpuStats.value = null
        appliedMaxDz.value = 0
    }

    // ==================== P6e 曲线请求/缓存/预取 ====================

    function ensureLastLine(): SettlementProfileLine {
        const fromSection = {
            a: { x: sectionStore.line.a.x, y: sectionStore.line.a.y },
            b: { x: sectionStore.line.b.x, y: sectionStore.line.b.y },
        }
        if (!lastLine.value || lineValid(fromSection)) {
            lastLine.value = cloneLine(fromSection)
        }
        return cloneLine(lastLine.value ?? fromSection)
    }

    function setLastLine(line: SettlementProfileLine) {
        if (!lineValid(line)) return
        lastLine.value = cloneLine(line)
    }

    function clearSyncTimers() {
        if (syncTimer !== null) { clearTimeout(syncTimer); syncTimer = null }
        if (prefetchTimer !== null) { clearTimeout(prefetchTimer); prefetchTimer = null }
        if (lineTimer !== null) { clearTimeout(lineTimer); lineTimer = null }
    }

    function abortAllFlights() {
        for (const flight of flights.values()) {
            try { flight.controller.abort() } catch { /* ignore */ }
            if (flight.kind === 'current') profileCacheInfo.aborted += 1
        }
        flights.clear()
        currentController = null
        currentFlightKey = ''
        profileCacheInfo.inFlight = 0
        prefetchGeneration += 1
        prefetchState.running = false
        prefetchState.scheduled = false
        profileLoading.value = false
    }

    function clearCache() {
        abortAllFlights()
        cache.clear()
        prefetchContextKey = ''
        prefetchState.scheduled = false
        prefetchState.running = false
        prefetchState.stages = []
        refreshCacheInfo()
    }

    function cleanupFlight(key: string, flight: ProfileFlight) {
        const existing = flights.get(key)
        if (existing === flight) flights.delete(key)
        profileCacheInfo.inFlight = flights.size
    }

    function startProfileFlight(
        line: SettlementProfileLine,
        layer: string,
        stage: number,
        kind: 'current' | 'prefetch',
    ): ProfileFlight | null {
        const ctx = context.value
        const fieldId = activeFieldId.value
        if (!ctx || !fieldId) return null
        const fieldKey = fieldHashKey()
        const key = `${fieldKey}|${lineKeyOf(line)}|${layer}|${stage}`
        const cached = cache.get(key)
        if (cached) {
            return { key, kind, controller: new AbortController(), promise: Promise.resolve(cached.profile) }
        }
        const existing = flights.get(key)
        if (existing) return existing
        const controller = new AbortController()
        const flightRef: { current: ProfileFlight | null } = { current: null }
        profileCacheInfo.totalRequests += 1
        if (kind === 'prefetch') profileCacheInfo.prefetchRequests += 1
        else profileCacheInfo.currentRequests += 1
        const entry: ProfileCacheEntry = {
            key, fieldKey, lineKey: lineKeyOf(line), layer, stage,
            line: cloneLine(line), profile: null as unknown as SettlementProfile, at: 0,
        }
        const flight: ProfileFlight = {
            key, kind, controller,
            promise: (async () => {
                try {
                    const result = await fetchSettlementProfile(ctx, fieldId, {
                        ax: line.a.x, ay: line.a.y, bx: line.b.x, by: line.b.y,
                        stage, layer, samples: PROFILE_SAMPLES,
                    }, controller.signal)
                    if (controller.signal.aborted) return null
                    entry.profile = result
                    entry.at = Date.now()
                    cacheEntryPut(key, entry)
                    profileCacheInfo.lastKey = key
                    profileCacheInfo.lastError = ''
                    profileCacheInfo.lastLayer = layer
                    profileCacheInfo.lastStage = stage
                    return result
                } catch (error) {
                    if (isAbortError(error)) {
                        profileCacheInfo.aborted += 1
                        return null
                    }
                    const message = error instanceof Error ? error.message : String(error)
                    profileCacheInfo.lastError = message
                    if (kind === 'current') profileError.value = message
                    return null
                } finally {
                    if (flightRef.current) cleanupFlight(key, flightRef.current)
                    if (currentFlightKey === key) {
                        currentFlightKey = ''
                        if (currentController === controller) currentController = null
                    }
                }
            })(),
        }
        flightRef.current = flight
        flights.set(key, flight)
        profileCacheInfo.inFlight = flights.size
        return flight
    }

    /**
     * 同步当前线的当前期曲线到 `profile`（供底栏/右栏消费）。
     * 当前期命中缓存立即显示；未命中显示「本期采样中」并只取当前期；
     * 当前期完成后按 generation 空闲预取其余期（拖动中调用 prefetch=false 时不预取）。
     */
    async function syncProfileFor(
        line: SettlementProfileLine,
        options: { stage?: number; layer?: string; prefetch?: boolean; wait?: boolean } = {},
    ): Promise<SettlementProfile | null> {
        if (!lineValid(line)) return null
        const layer = (options.layer ?? layerCode.value).toUpperCase()
        const stage = options.stage ?? stageIndex.value
        const prefetchOthers = options.prefetch !== false
        setLastLine(line)
        const fieldKey = fieldHashKey()
        const key = `${fieldKey}|${lineKeyOf(line)}|${layer}|${stage}`
        const targetEntry = cache.get(key)
        profileKey.value = key
        profileLineKey.value = lineKeyOf(line)
        profileMatchKey.value = key
        profileError.value = null
        if (targetEntry) {
            profileCacheInfo.hits += 1
            profile.value = targetEntry.profile
            profileLoading.value = false
            refreshCacheInfo()
            if (prefetchOthers) schedulePrefetch(line, layer, stage)
            return targetEntry.profile
        }
        profileCacheInfo.misses += 1
        // 无匹配曲线：清空当前显示，界面显示「本期采样中」
        profile.value = null
        if (currentController && currentFlightKey && currentFlightKey !== key) {
            currentController.abort()
        }
        const flight = startProfileFlight(line, layer, stage, 'current')
        if (!flight) {
            profileLoading.value = false
            return null
        }
        profileLoading.value = true
        currentFlightKey = flight.key
        currentController = flight.controller
        refreshCacheInfo()
        const result = await flight.promise
        if (profileMatchKey.value === key) {
            profileLoading.value = false
            if (result) {
                profile.value = result
            } else if (!profileError.value) {
                profile.value = null
            }
        }
        if (result && prefetchOthers) schedulePrefetch(line, layer, stage)
        return result
    }

    /** 空闲预取其余三期（同场哈希/线/层），单路串行、并发 ≤2（当前优先） */
    function schedulePrefetch(line: SettlementProfileLine, layer: string, stage: number) {
        if (!enabled.value) return
        const ctxKey = `${fieldHashKey()}|${lineKeyOf(line)}|${layer}`
        const allStages = stages.value.map(item => item.index)
        const targets = allStages.filter(index => index !== stage && !cache.has(makeProfileKey(line, layer, index)))
        // 同一场/线/层的预取已在排队或进行中：不重置代次（避免把进行中的四期预取打断）
        if (prefetchContextKey === ctxKey && (prefetchState.running || prefetchTimer !== null)) return
        if (prefetchContextKey === ctxKey && targets.length === 0) {
            prefetchState.scheduled = false
            prefetchState.stages = []
            return
        }
        if (prefetchTimer !== null) { clearTimeout(prefetchTimer); prefetchTimer = null }
        prefetchGeneration += 1
        prefetchContextKey = ctxKey
        const generation = prefetchGeneration
        const pending = allStages.filter(index => !cache.has(makeProfileKey(line, layer, index)))
        prefetchState.generation = generation
        prefetchState.stages = pending
        prefetchState.scheduled = pending.length > 0
        if (!pending.length) {
            prefetchState.running = false
            return
        }
        refreshCacheInfo()
        const run = () => {
            prefetchTimer = null
            if (generation !== prefetchGeneration || !enabled.value) return
            prefetchState.running = true
            prefetchState.scheduled = true
            prefetchRunning = (async () => {
                for (const targetStage of pending) {
                    if (generation !== prefetchGeneration || !enabled.value) break
                    if (cache.has(makeProfileKey(line, layer, targetStage))) continue
                    const flight = startProfileFlight(line, layer, targetStage, 'prefetch')
                    if (!flight) continue
                    await flight.promise
                    if (generation === prefetchGeneration) {
                        prefetchState.completed += 1
                        prefetchState.lastCompletedStage = targetStage
                        profileCacheInfo.prefetchCompleted += 1
                        // 预取期间若用户切到该期且当前 profile 仍为空，则顺带补齐显示
                        if (enabled.value && profileMatchKey.value === flight.key && !profile.value) {
                            const cached = cache.get(flight.key)
                            if (cached) profile.value = cached.profile
                        }
                    }
                    await new Promise(resolve => setTimeout(resolve, 25))
                }
                if (generation === prefetchGeneration) {
                    prefetchState.running = false
                    prefetchState.scheduled = false
                }
            })().finally(() => { prefetchRunning = null })
        }
        // 真正空闲时执行；不支持 requestIdleCallback 的环境退回短延时
        const idle = typeof window !== 'undefined' ? (window as any).requestIdleCallback : undefined
        if (typeof idle === 'function') {
            prefetchTimer = setTimeout(() => {
                if (generation !== prefetchGeneration) return
                if (typeof window !== 'undefined') (window as any).requestIdleCallback(() => run(), { timeout: 500 })
            }, 20)
        } else {
            prefetchTimer = setTimeout(run, 30)
        }
    }

    function ensureLastLineFromSection() {
        const line = {
            a: { x: sectionStore.line.a.x, y: sectionStore.line.a.y },
            b: { x: sectionStore.line.b.x, y: sectionStore.line.b.y },
        }
        if (lineValid(line)) lastLine.value = cloneLine(line)
    }

    function scheduleSync(delay = 40) {
        if (!enabled.value || !settlementPanelContext()) return
        if (syncTimer !== null) clearTimeout(syncTimer)
        syncTimer = setTimeout(() => {
            syncTimer = null
            if (!enabled.value) return
            const line = ensureLastLine()
            void syncProfileFor(line, { prefetch: true })
        }, delay)
    }

    /** 等待线停稳后同步（拖动/扫掠中合并；停稳 350ms 后只取当前期再空闲预取） */
    function scheduleLineSync(delay = 350) {
        if (lineTimer !== null) clearTimeout(lineTimer)
        if (!settlementPanelContext()) { lineTimer = null; return }
        lineTimer = setTimeout(() => {
            lineTimer = null
            if (!enabled.value || !settlementPanelContext()) return
            ensureLastLineFromSection()
            const line = ensureLastLine()
            void syncProfileFor(line, { prefetch: true })
        }, delay)
    }

    /**
     * 沿线请求下沉曲线（兼容既有调用/按钮）：
     * 走缓存与当前优先调度；`signal` 仅用于外部提前取消等待。
     */
    async function requestProfile(line: SettlementProfileLine, signal?: AbortSignal) {
        if (!context.value || !activeFieldId.value) {
            profileError.value = '尚未解析到沉陷场资产'
            return
        }
        if (!lineValid(line)) {
            profileError.value = '勘探线端点无效'
            return
        }
        ensureLastLineFromSection()
        const target = cloneLine(line)
        const running = syncProfileFor(target, { prefetch: enabled.value })
        if (!signal) {
            await running
            return
        }
        await new Promise<void>((resolve) => {
            let settled = false
            const done = () => { if (!settled) { settled = true; resolve() } }
            signal.addEventListener('abort', done, { once: true })
            void running.finally(done)
        })
    }

    function clearProfile() {
        if (currentController) {
            try { currentController.abort() } catch { /* ignore */ }
        }
        currentFlightKey = ''
        currentController = null
        profile.value = null
        profileError.value = null
        profileLoading.value = false
        profileKey.value = ''
        profileMatchKey.value = ''
    }

    /** 清除全部曲线缓存（切版本/切场时） */
    function clearProfileCache() {
        clearCache()
        clearProfile()
        profileLineKey.value = ''
        hoverS.value = null
        hoverOrigin.value = ''
        prefetchState.completed = 0
        prefetchState.lastCompletedStage = -1
        prefetchState.stages = []
        profileCacheInfo.hits = 0
        profileCacheInfo.misses = 0
        profileCacheInfo.totalRequests = 0
        profileCacheInfo.currentRequests = 0
        profileCacheInfo.prefetchRequests = 0
        profileCacheInfo.aborted = 0
        profileCacheInfo.prefetchCompleted = 0
        profileCacheInfo.lastKey = ''
        profileCacheInfo.lastError = ''
    }

    /** 等待空闲预取队列结束（自动化脚本核对四期缓存用） */
    async function waitForPrefetchIdle(timeoutMs = 8000): Promise<boolean> {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
            if (!prefetchState.scheduled && !prefetchState.running && flights.size === 0) return true
            await new Promise(resolve => setTimeout(resolve, 40))
        }
        return false
    }

    /** 沉陷曲线沿线共享里程 s（hover 由图表/三维写入，离开恢复 null） */
    function setHoverS(s: number | null, origin = 'ui') {
        if (s === null || !Number.isFinite(s)) {
            if (hoverS.value === null) return false
            hoverS.value = null
            hoverOrigin.value = ''
            return true
        }
        const clamped = Math.max(0, s)
        if (hoverS.value === clamped && hoverOrigin.value === origin) return false
        hoverS.value = clamped
        hoverOrigin.value = origin
        return true
    }

    function setCurrentLine(line: SettlementProfileLine) {
        if (lineValid(line)) lastLine.value = cloneLine(line)
    }

    /** 当前层是否可采样（在场 manifest 登记的层内；manifest 未到时按层编码放行） */
    function isLayerSampleable(code: string | null | undefined) {
        if (!code) return false
        const upper = String(code).trim().toUpperCase()
        if (availableLayers.value.length) return availableLayers.value.includes(upper)
        return Boolean(activeFieldId.value)
    }

    // ==================== 监听：开启/阶段/层/线停稳后自动同步 ====================

    watch([enabled, capability, activeFieldId, dataSha256, layerCode], () => {
        if (!enabled.value || capability.value !== 'ready' || !activeFieldId.value) return
        ensureLastLine()
        scheduleSync(40)
    })

    // 场 manifest 提供 dataSha256 / 可采样层后再同步一次（缓存键含场哈希）
    watch([dataSha256, availableLayers], () => {
        if (!enabled.value || capability.value !== 'ready') return
        scheduleSync(60)
    })

    // 当前线变化：拖动中合并，停稳 350ms 后才取新线（不逐帧、不每步扫掠打四期）
    watch(
        () => [sectionStore.line.a.x, sectionStore.line.a.y, sectionStore.line.b.x, sectionStore.line.b.y] as const,
        () => {
            if (!enabled.value) return
            scheduleLineSync(350)
        },
    )

    function resetSession() {
        capability.value = 'unknown'
        capabilityError.value = null
        fields.value = []
        activeFieldId.value = null
        context.value = null
        enabled.value = false
        playing.value = false
        fieldLoading.value = false
        fieldLoaded.value = false
        loadError.value = null
        fieldName.value = ''
        dataKind.value = 'simulated'
        declaration.value = '模拟数据 · 非实测'
        unit.value = 'm'
        maxSubsidenceM.value = 0
        stages.value = []
        stageIndex.value = 0
        layerCode.value = 'L01'
        availableLayers.value = []
        dataSha256.value = ''
        exaggeration.value = 8
        colorMode.value = 'dz'
        baselineCompare.value = false
        gpuState.value = 'unknown'
        gpuReason.value = ''
        lastLine.value = null
        clearSyncTimers()
        clearBind()
        clearProfileCache()
    }

    return {
        capability,
        capabilityError,
        fields,
        activeFieldId,
        activeField,
        context,
        boundVersionLabel,
        capabilityLabel,
        enabled,
        playing,
        fieldLoading,
        fieldLoaded,
        loadError,
        fieldName,
        dataKind,
        declaration,
        unit,
        maxSubsidenceM,
        stages,
        stageIndex,
        activeStage,
        stageLabel,
        stageOptions,
        stageMaxSubsidenceM,
        layerCode,
        availableLayers,
        dataSha256,
        exaggeration,
        colorMode,
        baselineCompare,
        boundLayers,
        boundVertices,
        bindIssues,
        gpuStats,
        appliedMaxDz,
        gpuState,
        gpuReason,
        canEnable,
        isSimulated,
        profile,
        profileLoading,
        profileError,
        profileKey,
        profileLineKey,
        profileMatchKey,
        hoverS,
        hoverOrigin,
        lastLine,
        profileCacheInfo,
        prefetchState,
        refreshCapability,
        selectField,
        applyFieldSummary,
        applyManifest,
        setLayer,
        enable,
        disable,
        setPlaying,
        togglePlayback,
        setStage,
        setExaggeration,
        setColorMode,
        setBaselineCompare,
        setBindStats,
        setGpuInfo,
        setGpuSupport,
        clearBind,
        requestProfile,
        syncProfileFor,
        cachedProfile,
        nearestCachedProfile,
        isLayerSampleable,
        waitForPrefetchIdle,
        setHoverS,
        setCurrentLine,
        clearProfile,
        clearProfileCache,
        resetSession,
    }
})
