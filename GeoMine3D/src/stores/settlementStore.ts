import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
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

/**
 * 沉陷对比会话状态（P4）。
 *
 * 数据来源只有 Java `/settlement-fields`：store 负责“能力状态 + 参数 + 剖面请求”，
 * `SceneCanvas` 负责把 manifest + float32 字节交给 `SettlementFieldManager` 上 GPU。
 * 所有阶段/夸大/着色/基线开关都只改 uniform；基础网格始终是拾取与剖切的几何基准。
 */
export const useSettlementStore = defineStore('settlement', () => {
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

    const profile = ref<SettlementProfile | null>(null)
    const profileLoading = ref(false)
    const profileError = ref<string | null>(null)
    let profileSeq = 0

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
    }

    /** SceneCanvas 成功读取 manifest 后回填完整元信息（阶段、对象、单位）。 */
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
        const firstLayer = (manifest.layers || [])[0]
        if (firstLayer?.code) layerCode.value = String(firstLayer.code).toUpperCase()
    }

    function enable() {
        if (!canEnable.value) return
        enabled.value = true
    }

    function disable() {
        playing.value = false
        enabled.value = false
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
        stageIndex.value = Math.min(stages.value.length - 1, Math.max(0, Math.round(index)))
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

    /** 沿当前勘探线请求下沉曲线；阶段跟随 store，端点使用项目 CRS 坐标。 */
    async function requestProfile(line: SettlementProfileLine, signal?: AbortSignal) {
        if (!context.value || !activeFieldId.value) {
            profileError.value = '尚未解析到沉陷场资产'
            return
        }
        const seq = ++profileSeq
        profileLoading.value = true
        profileError.value = null
        try {
            const result = await fetchSettlementProfile(context.value, activeFieldId.value, {
                ax: line.a.x,
                ay: line.a.y,
                bx: line.b.x,
                by: line.b.y,
                stage: stageIndex.value,
                layer: layerCode.value,
                samples: 201,
            }, signal)
            if (seq !== profileSeq) return
            profile.value = result
        } catch (error) {
            if (isAbortError(error) || seq !== profileSeq) return
            profileError.value = error instanceof Error ? error.message : String(error)
        } finally {
            if (seq === profileSeq) profileLoading.value = false
        }
    }

    function clearProfile() {
        profileSeq += 1
        profile.value = null
        profileError.value = null
        profileLoading.value = false
    }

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
        dataSha256.value = ''
        exaggeration.value = 8
        colorMode.value = 'dz'
        baselineCompare.value = false
        gpuState.value = 'unknown'
        gpuReason.value = ''
        clearBind()
        clearProfile()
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
        refreshCapability,
        selectField,
        applyFieldSummary,
        applyManifest,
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
        clearProfile,
        resetSession,
    }
})
