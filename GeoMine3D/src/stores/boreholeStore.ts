import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { BoreholeItem, BoreholeDetail } from '@/types'
import { listJavaBoreholes } from '@/api/overview'
import { BOREHOLE_LAYER_FALLBACK_COLOR } from '@/constants/strataColors'

export const useBoreholeStore = defineStore('borehole', () => {
    // 钻孔列表数据（管理页和场景导入使用）
    const list = ref<BoreholeItem[]>([])
    // 当前查看的钻孔详情
    const currentDetail = ref<BoreholeDetail | null>(null)
    // 钻孔相关接口加载状态
    const loading = ref(false)
    async function fetchDetail(id: string) {
        loading.value = true
        try {
            const cached = list.value.find(item => item.id === id) as BoreholeDetail | undefined
            if (cached?.layers) {
                currentDetail.value = cached
                return
            }
            currentDetail.value = null
        } finally {
            loading.value = false
        }
    }

    async function snapshot(versionId: string, signal: AbortSignal) {
        const holes = await listJavaBoreholes(versionId, signal)
        signal.throwIfAborted()
        const rows = holes.map(hole => ({
            id: 'borehole:' + hole.code, code: hole.code, name: hole.name || hole.code,
            location: { x: hole.xM, y: hole.yM, z: hole.collarZM },
            totalDepth: hole.totalDepthM, layerCount: hole.segments.length,
            layers: hole.segments.map(s => ({ layerName: s.layerName, topDepth: s.topDepthM,
                bottomDepth: s.bottomDepthM, thickness: s.thicknessM, color: s.colorHex || BOREHOLE_LAYER_FALLBACK_COLOR })),
        }))
        list.value = rows
        return rows
    }
    return { list, currentDetail, loading, fetchDetail, snapshot }
})
