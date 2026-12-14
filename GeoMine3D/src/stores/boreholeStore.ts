import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { BoreholeItem, BoreholeDetail } from '@/types'
import { listJavaBoreholes } from '@/api/overview'
import { boreholeLayerColor, BOREHOLE_LAYER_FALLBACK_COLOR } from '@/constants/strataColors'

export const useBoreholeStore = defineStore('borehole', () => {
    // 钻孔列表数据（管理页和场景导入使用）
    const list = ref<BoreholeItem[]>([])
    // 展示孔可能挂接同项目的另一份封存快照。仅标注来源，不切换工作版本。
    const sourceVersion = ref<string>()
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
        const holes = await listJavaBoreholes(versionId, signal, undefined, 'RESOURCE')
        signal.throwIfAborted()
        const rows = holes.map(hole => ({
            id: 'borehole:' + hole.code, code: hole.code, name: hole.name || hole.code,
            location: { x: hole.xM, y: hole.yM, z: hole.collarZM },
            surfaceZ: hole.surfaceZM ?? hole.collarZM,
            totalDepth: hole.totalDepthM, layerCount: hole.segments.length,
            layers: hole.segments.map((s, index) => {
                // 实测日志的 colorHex 来自 catalog 8 对象；未定岩性（OTHER）统一用中性兜底色，
                // 不再按层序轮换调色板，避免图例出现“同一 OTHER 多种颜色”。
                const color = s.colorHex
                    ?? (s.assetCode === 'OTHER' ? BOREHOLE_LAYER_FALLBACK_COLOR : boreholeLayerColor(undefined, index))
                return { layerName: s.layerName, unitCode: s.assetCode ?? undefined,
                    topDepth: s.topDepthM, bottomDepth: s.bottomDepthM, thickness: s.thicknessM, color }
            }),
        }))
        sourceVersion.value = holes[0]?.modelVersionId !== versionId ? holes[0]?.modelVersionId : undefined
        list.value = rows
        return rows
    }
    return { list, sourceVersion, currentDetail, loading, fetchDetail, snapshot }
})
