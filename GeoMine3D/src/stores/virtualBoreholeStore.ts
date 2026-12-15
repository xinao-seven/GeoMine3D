import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import {
    fetchVirtualBorehole,
    getVirtualBoreholeSourceInfo,
    sectionMidpoint,
    setVirtualBoreholeProviderOverride,
    type VirtualBoreholeProvider,
} from '@/api/virtualBorehole'
import { useSectionStore } from '@/stores/sectionStore'
import { useWorkContextStore } from '@/stores/workContextStore'
import type { VirtualBoreholeLayer, VirtualBoreholePoint, VirtualBoreholeResult } from '@/types'

/** 请求流水账：与剖面 store 同口径，便于自动化核对取消/丢弃 */
export interface VirtualBoreholeRequestInfo {
    issued: number
    applied: number
    aborted: number
    dropped: number
    lastReason: string
    lastLatencyMs: number
}

/** P6e：点邻孔后三维侧的回执（同源实孔标亮 / 未加载只标位置 / 无位置） */
export interface NeighborMarkState {
    code: string | null
    status: 'none' | 'loaded' | 'position-only' | 'not-found'
    detail: string
    position: { x: number; y: number; z: number } | null
    modelId: string | null
}

/**
 * 虚拟钻孔面板会话状态（图 5-7 + P6e）。
 *
 * 数据来源只有 Java W4-03 接口（POST P/analysis/virtual-borehole，body 传
 * modelVersionId、point、useResourceBoreholes=true）；取样点默认取当前剖面线中点
 * （B—B′ 时为 37428072.485, 4300144.085）。
 *
 * P6e 规则：
 * - 仅确认点时发请求：打开工具默认确认当前线中点一次；之后工程 XY 需点确认、
 *   三维点选点击即确认；不再跟随剖面线拖动/面板挂载自动发请求；
 * - 不向统计孔数/钻孔 catalog 写入虚拟孔；
 * - 选段与邻孔选择只作用于展示与三维标记。
 */
