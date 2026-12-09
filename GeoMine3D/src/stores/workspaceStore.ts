import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'

// 合并交付线：前端 F1/F3/图5-5 的 section/virtual 与后端 P0/P1 的 records/volume 页签并存
export type WorkspaceDock = 'overview' | 'borehole' | 'section' | 'virtual' | 'records' | 'volume' | 'table' | 'performance'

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
    const activeDock = ref<WorkspaceDock>('overview')
    const commandPaletteVisible = ref(false)
    const performance = reactive<RenderPerformance>({ fps: 0, calls: 0, triangles: 0, geometries: 0, textures: 0 })
    // 鼠标拾取的坐标读数（真实投影坐标/高程，米）；z 为 null 表示当前只落在投影面上
    const cursorCoordinate = ref<{ x: number; y: number; z: number | null } | null>(null)
    // 剖面图对话框（SceneCanvas 的剖面工具触发打开）
    const sectionDialogVisible = ref(false)

    function toggleLeft() { leftVisible.value = !leftVisible.value }
    function toggleRight() { rightVisible.value = !rightVisible.value }
    function toggleBottom() { bottomVisible.value = !bottomVisible.value }
    function openDock(dock: WorkspaceDock) {
        activeDock.value = dock
        bottomVisible.value = true
    }
    function updatePerformance(stats: RenderPerformance) { Object.assign(performance, stats) }
    function setCursorCoordinate(value: { x: number; y: number; z: number | null } | null) { cursorCoordinate.value = value }
    function openSectionDialog() { sectionDialogVisible.value = true }
    function closeSectionDialog() { sectionDialogVisible.value = false }

    return {
        leftVisible,
        rightVisible,
        bottomVisible,
        activeDock,
        commandPaletteVisible,
        performance,
        cursorCoordinate,
        sectionDialogVisible,
        toggleLeft,
        toggleRight,
        toggleBottom,
        openDock,
        updatePerformance,
        setCursorCoordinate,
        openSectionDialog,
        closeSectionDialog,
    }
})
