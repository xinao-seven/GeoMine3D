import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useSceneStore } from '@/stores/sceneStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useSettlementStore } from '@/stores/settlementStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useAnalysisLinkStore } from '@/stores/analysisLinkStore'
import { useAnimationStore } from '@/stores/animationStore'

/** V2 五个分析工具的稳定标识（与底部结果区/左列任务一一对应）。 */
export type AnalysisToolId = 'section' | 'virtual' | 'clip' | 'records' | 'settlement'

export const ANALYSIS_TOOL_IDS: AnalysisToolId[] = ['section', 'virtual', 'clip', 'records', 'settlement']

/**
 * 分析工具总开关（P5-1 + P6c）。
 *
 * 五个分析工具默认全部关闭；只有显式打开某个工具时才初始化它并发起对应请求，
 * 关闭时释放该工具的状态/资源。P6c 起勘探线剖面开启会初始化同屏联动会话
 * （基准线/epoch/趋势），关闭时暂停播放、递增代次并释放临时标记。
 */
export const useAnalysisToolStore = defineStore('analysisTools', () => {
    const sceneStore = useSceneStore()
    const sectionStore = useSectionStore()
    const virtualStore = useVirtualBoreholeStore()
    const settlementStore = useSettlementStore()
    const workspaceStore = useWorkspaceStore()
    const linkStore = useAnalysisLinkStore()
    const animationStore = useAnimationStore()

    /**
     * 勘探线剖面的“工具总开关”。
     *
     * 不能直接用 `sectionStore.enabled`：右侧「显示三维填充面」是工具内部的显示开关，
     * 关闭它只应隐藏 3D 填充面，不应把分析工具本身和底部环图一起关掉。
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

    /** 同一时刻仅一个播放源：切换工具时先暂停另一个扫掠目标。 */
    function pauseOtherPlayback(keep: 'clip' | 'section') {
        const sweep = animationStore.sweep
        if (sweep.playing && sweep.target && sweep.target !== keep) {
            animationStore.setPlaying(false)
        }
    }

    /** 打开工具：初始化对应资源并按需发起第一次分析请求。 */
    async function enable(id: AnalysisToolId): Promise<void> {
        // 启用分析工具即进入分析模块；远程桥/面板调用与左列点击保持同一行为。
        workspaceStore.setActiveModule('analysis')
        workspaceStore.openDock(id)
        if (id === 'section') {
            // 勘探线剖面与三轴剖切互斥：先退出轴切/测距拾取，再建填充面。
            pauseOtherPlayback('section')
            sectionToolActive.value = true
            sceneStore.activateTool(null)
            virtualStore.cancelScenePick()
            sectionStore.setEnabled(true)
            if (sectionStore.canEditLine) sectionStore.setLineEditing(true)
            // 同屏联动：以当前线为基准线开始新会话（递增 epoch、清空旧序列）
            linkStore.beginSession({
                a: { ...sectionStore.line.a },
                b: { ...sectionStore.line.b },
                corridorHalfWidthM: sectionStore.line.corridorHalfWidthM,
            }, 'ui')
            await sectionStore.ensureLoaded()
            return
        }
        if (id === 'clip') {
            // 轴切与剖面填充面互斥；交互式拾取工具（测距）也让位。
            pauseOtherPlayback('clip')
            if (sectionStore.enabled) sectionStore.setEnabled(false)
            sectionStore.cancelPicking()
            virtualStore.cancelScenePick()
            sceneStore.activateTool('clip')
            return
        }
        if (id === 'virtual') {
            pauseOtherPlayback('section')
            sceneStore.activateTool(null)
            sectionStore.cancelPicking()
            await virtualStore.enable()
            return
        }
        if (id === 'records') {
            // 测距只占用指针；已完成的记录不在关闭工具时清空。
            pauseOtherPlayback('section')
            sectionStore.cancelPicking()
            virtualStore.cancelScenePick()
            sceneStore.activateTool('measure')
            return
        }
        // settlement：能力状态未知时先按 Java 场清单检测，再启用 GPU 场。
        pauseOtherPlayback('section')
        sceneStore.activateTool(null)
        sectionStore.cancelPicking()
        virtualStore.cancelScenePick()
        if (settlementStore.capability === 'unknown') await settlementStore.refreshCapability()
        settlementStore.enable()
    }

    /** 关闭工具：释放该工具的资源/会话（测距记录按业主约定保留）。 */
    function disable(id: AnalysisToolId): void {
        if (id === 'section') {
            // 先暂停扫掠（保留 sweep 原始端点供 SceneCanvas 恢复剖面线）
            if (animationStore.sweep.target === 'section' && animationStore.sweep.playing) {
                animationStore.setPlaying(false)
            }
            sectionToolActive.value = false
            linkStore.endSession('ui')
            sectionStore.close()
            return
        }
        if (id === 'virtual') {
            virtualStore.disable()
            return
        }
        if (id === 'clip') {
            if (animationStore.sweep.target === 'clip' && animationStore.sweep.playing) {
                animationStore.setPlaying(false)
            }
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
        if (animationStore.sweep.playing) animationStore.setPlaying(false)
        sectionToolActive.value = false
        linkStore.endSession('system')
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
