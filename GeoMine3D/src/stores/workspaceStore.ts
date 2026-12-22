import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'

// 第五章 V2：底部结果区按分析任务切换，同时保留首版兼容页签 id。
// 'none' 表示尚未选择分析工具（P5-1：进入分析模块不自动开启任何工具）。
export type WorkspaceDock =
    | 'none'
    | 'section' | 'virtual' | 'clip' | 'records' | 'settlement'
    | 'overview' | 'borehole' | 'volume' | 'table' | 'performance'

/** V2 三个工作模块：模型 / 分析 / 统计 */
export type WorkspaceModule = 'model' | 'analysis' | 'stats'

export interface RenderPerformance {
    fps: number
    calls: number
    triangles: number
    geometries: number
    textures: number
}

export const useWorkspaceStore = defineStore('workspace', () => {
    const leftVisible = ref(true)
    const rightVisible = ref(true)
    const bottomVisible = ref(true)
    // 专注模式单独控制展示，避免触发普通底栏的扫掠暂停监听。
    const focusDock = ref<boolean | null>(null)
    const dockShown = computed(() => focusDock.value ?? bottomVisible.value)
    const sectionFullscreen = ref(false)
    const objectsOpen = ref(false)
    const activeDock = ref<WorkspaceDock>('none')
    /** 当前工作模块（模型/分析/统计）。放进 store 便于远程桥在启用分析工具时同步切模块。 */
    const activeModule = ref<WorkspaceModule>('model')
    const commandPaletteVisible = ref(false)
    const performance = reactive<RenderPerformance>({ fps: 0, calls: 0, triangles: 0, geometries: 0, textures: 0 })
    // 鼠标拾取的坐标读数（真实投影坐标/高程，米）；z 为 null 表示当前只落在投影面上
    const cursorCoordinate = ref<{ x: number; y: number; z: number | null } | null>(null)

    function toggleLeft() { leftVisible.value = !leftVisible.value }
    function toggleRight() { rightVisible.value = !rightVisible.value }
    function toggleBottom() { bottomVisible.value = !bottomVisible.value }
    function openDock(dock: WorkspaceDock) {
        activeDock.value = dock
        if (focusDock.value === null) bottomVisible.value = true
        else focusDock.value = true
    }
    function setActiveModule(module: WorkspaceModule) {
        activeModule.value = module
    }
    function updatePerformance(stats: RenderPerformance) { Object.assign(performance, stats) }
    function setCursorCoordinate(value: { x: number; y: number; z: number | null } | null) { cursorCoordinate.value = value }

    return {
        leftVisible,
        rightVisible,
        bottomVisible,
        focusDock,
        dockShown,
        sectionFullscreen,
        objectsOpen,
        activeDock,
        activeModule,
        commandPaletteVisible,
        performance,
        cursorCoordinate,
        toggleLeft,
        toggleRight,
        toggleBottom,
        openDock,
        setActiveModule,
        updatePerformance,
        setCursorCoordinate,
    }
})
