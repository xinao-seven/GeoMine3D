import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useSceneStore } from '@/stores/sceneStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useSettlementStore } from '@/stores/settlementStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

/** V2 五个分析工具的稳定标识（与底部结果区/左列任务一一对应）。 */
export type AnalysisToolId = 'section' | 'virtual' | 'clip' | 'records' | 'settlement'

export const ANALYSIS_TOOL_IDS: AnalysisToolId[] = ['section', 'virtual', 'clip', 'records', 'settlement']

/**
 * 分析工具总开关（P5-1）。
 *
 * 业主反馈：五个分析工具默认全部关闭，进入「分析」模块不自动开启任何工具；
 * 只有显式打开某个工具时才初始化它并发起对应请求，关闭时释放该工具的状态/资源。
 *
 * 这里不复制一份“是否开启”的状态，而是直接读底层 store 的真实运行状态：
 * - 勘探线剖面：sectionStore.enabled（三维填充面 + 数据会话）
 * - 虚拟钻孔：virtualBoreholeStore.enabled（取样请求）
 * - 三轴剖切：sceneStore.toolState.clipEnabled（剖切平面 + 封口面）
 * - 测距：sceneStore.toolState.measureEnabled（指针拾取；记录保留到切项目/版本）
 * - 沉陷对比：settlementStore.enabled（GPU 位移场）
 *
 * 这样面板内的开关、远程桥（__geomine）和左列总开关始终是同一份状态。
 */
export const useAnalysisToolStore = defineStore('analysisTools', () => {
    const sceneStore = useSceneStore()
    const sectionStore = useSectionStore()
    const virtualStore = useVirtualBoreholeStore()
    const settlementStore = useSettlementStore()
    const workspaceStore = useWorkspaceStore()

    /**
     * 勘探线剖面的“工具总开关”。
     *
     * 不能直接用 `sectionStore.enabled`：右侧「显示三维填充面」是工具内部的显示开关，
     * 关闭它只应隐藏 3D 填充面，不应把分析工具本身和底部环图一起关掉
     * （P1 走查会先关 3D 填充再打开，底部剖面图需一直可用）。
     */
    const sectionToolActive = ref(false)

    const enabledState = computed<Record<AnalysisToolId, boolean>>(() => ({
        section: sectionToolActive.value,
        virtual: virtualStore.enabled,
        clip: sceneStore.toolState.clipEnabled,
        records: sceneStore.toolState.measureEnabled,
        settlement: settlementStore.enabled,
    }))

    function isEnabled(id: AnalysisToolId): boolean {
        return enabledState.value[id]
    }

    /** 打开工具：初始化对应资源并按需发起第一次分析请求。 */
    async function enable(id: AnalysisToolId): Promise<void> {
        // 启用分析工具即进入分析模块；远程桥/面板调用与左列点击保持同一行为。
        workspaceStore.setActiveModule('analysis')
        workspaceStore.openDock(id)
        if (id === 'section') {
            // 勘探线剖面与三轴剖切互斥：先退出轴切/测距拾取，再建填充面。
            sectionToolActive.value = true
            sceneStore.activateTool(null)
            virtualStore.cancelScenePick()
            sectionStore.setEnabled(true)
            if (sectionStore.canEditLine) sectionStore.setLineEditing(true)
            await sectionStore.ensureLoaded()
            return
        }
        if (id === 'clip') {
            // 轴切与剖面填充面互斥；交互式拾取工具（测距）也让位。
            if (sectionStore.enabled) sectionStore.setEnabled(false)
            sectionStore.cancelPicking()
            virtualStore.cancelScenePick()
            sceneStore.activateTool('clip')
            return
        }
        if (id === 'virtual') {
            sceneStore.activateTool(null)
            sectionStore.cancelPicking()
            await virtualStore.enable()
            return
        }
        if (id === 'records') {
            // 测距只占用指针；已完成的记录不在关闭工具时清空。
            sectionStore.cancelPicking()
            virtualStore.cancelScenePick()
            sceneStore.activateTool('measure')
            return
        }
        // settlement：能力状态未知时先按 Java 场清单检测，再启用 GPU 场。
        sceneStore.activateTool(null)
        sectionStore.cancelPicking()
        virtualStore.cancelScenePick()
        if (settlementStore.capability === 'unknown') await settlementStore.refreshCapability()
        settlementStore.enable()
    }

    /** 关闭工具：释放该工具的资源/会话（测距记录按业主约定保留）。 */
    function disable(id: AnalysisToolId): void {
        if (id === 'section') {
            sectionToolActive.value = false
            sectionStore.close()
            return
        }
        if (id === 'virtual') {
            virtualStore.disable()
            return
        }
        if (id === 'clip') {
            sceneStore.activateTool(null)
            sceneStore.setClipCapStats(null)
            return
        }
        if (id === 'records') {
            sceneStore.activateTool(null)
            sceneStore.requestCancelMeasurePending()
            return
        }
        settlementStore.disable()
    }

    function toggle(id: AnalysisToolId): void {
        if (isEnabled(id)) disable(id)
        else void enable(id)
    }

    /** 切项目/版本或离开工作台：关闭全部工具并释放会话；测距记录由 sceneStore 重置。 */
    function resetSession(): void {
        sectionToolActive.value = false
        sectionStore.close()
        virtualStore.disable()
        sceneStore.activateTool(null)
        sceneStore.requestCancelMeasurePending()
        settlementStore.disable()
    }

    return {
        enabledState,
        isEnabled,
        enable,
        disable,
        toggle,
        resetSession,
    }
})
