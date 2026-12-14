import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'

// 第五章 V2：底部结果区按分析任务切换，同时保留首版兼容页签 id。
export type WorkspaceDock =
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
    const activeDock = ref<WorkspaceDock>('section')
    const commandPaletteVisible = ref(false)
    const performance = reactive<RenderPerformance>({ fps: 0, calls: 0, triangles: 0, geometries: 0, textures: 0 })
    // 鼠标拾取的坐标读数（真实投影坐标/高程，米）；z 为 null 表示当前只落在投影面上
    const cursorCoordinate = ref<{ x: number; y: number; z: number | null } | null>(null)

    function toggleLeft() { leftVisible.value = !leftVisible.value }
    function toggleRight() { rightVisible.value = !rightVisible.value }
    function toggleBottom() { bottomVisible.value = !bottomVisible.value }
    function openDock(dock: WorkspaceDock) {
        activeDock.value = dock
        bottomVisible.value = true
    }
    function updatePerformance(stats: RenderPerformance) { Object.assign(performance, stats) }
    function setCursorCoordinate(value: { x: number; y: number; z: number | null } | null) { cursorCoordinate.value = value }

    return {
        leftVisible,
        rightVisible,
        bottomVisible,
        activeDock,
        commandPaletteVisible,
        performance,
        cursorCoordinate,
        toggleLeft,
        toggleRight,
        toggleBottom,
        openDock,
        updatePerformance,
        setCursorCoordinate,
    }
})
