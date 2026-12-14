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
import type { VirtualBoreholePoint, VirtualBoreholeResult } from '@/types'

/** 请求流水账：与剖面 store 同口径，便于自动化核对取消/丢弃 */
export interface VirtualBoreholeRequestInfo {
    issued: number
    applied: number
    aborted: number
    dropped: number
    lastReason: string
    lastLatencyMs: number
}

/**
 * 虚拟钻孔面板会话状态（图 5-7）。
 *
 * 数据来源只有 Java W4-03 接口；取样点默认取当前剖面线中点（B—B′ 时为
 * 37428072.485, 4300144.085）。拖动剖面线后自动重新取样，便于论文展示
 * “同一条线、同一版本”的剖面与虚拟孔结果。
 */
export const useVirtualBoreholeStore = defineStore('virtualBorehole', () => {
    const sectionStore = useSectionStore()
    const workContext = useWorkContextStore()

    /** 本次 Java 虚拟孔响应 */
    const result = ref<VirtualBoreholeResult | null>(null)
    const loading = ref(false)
    const error = ref<string | null>(null)

    /** 最近一次取样点（工程平面坐标） */
    const point = ref<VirtualBoreholePoint>(
        sectionMidpoint(sectionStore.line.a, sectionStore.line.b),
    )

    /** 是否跟随剖面线中点自动重取样 */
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

    /**
     * 取样并发起一次请求。target 缺省时取剖面线中点。
     * 旧请求会被 AbortController 取消，晚到的响应按序号丢弃，避免拖动时显示错点。
     */
    async function sample(target?: VirtualBoreholePoint, reason = 'manual'): Promise<boolean> {
        const next = target ? { x: target.x, y: target.y } : currentMidpoint()
        point.value = next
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
            error.value = err instanceof Error ? err.message : String(err)
            return false
        } finally {
            if (mySeq === requestSeq) {
                loading.value = false
                controller = null
            }
        }
    }

    /** 取当前剖面线中点并请求（面板打开、拖动结束、点击重取样时使用） */
    function sampleMidpoint(reason = 'midpoint') {
        return sample(undefined, reason)
    }

    /** 工具开关打开：标记启用并按当前剖面线中点做第一次取样。 */
    function enable() {
        enabled.value = true
        return sampleMidpoint('enable')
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
    }

    /** 进入/退出场景点选模式（SceneCanvas 负责实际拾取） */
    function requestScenePick() {
        scenePicking.value = true
    }

    function cancelScenePick() {
        scenePicking.value = false
    }

    /** SceneCanvas 完成一次场景拾取后调用；快速重复换点仍由 sample 的序号/取消保护兜底 */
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
        sample,
        sampleMidpoint,
        enable,
        disable,
        currentMidpoint,
        requestScenePick,
        cancelScenePick,
        applyScenePick,
        setProvider,
        resetSession,
    }
})
