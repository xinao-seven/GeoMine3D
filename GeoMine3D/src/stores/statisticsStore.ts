/**
 * 工作台统计会话状态（P6）。
 *
 * 数据全部来自当前版本的 Java 接口：
 * - GET /projects/{p}/versions/{v}/assets              地层资产（过滤辅助资产）
 * - GET /projects/{p}/versions/{v}/boreholes           版本原生孔快照（默认）
 * - GET /projects/{p}/versions/{v}/boreholes?scope=RESOURCE  工作台全量实测孔
 *
 * 两路请求独立失败：局部 5xx 只影响对应 KPI/图表；切上下文或来源时用序号+Abort
 * 丢弃迟到响应，旧版本/旧来源绝不回填。聚合与分箱在前端纯函数中完成。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { JavaAssetView } from '@/api/javaAssets'
import { resolveJavaVersion, requireJavaProjectId, javaRequest, type JavaVersionInfo } from '@/api/javaClient'
import { listJavaBoreholes, type JavaBorehole } from '@/api/overview'
import { computeStatistics, type StatisticsSource, type StatisticsUnit } from '@/analysis/statistics'
import { getWorkContext } from '@/api/workContext'

export type { StatisticsSource, StatisticsUnit } from '@/analysis/statistics'
export type StatisticsNav = 'overview' | 'kpi' | 'thickness' | 'elevation' | 'source'

export const useStatisticsStore = defineStore('statistics', () => {
    const source = ref<StatisticsSource>('SNAPSHOT')
    const unit = ref<StatisticsUnit>('m')
    const binCount = ref(8)
    const activeNav = ref<StatisticsNav>('overview')

    const version = ref<JavaVersionInfo | null>(null)
    const assets = ref<JavaAssetView[] | null>(null)
    const boreholes = ref<JavaBorehole[] | null>(null)
    const assetsLoading = ref(false)
    const boreholesLoading = ref(false)
    const assetsError = ref<string | null>(null)
    const boreholesError = ref<string | null>(null)
    const loaded = ref(false)
    const contextKey = ref('')

    let requestSeq = 0
    let boreholeSeq = 0
    let assetsAbort: AbortController | null = null
    let boreholesAbort: AbortController | null = null

    const loading = computed(() => assetsLoading.value || boreholesLoading.value)
    const error = computed(() => assetsError.value || boreholesError.value)
    const computedStats = computed(() => computeStatistics({
        assets: assets.value,
        boreholes: boreholes.value,
        source: source.value,
        unit: unit.value,
        binCount: binCount.value,
        assetsFailed: Boolean(assetsError.value),
        boreholesFailed: Boolean(boreholesError.value),
    }))
    const strataAssets = computed(() => computedStats.value.strataAssets)
    const kpis = computed(() => computedStats.value.kpis)
    const thickness = computed(() => computedStats.value.thickness)
    const elevation = computed(() => computedStats.value.elevation)
    const sourceLabel = computed(() => source.value === 'RESOURCE' ? '全量实测资源' : '版本原生快照')
    const sourceHint = computed(() => source.value === 'RESOURCE'
        ? 'GET /boreholes?scope=RESOURCE（工作台全量实测，182 孔 / 3268 段）'
        : 'GET /boreholes（冻结版本快照，12 孔 / 268 段）')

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

    function clearData() {
        assets.value = null
        boreholes.value = null
        assetsError.value = null
        boreholesError.value = null
        assetsLoading.value = false
        boreholesLoading.value = false
        loaded.value = false
    }

    function resetSession() {
        requestSeq += 1
        boreholeSeq += 1
        assetsAbort?.abort()
        boreholesAbort?.abort()
        assetsAbort = null
        boreholesAbort = null
        version.value = null
        clearData()
        source.value = 'SNAPSHOT'
        unit.value = 'm'
        binCount.value = 8
        activeNav.value = 'overview'
        contextKey.value = ''
    }

    async function fetchAssets(mySeq: number, versionId: string, projectId: string, signal: AbortSignal) {
        assetsLoading.value = true
        try {
            const rows = await javaRequest<JavaAssetView[]>(
                `/projects/${projectId}/versions/${versionId}/assets`,
                { signal },
            )
            if (mySeq !== requestSeq || signal.aborted) return
            if (!Array.isArray(rows)) throw new Error('Java 资产接口响应不是数组')
            assets.value = rows
            assetsError.value = null
        } catch (err) {
            if (mySeq !== requestSeq || signal.aborted || abortError(err)) return
            assets.value = null
            assetsError.value = errorText(err)
        } finally {
            if (mySeq === requestSeq) assetsLoading.value = false
        }
    }

    async function fetchBoreholesInternal(versionId: string, projectId: string, scope: StatisticsSource) {
        const mySeq = ++boreholeSeq
        boreholesAbort?.abort()
        const controller = new AbortController()
        boreholesAbort = controller
        boreholesLoading.value = true
        boreholesError.value = null
        try {
            const rows = await listJavaBoreholes(versionId, controller.signal, projectId, scope)
            if (mySeq !== boreholeSeq || controller.signal.aborted) return
            boreholes.value = rows
            boreholesError.value = null
        } catch (err) {
            if (mySeq !== boreholeSeq || controller.signal.aborted || abortError(err)) return
            boreholes.value = null
            boreholesError.value = errorText(err)
        } finally {
            if (mySeq === boreholeSeq) {
                boreholesLoading.value = false
                if (boreholesAbort === controller) boreholesAbort = null
            }
        }
    }

    /** 完整读取当前上下文版本的资产与钻孔（两路独立结算，局部失败互不拖累）。 */
    async function load() {
        const context = getWorkContext()
        const key = `${context.source}|${context.projectId}|${context.versionId}`
        const mySeq = ++requestSeq
        assetsAbort?.abort()
        boreholesAbort?.abort()
        assetsAbort = new AbortController()
        boreholesAbort = new AbortController()
        clearData()
        contextKey.value = key
        if (context.source !== 'java' || !context.projectId) {
            assetsError.value = '统计需要 Java 项目与 READY 版本'
            boreholesError.value = '统计需要 Java 项目与 READY 版本'
            loaded.value = true
            return
        }
        assetsLoading.value = true
        boreholesLoading.value = true
        try {
            const projectId = requireJavaProjectId()
            const resolved = await resolveJavaVersion(assetsAbort.signal)
            if (mySeq !== requestSeq) return
            version.value = resolved
            const assetController = assetsAbort
            const holeController = new AbortController()
            boreholesAbort?.abort()
            boreholesAbort = holeController
            // 版本解析完成后，资产/钻孔各自独立请求；任何一路 5xx 都不影响另一路呈现。
            const assetTask = fetchAssets(mySeq, resolved.id, projectId, assetController.signal)
            const holeTask = (async () => {
                const localScopeSeq = ++boreholeSeq
                boreholesLoading.value = true
                boreholesError.value = null
                try {
                    const rows = await listJavaBoreholes(resolved.id, holeController.signal, projectId, source.value)
                    if (localScopeSeq !== boreholeSeq || holeController.signal.aborted) return
                    boreholes.value = rows
                    boreholesError.value = null
                } catch (err) {
                    if (localScopeSeq !== boreholeSeq || holeController.signal.aborted || abortError(err)) return
                    boreholes.value = null
                    boreholesError.value = errorText(err)
                } finally {
                    if (localScopeSeq === boreholeSeq) {
                        boreholesLoading.value = false
                        if (boreholesAbort === holeController) boreholesAbort = null
                    }
                }
            })()
            await Promise.allSettled([assetTask, holeTask])
        } catch (err) {
            if (mySeq !== requestSeq || abortError(err)) return
            assetsError.value = errorText(err)
            boreholesError.value = errorText(err)
            assetsLoading.value = false
            boreholesLoading.value = false
        } finally {
            if (mySeq === requestSeq) loaded.value = true
        }
    }

    /** 仅切钻孔来源：不清资产 KPI，避免把两套孔口径混在一起。 */
    async function reloadBoreholes() {
        const context = getWorkContext()
        const projectId = context.projectId
        const versionId = version.value?.id || context.versionId
        if (!versionId || !projectId) {
            await load()
            return
        }
        boreholes.value = null
        boreholesError.value = null
        await fetchBoreholesInternal(versionId, projectId, source.value)
        loaded.value = true
    }

    async function setSource(next: StatisticsSource) {
        const value: StatisticsSource = next === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT'
        if (source.value === value) return
        source.value = value
        await reloadBoreholes()
    }

    function setUnit(next: StatisticsUnit) {
        unit.value = next === 'cm' ? 'cm' : 'm'
    }

    function setBinCount(next: number) {
        const n = Math.round(Number(next))
        if (!Number.isFinite(n)) return
        binCount.value = Math.min(40, Math.max(1, n))
    }

    function setActiveNav(next: StatisticsNav) {
        activeNav.value = next
    }

    async function loadForContext() {
        const context = getWorkContext()
        const key = `${context.source}|${context.projectId}|${context.versionId}`
        if (contextKey.value && contextKey.value !== key) resetSession()
        if (loaded.value || loading.value) return
        await load()
    }

    function debugInfo() {
        const result = computedStats.value
        return {
            source: source.value,
            sourceLabel: sourceLabel.value,
            unit: unit.value,
            binCount: binCount.value,
            activeNav: activeNav.value,
            versionId: version.value?.id ?? null,
            contextKey: contextKey.value,
            loading: loading.value,
            assetsLoading: assetsLoading.value,
            boreholesLoading: boreholesLoading.value,
            assetsError: assetsError.value,
            boreholesError: boreholesError.value,
            loadError: error.value,
            kpis: result.kpis,
            strataObjects: result.strataAssets.map(asset => ({ id: asset.id, code: asset.code, name: asset.name, kind: asset.kind })),
            thickness: result.thickness,
            elevation: result.elevation,
            segmentMissing: result.thickness.missingCount,
            collarMissing: result.elevation.missingCount,
        }
    }

    return {
        source, unit, binCount, activeNav,
        contextKey, version, assets, boreholes,
        assetsLoading, boreholesLoading, loading, loaded,
        assetsError, boreholesError, error,
        computedStats, strataAssets, kpis, thickness, elevation,
        sourceLabel, sourceHint,
        load, loadForContext, reloadBoreholes, setSource, setUnit, setBinCount, setActiveNav, resetSession,
        debugInfo,
    }
})
