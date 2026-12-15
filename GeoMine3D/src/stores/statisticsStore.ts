/**
 * 工作台统计会话状态（P6a，方案 §2 / §5）。
 *
 * 数据全部来自当前版本 Java `/api/v1` 元数据：
 * - GET /projects/{p}、GET /projects/{p}/versions/{v}（明确 READY 版本）
 * - GET /projects/{p}/versions/{v}/assets
 * - GET /projects/{p}/versions/{v}/boreholes[?scope=RESOURCE]（默认全量实测 RESOURCE，可切冻结 SNAPSHOT）
 * - GET /projects/{p}/versions/{v}/auxiliary-models
 * - GET /projects/{p}/versions/{v}/settlement-fields
 *
 * 约束：
 * - 不下载 GLB、不读取位移二进制、不触发任何分析请求；
 * - 四个挂接资源端点独立请求/缓存/重试/错误，5xx 只影响对应卡片；
 * - 切上下文/来源用 AbortController + 序号丢弃迟到响应；来源切换立即清空旧孔图/选孔/选箱；
 * - 切项目/版本清缓存；刷新强制重取挂接资源；全量失败不退冻结；
 * - 空数组计 0；加载中显示占位；失败显示缺失/重试；缺字段逐项缺失。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Auxiliary, JavaAssetView } from '@/api/javaAssets'
import type { JavaProjectInfo, JavaVersionInfo } from '@/api/javaClient'
import {
    fetchStatisticsAssets,
    fetchStatisticsAuxiliary,
    fetchStatisticsBoreholes,
    fetchStatisticsProject,
    fetchStatisticsSettlementFields,
    fetchStatisticsVersion,
    type JavaBorehole,
} from '@/api/overview'
import type { SettlementFieldSummary } from '@/api/settlement'
import { getWorkContext } from '@/api/workContext'
import {
    computeStatisticsBundle,
    filterHoleRows,
    type HoleBinFilter,
    type StatisticsSource,
    type StatisticsUnit,
    type StatisticsViewId,
} from '@/analysis/statistics'

export type { StatisticsSource, StatisticsUnit, StatisticsViewId, HoleBinFilter } from '@/analysis/statistics'
export type StatisticsStrataFilter = 'all' | 'explicit' | 'implicit' | 'other'
export type StatisticsEndpoint = 'meta' | 'assets' | 'boreholes' | 'auxiliary' | 'settlement' | 'all'

interface CacheEntry<T> {
    data: T
    loadedAt: number
}

export const useStatisticsStore = defineStore('statistics', () => {
    const source = ref<StatisticsSource>('RESOURCE')
    const unit = ref<StatisticsUnit>('m')
    const binCount = ref(8)
    const activeView = ref<StatisticsViewId>('mine')

    const contextKey = ref('')
    const project = ref<JavaProjectInfo | null>(null)
    const version = ref<JavaVersionInfo | null>(null)
    const assets = ref<JavaAssetView[] | null>(null)
    const boreholes = ref<JavaBorehole[] | null>(null)
    const auxiliary = ref<Auxiliary[] | null>(null)
    const settlementFields = ref<SettlementFieldSummary[] | null>(null)
    const boreholesScope = ref<StatisticsSource | null>(null)

    const metaLoading = ref(false)
    const assetsLoading = ref(false)
    const boreholesLoading = ref(false)
    const auxiliaryLoading = ref(false)
    const settlementLoading = ref(false)
    const metaError = ref<string | null>(null)
    const assetsError = ref<string | null>(null)
    const boreholesError = ref<string | null>(null)
    const auxiliaryError = ref<string | null>(null)
    const settlementError = ref<string | null>(null)
    const loaded = ref(false)
    const lastLoadedAt = ref<number | null>(null)

    const selectedHoleCode = ref<string | null>(null)
    const selectedBin = ref<HoleBinFilter | null>(null)
    const strataKindFilter = ref<StatisticsStrataFilter>('all')
    const selectedStrataAssetId = ref<string | null>(null)
    const selectedSettlementFieldId = ref<string | null>(null)
    const selectedSettlementStageIndex = ref<number | null>(null)

    let requestSeq = 0
    let assetsSeq = 0
    let boreholeSeq = 0
    let auxiliarySeq = 0
    let settlementSeq = 0
    let metaAbort: AbortController | null = null
    let assetsAbort: AbortController | null = null
    let boreholesAbort: AbortController | null = null
    let auxiliaryAbort: AbortController | null = null
    let settlementAbort: AbortController | null = null
    const cache = new Map<string, CacheEntry<unknown>>()

    function contextKeyNow(): string {
        const context = getWorkContext()
        return `${context.source}|${context.projectId || '-'}|${context.versionId ?? '-'}|${context.routeProjectId || '-'}`
    }

    function abortError(err: unknown) {
        return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
    }

    function errorText(err: unknown) {
        if (err && typeof err === 'object') {
            const detail = (err as any).detail || (err as any).message
            if (typeof detail === 'string' && detail) return detail
        }
        return err instanceof Error ? err.message : String(err)
    }

    function cacheKey(endpoint: string, scope?: string) {
        return `${contextKey.value}|${endpoint}|${scope ?? ''}`
    }

    function readCache<T>(key: string): CacheEntry<T> | null {
        const hit = cache.get(key) as CacheEntry<T> | undefined
        return hit ? hit : null
    }

    function abortAll() {
        metaAbort?.abort()
        assetsAbort?.abort()
        boreholesAbort?.abort()
        auxiliaryAbort?.abort()
        settlementAbort?.abort()
        metaAbort = null
        assetsAbort = null
        boreholesAbort = null
        auxiliaryAbort = null
        settlementAbort = null
    }

    function clearEndpointData() {
        project.value = null
        version.value = null
        assets.value = null
        boreholes.value = null
        auxiliary.value = null
        settlementFields.value = null
        boreholesScope.value = null
        metaError.value = null
        assetsError.value = null
        boreholesError.value = null
        auxiliaryError.value = null
        settlementError.value = null
        metaLoading.value = false
        assetsLoading.value = false
        boreholesLoading.value = false
        auxiliaryLoading.value = false
        settlementLoading.value = false
        lastLoadedAt.value = null
    }

    function clearFilters() {
        selectedHoleCode.value = null
        selectedBin.value = null
        selectedStrataAssetId.value = null
        selectedSettlementFieldId.value = null
        selectedSettlementStageIndex.value = null
        strataKindFilter.value = 'all'
    }

    function prepareContext(key: string) {
        requestSeq += 1
        assetsSeq += 1
        boreholeSeq += 1
        auxiliarySeq += 1
        settlementSeq += 1
        abortAll()
        cache.clear()
        clearEndpointData()
        clearFilters()
        unit.value = 'm'
        binCount.value = 8
        loaded.value = false
        contextKey.value = key
    }

    function resetSession() {
        requestSeq += 1
        assetsSeq += 1
        boreholeSeq += 1
        auxiliarySeq += 1
        settlementSeq += 1
        abortAll()
        cache.clear()
        clearEndpointData()
        clearFilters()
        source.value = 'RESOURCE'
        unit.value = 'm'
        binCount.value = 8
        activeView.value = 'mine'
        contextKey.value = ''
        loaded.value = false
    }

    // ==================== 单端点请求（独立序号 / 取消 / 缓存 / 错误） ====================

    async function requestAssets(projectId: string, versionId: string, force: boolean, contextSeq: number) {
        const mySeq = ++assetsSeq
        assetsAbort?.abort()
        const controller = new AbortController()
        assetsAbort = controller
        const key = cacheKey('assets')
        if (!force) {
            const hit = readCache<JavaAssetView[]>(key)
            if (hit) {
                if (mySeq !== assetsSeq || contextSeq !== requestSeq) return
                assets.value = hit.data
                assetsError.value = null
                assetsLoading.value = false
                lastLoadedAt.value = hit.loadedAt
                return
            }
        }
        assetsLoading.value = true
        assetsError.value = null
        try {
            const rows = await fetchStatisticsAssets(projectId, versionId, controller.signal)
            if (mySeq !== assetsSeq || contextSeq !== requestSeq || controller.signal.aborted) return
            assets.value = rows
            assetsError.value = null
            const at = Date.now()
            cache.set(key, { data: rows, loadedAt: at })
            lastLoadedAt.value = at
        } catch (err) {
            if (mySeq !== assetsSeq || contextSeq !== requestSeq || controller.signal.aborted || abortError(err)) return
            assets.value = null
            assetsError.value = errorText(err)
        } finally {
            if (mySeq === assetsSeq && contextSeq === requestSeq) {
                assetsLoading.value = false
                if (assetsAbort === controller) assetsAbort = null
            }
        }
    }

    async function requestBoreholes(
        projectId: string,
        versionId: string,
        scope: StatisticsSource,
        force: boolean,
        contextSeq: number,
    ) {
        const mySeq = ++boreholeSeq
        boreholesAbort?.abort()
        const controller = new AbortController()
        boreholesAbort = controller
        const key = cacheKey('boreholes', scope)
        if (!force) {
            const hit = readCache<JavaBorehole[]>(key)
            if (hit && scope === source.value) {
                if (mySeq !== boreholeSeq || contextSeq !== requestSeq) return
                boreholes.value = hit.data
                boreholesScope.value = scope
                boreholesError.value = null
                boreholesLoading.value = false
                lastLoadedAt.value = hit.loadedAt
                return
            }
        }
        boreholesLoading.value = true
        boreholesError.value = null
        try {
            const rows = await fetchStatisticsBoreholes(projectId, versionId, scope, controller.signal)
            if (mySeq !== boreholeSeq || contextSeq !== requestSeq || controller.signal.aborted) return
            if (scope !== source.value) return
            boreholes.value = rows
            boreholesScope.value = scope
            boreholesError.value = null
            const at = Date.now()
            cache.set(key, { data: rows, loadedAt: at })
            lastLoadedAt.value = at
        } catch (err) {
            if (mySeq !== boreholeSeq || contextSeq !== requestSeq || controller.signal.aborted || abortError(err)) return
            if (scope !== source.value) return
            boreholes.value = null
            boreholesScope.value = scope
            boreholesError.value = errorText(err)
        } finally {
            if (mySeq === boreholeSeq && contextSeq === requestSeq) {
                boreholesLoading.value = false
                if (boreholesAbort === controller) boreholesAbort = null
            }
        }
    }

    async function requestAuxiliary(projectId: string, versionId: string, force: boolean, contextSeq: number) {
        const mySeq = ++auxiliarySeq
        auxiliaryAbort?.abort()
        const controller = new AbortController()
        auxiliaryAbort = controller
        const key = cacheKey('auxiliary')
        if (!force) {
            const hit = readCache<Auxiliary[]>(key)
            if (hit) {
                if (mySeq !== auxiliarySeq || contextSeq !== requestSeq) return
                auxiliary.value = hit.data
                auxiliaryError.value = null
                auxiliaryLoading.value = false
                lastLoadedAt.value = hit.loadedAt
                return
            }
        }
        auxiliaryLoading.value = true
        auxiliaryError.value = null
        try {
            const rows = await fetchStatisticsAuxiliary(projectId, versionId, controller.signal)
            if (mySeq !== auxiliarySeq || contextSeq !== requestSeq || controller.signal.aborted) return
            auxiliary.value = rows
            auxiliaryError.value = null
            const at = Date.now()
            cache.set(key, { data: rows, loadedAt: at })
            lastLoadedAt.value = at
        } catch (err) {
            if (mySeq !== auxiliarySeq || contextSeq !== requestSeq || controller.signal.aborted || abortError(err)) return
            auxiliary.value = null
            auxiliaryError.value = errorText(err)
        } finally {
            if (mySeq === auxiliarySeq && contextSeq === requestSeq) {
                auxiliaryLoading.value = false
                if (auxiliaryAbort === controller) auxiliaryAbort = null
            }
        }
    }

    async function requestSettlement(projectId: string, versionId: string, force: boolean, contextSeq: number) {
        const mySeq = ++settlementSeq
        settlementAbort?.abort()
        const controller = new AbortController()
        settlementAbort = controller
        const key = cacheKey('settlement')
        if (!force) {
            const hit = readCache<SettlementFieldSummary[]>(key)
            if (hit) {
                if (mySeq !== settlementSeq || contextSeq !== requestSeq) return
                settlementFields.value = hit.data
                settlementError.value = null
                settlementLoading.value = false
                lastLoadedAt.value = hit.loadedAt
                return
            }
        }
        settlementLoading.value = true
        settlementError.value = null
        try {
            const rows = await fetchStatisticsSettlementFields(projectId, versionId, controller.signal)
            if (mySeq !== settlementSeq || contextSeq !== requestSeq || controller.signal.aborted) return
            settlementFields.value = rows
            settlementError.value = null
            const at = Date.now()
            cache.set(key, { data: rows, loadedAt: at })
            lastLoadedAt.value = at
        } catch (err) {
            if (mySeq !== settlementSeq || contextSeq !== requestSeq || controller.signal.aborted || abortError(err)) return
            settlementFields.value = null
            settlementError.value = errorText(err)
        } finally {
            if (mySeq === settlementSeq && contextSeq === requestSeq) {
                settlementLoading.value = false
                if (settlementAbort === controller) settlementAbort = null
            }
        }
    }

    /** 完整加载：先解析项目 + 明确 READY 版本，再并行读取四个独立挂接端点。 */
    async function load(options: { force?: boolean } = {}) {
        const force = options.force !== false
        const context = getWorkContext()
        const key = contextKeyNow()
        if (!contextKey.value || contextKey.value !== key) {
            prepareContext(key)
        }
        const mySeq = ++requestSeq
        abortAll()
        if (force) cache.clear()
        metaError.value = null
        assetsError.value = null
        boreholesError.value = null
        auxiliaryError.value = null
        settlementError.value = null
        if (context.source !== 'java' || !context.projectId) {
            metaError.value = '统计需要 Java 项目与 READY 版本'
            metaLoading.value = false
            assetsLoading.value = false
            boreholesLoading.value = false
            auxiliaryLoading.value = false
            settlementLoading.value = false
            loaded.value = true
            return
        }
        const projectId = context.projectId
        metaLoading.value = true
        loaded.value = false
        const controller = new AbortController()
        metaAbort = controller
        try {
            const projectInfo = await fetchStatisticsProject(projectId, controller.signal)
            if (mySeq !== requestSeq || controller.signal.aborted) return
            const targetVersionId = context.versionId
                ? String(context.versionId)
                : (projectInfo.activeVersionId ? String(projectInfo.activeVersionId) : '')
            if (!targetVersionId) {
                throw new Error('该项目没有已发布（READY）版本，无法统计')
            }
            const versionInfo = await fetchStatisticsVersion(projectId, targetVersionId, controller.signal)
            if (mySeq !== requestSeq || controller.signal.aborted) return
            project.value = projectInfo
            version.value = versionInfo
            metaError.value = null
            metaLoading.value = false
            if (metaAbort === controller) metaAbort = null
            await Promise.allSettled([
                requestAssets(projectId, versionInfo.id, force, mySeq),
                requestBoreholes(projectId, versionInfo.id, source.value, force, mySeq),
                requestAuxiliary(projectId, versionInfo.id, force, mySeq),
                requestSettlement(projectId, versionInfo.id, force, mySeq),
            ])
            if (mySeq === requestSeq) {
                lastLoadedAt.value = lastLoadedAt.value ?? Date.now()
                loaded.value = true
            }
        } catch (err) {
            if (mySeq !== requestSeq || controller.signal.aborted || abortError(err)) return
            metaError.value = errorText(err)
            project.value = null
            version.value = null
            metaLoading.value = false
            assetsLoading.value = false
            boreholesLoading.value = false
            auxiliaryLoading.value = false
            settlementLoading.value = false
            loaded.value = true
            if (metaAbort === controller) metaAbort = null
        }
    }

    async function loadForContext() {
        const key = contextKeyNow()
        if (contextKey.value && contextKey.value !== key) prepareContext(key)
        if (loaded.value || loading.value) return
        await load({ force: false })
    }

    async function refresh() {
        await load({ force: true })
    }

    async function reloadBoreholes(options: { force?: boolean } = {}) {
        const context = getWorkContext()
        const projectId = context.projectId
        const versionId = version.value?.id || context.versionId
        if (!projectId || !versionId || metaError.value) {
            await load({ force: options.force !== false })
            return
        }
        await requestBoreholes(
            String(projectId),
            String(versionId),
            source.value,
            options.force === true,
            requestSeq,
        )
        loaded.value = true
    }

    /** 切来源：立即清空旧孔图/选孔/选箱并取消旧 H；其他卡片不闪空；全量失败不退冻结。 */
    async function setSource(next: StatisticsSource) {
        const value: StatisticsSource = next === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT'
        if (source.value === value) return
        source.value = value
        boreholeSeq += 1
        boreholesAbort?.abort()
        boreholesAbort = null
        boreholes.value = null
        boreholesError.value = null
        boreholesLoading.value = false
        boreholesScope.value = null
        selectedHoleCode.value = null
        selectedBin.value = null
        const context = getWorkContext()
        const projectId = context.projectId
        const versionId = version.value?.id || context.versionId
        if (projectId && versionId && version.value && !metaError.value) {
            // 元数据已就绪：只取消并重取 H，其他卡片（资产/工程/沉陷）不闪空。
            await requestBoreholes(
                String(projectId),
                String(versionId),
                value,
                false,
                requestSeq,
            )
            if (version.value) loaded.value = true
        } else if (!metaLoading.value) {
            // 尚未初始化（如带 scope=SNAPSHOT 的直达链接）：走完整 load，其 H 读取当前 source。
            await load({ force: false })
        }
        // metaLoading 中：在途 load 读取版本后会用当前 source 发 H，无需另起请求。
    }

    function setUnit(next: StatisticsUnit) {
        const value: StatisticsUnit = next === 'cm' ? 'cm' : 'm'
        if (unit.value === value) return
        unit.value = value
        selectedBin.value = null
    }

    function setBinCount(next: number) {
        const n = Math.round(Number(next))
        if (!Number.isFinite(n)) return
        const value = Math.min(40, Math.max(1, n))
        if (binCount.value === value) return
        binCount.value = value
        selectedBin.value = null
    }

    function setActiveView(next: StatisticsViewId) {
        const allowed: StatisticsViewId[] = ['mine', 'holes', 'strata', 'engineering']
        activeView.value = allowed.includes(next) ? next : 'mine'
    }

    function selectHole(code: string | null) {
        selectedHoleCode.value = code ? String(code) : null
    }

    function selectBin(kind: 'elevation' | 'thickness', index: number | null) {
        if (index === null || !Number.isFinite(Number(index))) {
            selectedBin.value = null
            return
        }
        const binIndex = Math.round(Number(index))
        if (selectedBin.value && selectedBin.value.kind === kind && selectedBin.value.binIndex === binIndex) {
            selectedBin.value = null
            return
        }
        selectedBin.value = { kind, binIndex }
    }

    function clearBinFilter() {
        selectedBin.value = null
    }

    function setStrataKindFilter(next: StatisticsStrataFilter) {
        const allowed: StatisticsStrataFilter[] = ['all', 'explicit', 'implicit', 'other']
        strataKindFilter.value = allowed.includes(next) ? next : 'all'
    }

    function selectStrataAsset(id: string | null) {
        selectedStrataAssetId.value = id ? String(id) : null
    }

    function selectSettlementField(id: string | null) {
        selectedSettlementFieldId.value = id ? String(id) : null
        selectedSettlementStageIndex.value = null
    }

    function selectSettlementStage(fieldId: string | null, stageIndex: number | null) {
        if (fieldId) selectedSettlementFieldId.value = fieldId
        if (stageIndex === null) {
            selectedSettlementStageIndex.value = null
            return
        }
        if (selectedSettlementStageIndex.value === stageIndex) {
            selectedSettlementStageIndex.value = null
            return
        }
        selectedSettlementStageIndex.value = Math.round(Number(stageIndex))
    }

    async function retryEndpoint(endpoint: StatisticsEndpoint = 'all') {
        if (endpoint === 'all' || endpoint === 'meta') {
            await load({ force: true })
            return
        }
        const context = getWorkContext()
        const projectId = context.projectId
        const versionId = version.value?.id || context.versionId
        if (!projectId || !versionId) {
            await load({ force: true })
            return
        }
        if (endpoint === 'assets') await requestAssets(String(projectId), String(versionId), true, requestSeq)
        else if (endpoint === 'boreholes') await requestBoreholes(String(projectId), String(versionId), source.value, true, requestSeq)
        else if (endpoint === 'auxiliary') await requestAuxiliary(String(projectId), String(versionId), true, requestSeq)
        else if (endpoint === 'settlement') await requestSettlement(String(projectId), String(versionId), true, requestSeq)
    }

    // ==================== 派生数据 ====================

    const loading = computed(() =>
        metaLoading.value || assetsLoading.value || boreholesLoading.value
        || auxiliaryLoading.value || settlementLoading.value)
    const error = computed(() =>
        metaError.value || assetsError.value || boreholesError.value
        || auxiliaryError.value || settlementError.value)
    const sourceLabel = computed(() => source.value === 'RESOURCE' ? '全量实测' : '冻结快照')
    const sourceHint = computed(() => source.value === 'RESOURCE'
        ? 'GET /boreholes?scope=RESOURCE（工作台全量实测，来源版本以页面标注为准）'
        : 'GET /boreholes（版本冻结快照，口径与全量实测分开）')

    const bundle = computed(() => computeStatisticsBundle({
        source: source.value,
        unit: unit.value,
        binCount: binCount.value,
        project: project.value,
        version: version.value,
        assets: assets.value,
        boreholes: boreholes.value,
        auxiliary: auxiliary.value,
        settlementFields: settlementFields.value,
    }))

    const kpis = computed(() => ({
        strataObjects: bundle.value.mine.strataObjects,
        strataLayers: bundle.value.mine.strataLayers,
        boreholes: bundle.value.mine.boreholes,
        segments: bundle.value.mine.segments,
        roadways: bundle.value.mine.roadways,
        workingFaces: bundle.value.mine.workingFaces,
        settlementFields: bundle.value.mine.settlementFields,
    }))
    const strataAssets = computed(() => bundle.value.strata.rows)
    const thickness = computed(() => bundle.value.holes.thicknessHistogram)
    const elevation = computed(() => bundle.value.holes.elevationHistogram)
    const holes = computed(() => bundle.value.holes)
    const strata = computed(() => bundle.value.strata)
    const engineering = computed(() => bundle.value.engineering)
    const settlement = computed(() => bundle.value.settlement)
    const mine = computed(() => bundle.value.mine)
    const sourceVersion = computed(() => bundle.value.sourceVersion)

    const strataFilteredRows = computed(() => {
        if (strataKindFilter.value === 'all') return bundle.value.strata.rows
        return bundle.value.strata.rows.filter(row => row.kindGroup === strataKindFilter.value)
    })
    const selectedStrataAsset = computed(() =>
        bundle.value.strata.rows.find(row => row.id === selectedStrataAssetId.value) ?? null)

    const selectedBinInfo = computed(() => {
        const filter = selectedBin.value
        if (!filter) return null
        const histogram = filter.kind === 'elevation'
            ? bundle.value.holes.elevationHistogram
            : bundle.value.holes.thicknessHistogram
        const bin = histogram.bins[filter.binIndex]
        if (!bin) return null
        return {
            kind: filter.kind,
            binIndex: filter.binIndex,
            label: bin.label,
            bin,
            unit: histogram.unit,
        }
    })

    const filteredHoleResult = computed(() => {
        const filter = selectedBinInfo.value
            ? { kind: selectedBinInfo.value.kind, binIndex: selectedBinInfo.value.binIndex }
            : null
        return filterHoleRows(bundle.value.holes, filter)
    })

    const selectedHole = computed(() => {
        if (!selectedHoleCode.value) return null
        return bundle.value.holes.rows.find(row => row.code === selectedHoleCode.value) ?? null
    })

    const selectedSettlementField = computed(() => {
        const fields = bundle.value.settlement.fields
        if (!fields.length) return null
        return fields.find(field => field.id === selectedSettlementFieldId.value) ?? fields[0]
    })
    const selectedSettlementStage = computed(() => {
        const field = selectedSettlementField.value
        if (!field || selectedSettlementStageIndex.value === null) return null
        return field.stages.find(stage => stage.index === selectedSettlementStageIndex.value) ?? null
    })

    function debugInfo() {
        const b = bundle.value
        const filtered = filteredHoleResult.value
        const hist = b.holes
        return {
            view: activeView.value,
            source: source.value,
            sourceLabel: sourceLabel.value,
            unit: unit.value,
            binCount: binCount.value,
            contextKey: contextKey.value,
            projectId: b.project?.id ?? null,
            versionId: b.version?.id ?? null,
            project: b.project ? { ...b.project } : null,
            version: b.version ? { ...b.version } : null,
            sourceVersion: b.sourceVersion,
            sourceVersionIds: [...b.sourceVersionIds],
            loading: loading.value,
            loaded: loaded.value,
            lastLoadedAt: lastLoadedAt.value,
            metaLoading: metaLoading.value,
            assetsLoading: assetsLoading.value,
            boreholesLoading: boreholesLoading.value,
            auxiliaryLoading: auxiliaryLoading.value,
            settlementLoading: settlementLoading.value,
            metaError: metaError.value,
            assetsError: assetsError.value,
            boreholesError: boreholesError.value,
            auxiliaryError: auxiliaryError.value,
            settlementError: settlementError.value,
            error: error.value,
            kpis: { ...b.mine },
            mine: {
                ...b.mine,
                assetsAvailable: b.assetsAvailable,
                boreholesAvailable: b.boreholesAvailable,
                auxiliaryAvailable: b.auxiliaryAvailable,
                settlementAvailable: b.settlementAvailable,
            },
            strata: {
                ...b.strata,
                available: b.assetsAvailable,
                rows: b.strata.rows.map(row => ({ ...row })),
            },
            strataObjects: b.strata.rows.map(row => ({
                id: row.id, code: row.code, name: row.name, kind: row.kind,
                kindGroup: row.kindGroup, layerKey: row.layerKey, layerIndex: row.layerIndex,
                renderSha256: row.renderSha256, shellSha256: row.shellSha256,
                hashesComplete: row.hashesComplete, sharedGeometry: row.sharedGeometry,
                unidentified: row.unidentified,
            })),
            holes: {
                available: hist.available,
                count: hist.count,
                segmentCount: hist.segmentCount,
                incompleteHoles: [...hist.incompleteHoles],
                sourceVersion: hist.sourceVersion,
                sourceVersionIds: [...hist.sourceVersionIds],
                depth: { ...hist.depth },
                collar: { ...hist.collar },
                thickness: { ...hist.thickness },
                xy: { ...hist.xy, points: hist.xy.points.map(point => ({ ...point })) },
                holeCodes: hist.rows.map(row => row.code),
                filtered: {
                    active: filtered.active,
                    hitCount: filtered.hitCount,
                    totalCount: filtered.totalCount,
                    codes: filtered.rows.map(row => row.code),
                    segments: filtered.rows.map(row => ({
                        code: row.code,
                        segmentCount: row.segmentCount,
                        totalSegmentCount: row.totalSegmentCount,
                    })),
                },
                selectedHole: selectedHole.value ? { ...selectedHole.value, segments: selectedHole.value.segments.map(seg => ({ ...seg })) } : null,
            },
            // 兼容旧字段名（thickness / elevation 直方图与分箱口径）
            thickness: { ...hist.thicknessHistogram },
            elevation: { ...hist.elevationHistogram },
            segmentMissing: hist.thickness.missingCount,
            collarMissing: hist.collar.missingCount,
            engineering: {
                available: b.engineering.available,
                total: b.engineering.total,
                roadways: { count: b.engineering.roadways.count, rows: b.engineering.roadways.rows.map(row => ({ ...row })) },
                workingFaces: { count: b.engineering.workingFaces.count, rows: b.engineering.workingFaces.rows.map(row => ({ ...row })) },
                other: { count: b.engineering.other.count, rows: b.engineering.other.rows.map(row => ({ ...row })) },
                rows: b.engineering.rows.map(row => ({ ...row })),
            },
            settlement: {
                available: b.settlement.available,
                count: b.settlement.count,
                fields: b.settlement.fields.map(field => ({
                    ...field,
                    stages: field.stages.map(stage => ({ ...stage })),
                })),
            },
            selectedHoleCode: selectedHoleCode.value,
            selectedBin: selectedBin.value ? { ...selectedBin.value } : null,
            selectedBinInfo: selectedBinInfo.value ? {
                kind: selectedBinInfo.value.kind,
                binIndex: selectedBinInfo.value.binIndex,
                label: selectedBinInfo.value.label,
                bin: { ...selectedBinInfo.value.bin },
            } : null,
            strataKindFilter: strataKindFilter.value,
            selectedStrataAssetId: selectedStrataAssetId.value,
            selectedSettlementFieldId: selectedSettlementField.value?.id ?? null,
            selectedSettlementStageIndex: selectedSettlementStageIndex.value,
        }
    }

    return {
        // 状态
        source, unit, binCount, activeView,
        contextKey, project, version, assets, boreholes, auxiliary, settlementFields, boreholesScope,
        metaLoading, assetsLoading, boreholesLoading, auxiliaryLoading, settlementLoading, loading,
        metaError, assetsError, boreholesError, auxiliaryError, settlementError, error,
        loaded, lastLoadedAt,
        selectedHoleCode, selectedBin, strataKindFilter, selectedStrataAssetId,
        selectedSettlementFieldId, selectedSettlementStageIndex,
        // 派生
        bundle, kpis, strataAssets, strata, holes, thickness, elevation, engineering, settlement, mine,
        sourceVersion, sourceLabel, sourceHint,
        strataFilteredRows, selectedStrataAsset, selectedBinInfo, filteredHoleResult,
        selectedHole, selectedSettlementField, selectedSettlementStage,
        // 动作
        load, loadForContext, refresh, reloadBoreholes, setSource, setUnit, setBinCount,
        setActiveView, selectHole, selectBin, clearBinFilter,
        setStrataKindFilter, selectStrataAsset, selectSettlementField, selectSettlementStage,
        retryEndpoint, resetSession, debugInfo,
    }
})