export const useVirtualBoreholeStore = defineStore('virtualBorehole', () => {
    const sectionStore = useSectionStore()
    const workContext = useWorkContextStore()

    /** 本次 Java 虚拟孔响应 */
    const result = ref<VirtualBoreholeResult | null>(null)
    const loading = ref(false)
    const error = ref<string | null>(null)

    /** 最近一次确认的取样点（工程平面坐标） */
    const point = ref<VirtualBoreholePoint>(
        sectionMidpoint(sectionStore.line.a, sectionStore.line.b),
    )

    /** 是否跟随剖面线中点自动取样（P6e：不再自动发请求，仅作为默认点来源标记） */
    const autoFollowLine = ref(true)

    /**
     * V2 工具开关（P5-1）：只有开启时才发起取样请求；
     * 关闭时中止在途请求并清空结果，保证“关闭即释放分析状态”。
     */
    const enabled = ref(false)

    /**
     * V2 场景点选模式：面板置 true 后，SceneCanvas 监听画布点击，
     * 把落点反算成工程 XY 再调用 `sample(point, 'scene-pick')`。
     */
    const scenePicking = ref(false)

    /** P6e：当前选中的层段（点分层柱选段标亮对应深度；null 时默认煤3-1/首个有效层） */
    const selectedLayerName = ref<string | null>(null)
    /** P6e：当前选中的邻孔编码 */
    const selectedNeighborCode = ref<string | null>(null)
    /** P6e：邻孔三维标记回执 */
    const neighborMark = ref<NeighborMarkState>({
        code: null, status: 'none', detail: '', position: null, modelId: null,
    })
    /** 最近一次确认点的时间与原因（“仅确认点时发请求”取证） */
    const lastConfirmed = reactive({ at: 0, reason: '', point: { x: 0, y: 0 } })

    /** 数据源信息（java / fixture），随上下文版本解析与项目切换更新 */
    const sourceInfo = computed(() => {
        void workContext.contextKey
        return getVirtualBoreholeSourceInfo()
    })

    const requestInfo = reactive<VirtualBoreholeRequestInfo>({
        issued: 0,
        applied: 0,
        aborted: 0,
        dropped: 0,
        lastReason: '',
        lastLatencyMs: 0,
    })

    let controller: AbortController | null = null
    let requestSeq = 0

    function isAbortError(err: unknown) {
        return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
    }

    /** 当前剖面线中点（唯一权威来源是 sectionStore.line） */
    function currentMidpoint(): VirtualBoreholePoint {
        return sectionMidpoint(sectionStore.line.a, sectionStore.line.b)
    }

    const layers = computed<VirtualBoreholeLayer[]>(() => {
        const list = result.value?.layers ?? []
        return [...list].sort((a, b) => a.topDepthM - b.topDepthM)
    })

    /** 关键层：煤3-1（与论文/既有口径一致） */
    const keyLayer = computed<VirtualBoreholeLayer | null>(() => {
        const list = result.value?.layers ?? []
        return list.find(layer => layer.layerName === '煤3-1')
            ?? list.find(layer => layer.layerName.includes('煤3-1'))
            ?? list.find(layer => layer.layerName.includes('煤3') && layer.thicknessM > 0)
            ?? null
    })

    /** 当前选中层段：显式选段优先，否则煤3-1，再退首个有效层；随响应一起换 */
    const selectedLayer = computed<VirtualBoreholeLayer | null>(() => {
        const list = layers.value
        if (!list.length) return null
        if (selectedLayerName.value) {
            const hit = list.find(layer => layer.layerName === selectedLayerName.value)
            if (hit) return hit
        }
        return keyLayer.value
            ?? list.find(layer => layer.sampleCount > 0 && layer.thicknessM > 0)
            ?? list[0]
    })

    const keyLayerForDisplay = computed(() => selectedLayer.value)

    const neighbors = computed(() => result.value?.neighbors ?? [])
    /** 邻孔为空/无结果明确状态 */
    const neighborsEmpty = computed(() => Boolean(result.value) && (
        neighbors.value.length === 0 || (result.value?.usedNeighbors ?? 0) === 0))
    const hasResult = computed(() => Boolean(result.value))
    const totalDepthM = computed(() => {
        const list = result.value?.layers ?? []
        if (!list.length) return 0
        return Math.max(...list.map(layer => Math.max(layer.topDepthM, layer.bottomDepthM, 0)))
    })

    function selectLayer(name: string | null) {
        if (name && result.value && !result.value.layers.some(layer => layer.layerName === name)) return false
        selectedLayerName.value = name
        return true
    }

    function selectNeighbor(code: string | null) {
        const next = code ? String(code) : null
        selectedNeighborCode.value = next
        if (!next) {
            neighborMark.value = { code: null, status: 'none', detail: '', position: null, modelId: null }
            return
        }
        neighborMark.value = { code: next, status: 'none', detail: '', position: null, modelId: null }
    }

    function setNeighborMark(mark: Partial<NeighborMarkState> & { code?: string | null }) {
        neighborMark.value = {
            code: mark.code ?? selectedNeighborCode.value,
            status: mark.status ?? neighborMark.value.status,
            detail: mark.detail ?? '',
            position: mark.position ?? null,
            modelId: mark.modelId ?? null,
        }
    }

    /**
     * 确认点并发起一次请求。target 缺省时取剖面线中点。
     * 旧请求会被 AbortController 取消，晚到的响应按序号丢弃，避免快速换点显示错点。
     */
    async function sample(target?: VirtualBoreholePoint, reason = 'manual'): Promise<boolean> {
        const next = target ? { x: Number(target.x), y: Number(target.y) } : currentMidpoint()
        if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) {
            error.value = '取样点坐标无效'
            return false
        }
        point.value = next
        lastConfirmed.at = Date.now()
        lastConfirmed.reason = reason
        lastConfirmed.point = { ...next }
        // 手动换点（场景点选/工程输入）后不再被剖面线中点自动覆盖
        if (reason === 'scene-pick' || reason === 'engineering-input') autoFollowLine.value = false
        const mySeq = ++requestSeq
        requestInfo.issued += 1
        requestInfo.lastReason = reason

        controller?.abort()
        const current = new AbortController()
        controller = current
        loading.value = true
        error.value = null

        // 与剖面使用同一模型版本：优先剖面响应，其次书签固定版本，最后项目当前版本
        const modelVersionId = sectionStore.result?.modelVersionId
            ?? sectionStore.pinnedModelVersionId
            ?? undefined

        const startedAt = performance.now()
        try {
            const data = await fetchVirtualBorehole(
                { point: next, modelVersionId },
                { signal: current.signal },
            )
            if (current.signal.aborted || mySeq !== requestSeq) {
                requestInfo.dropped += 1
                return false
            }
            result.value = data
            // 响应换代：选段回落到新响应的煤3-1/首个有效层；邻孔选择清空重标
            if (selectedLayerName.value && !data.layers.some(layer => layer.layerName === selectedLayerName.value)) {
                selectedLayerName.value = null
            }
            selectedNeighborCode.value = null
            neighborMark.value = { code: null, status: 'none', detail: '', position: null, modelId: null }
            requestInfo.applied += 1
            requestInfo.lastLatencyMs = performance.now() - startedAt
            return true
        } catch (err) {
            if (isAbortError(err)) {
                requestInfo.aborted += 1
                return false
            }
            if (mySeq !== requestSeq) {
                requestInfo.dropped += 1
                return false
            }
            // 无结果/失败明确显示：不继续展示上一取样点的旧结果
            result.value = null
            selectedNeighborCode.value = null
            neighborMark.value = { code: null, status: 'none', detail: '', position: null, modelId: null }
            error.value = err instanceof Error ? err.message : String(err)
            return false
        } finally {
            if (mySeq === requestSeq) {
                loading.value = false
                controller = null
            }
        }
    }

    /** 取当前剖面线中点并确认（按钮/默认点显式动作） */
    function sampleMidpoint(reason = 'midpoint') {
        return sample(undefined, reason)
    }

    /** 工具开关打开：标记启用并按当前剖面线中点确认默认取样点。 */
    function enable() {
        enabled.value = true
        point.value = currentMidpoint()
        return sample(point.value, 'enable')
    }

    /** 工具开关关闭：中止请求、清空结果与点选模式；剖面线状态保持不变。 */
    function disable() {
        enabled.value = false
        controller?.abort()
        controller = null
        requestSeq += 1
        result.value = null
        loading.value = false
        error.value = null
        scenePicking.value = false
        selectedLayerName.value = null
        selectedNeighborCode.value = null
        neighborMark.value = { code: null, status: 'none', detail: '', position: null, modelId: null }
    }

    /** 进入/退出场景点选模式（SceneCanvas 负责实际拾取） */
    function requestScenePick() {
        scenePicking.value = true
    }

    function cancelScenePick() {
        scenePicking.value = false
    }

    /** SceneCanvas 完成一次场景拾取后调用；点击即确认该点并发请求 */
    function applyScenePick(point: VirtualBoreholePoint) {
        scenePicking.value = false
        return sample(point, 'scene-pick')
    }

    /** 注入测试 provider（远程控制桥用；不改产物默认行为） */
    function setProvider(provider: VirtualBoreholeProvider | null) {
        setVirtualBoreholeProviderOverride(provider)
    }

    /** 离开工作区时清空会话 */
    function resetSession() {
        enabled.value = false
        controller?.abort()
        controller = null
        requestSeq += 1
        result.value = null
        loading.value = false
        error.value = null
        autoFollowLine.value = true
        scenePicking.value = false
        point.value = currentMidpoint()
        selectedLayerName.value = null
        selectedNeighborCode.value = null
        neighborMark.value = { code: null, status: 'none', detail: '', position: null, modelId: null }
        lastConfirmed.at = 0
        lastConfirmed.reason = ''
        lastConfirmed.point = { x: 0, y: 0 }
        requestInfo.issued = 0
        requestInfo.applied = 0
        requestInfo.aborted = 0
        requestInfo.dropped = 0
        requestInfo.lastReason = ''
        requestInfo.lastLatencyMs = 0
        setVirtualBoreholeProviderOverride(null)
    }

    return {
        result,
        loading,
        error,
        point,
        autoFollowLine,
        scenePicking,
        enabled,
        sourceInfo,
        requestInfo,
        layers,
        keyLayer,
        keyLayerForDisplay,
        selectedLayer,
        selectedLayerName,
        selectedNeighborCode,
        neighborMark,
        neighbors,
        neighborsEmpty,
        hasResult,
        totalDepthM,
        lastConfirmed,
        sample,
        sampleMidpoint,
        enable,
        disable,
        currentMidpoint,
        requestScenePick,
        cancelScenePick,
        applyScenePick,
        selectLayer,
        selectNeighbor,
        setNeighborMark,
        setProvider,
        resetSession,
    }
})
