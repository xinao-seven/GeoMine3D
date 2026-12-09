import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { fetchSectionResult, getSectionSourceInfo } from '@/api/section'
import type { SectionObject, SectionResult } from '@/types'

/**
 * 剖面填充面会话状态。
 *
 * 一份环数据（SectionResult）同时驱动三维填充面与二维剖面图：
 * 三维侧由 SceneCanvas 把 result 交给 SectionFillManager 重建网格，
 * 二维侧由 SectionProfileChart 直接画环；两侧都不再各自计算嵌套层级
 * （后端 DTO 已带 depth/role/netSign），保证“图上和三维里看到的是同一组数字”。
 */
export const useSectionStore = defineStore('section', () => {
    /** 后端（夹具或 Java W4 接口）返回的完整剖面环数据 */
    const result = ref<SectionResult | null>(null)
    const loading = ref(false)
    const loadError = ref<string | null>(null)

    /** 本次数据源信息（fixture | java + 项目/版本/端点），供面板与取证脚本读取 */
    const sourceInfo = getSectionSourceInfo()

    /** 三维填充面显示开关（关闭时释放网格，开启时按环数据重建） */
    const enabled = ref(false)

    /** 当前高亮的剖面对象编码（三维点击与二维点击双向同步） */
    const highlightedObjectCode = ref<string | null>(null)

    /** 按对象的显隐与透明度（0.05~1），key 为 objectCode */
    const objectStates = reactive<Record<string, { visible: boolean; opacity: number }>>({})

    const objects = computed<SectionObject[]>(() => result.value?.objects ?? [])

    /** 拉取环数据（幂等：已有结果或正在拉取时不重复请求） */
    async function ensureLoaded(): Promise<boolean> {
        if (result.value || loading.value) return Boolean(result.value)
        loading.value = true
        loadError.value = null
        try {
            result.value = await fetchSectionResult()
            // 初始化按对象控制项：默认全部可见、不透明
            for (const obj of result.value.objects) {
                if (!objectStates[obj.objectCode]) {
                    objectStates[obj.objectCode] = { visible: true, opacity: 1 }
                }
            }
            return true
        } catch (err) {
            loadError.value = err instanceof Error ? err.message : String(err)
            return false
        } finally {
            loading.value = false
        }
    }

    function setEnabled(value: boolean) {
        enabled.value = value
    }

    function setObjectVisible(objectCode: string, visible: boolean) {
        const state = objectStates[objectCode]
        if (state) state.visible = visible
    }

    function setObjectOpacity(objectCode: string, opacity: number) {
        const state = objectStates[objectCode]
        if (state) state.opacity = Math.min(1, Math.max(0.05, opacity))
    }

    /** 高亮切换：传同值编码重复点击即取消 */
    function setHighlighted(objectCode: string | null) {
        highlightedObjectCode.value =
            objectCode !== null && objectCode === highlightedObjectCode.value ? null : objectCode
    }

    /** 离开工作区时清空会话（三维网格由 SceneCanvas 负责释放） */
    function resetSession() {
        result.value = null
        loading.value = false
        loadError.value = null
        enabled.value = false
        highlightedObjectCode.value = null
        for (const key of Object.keys(objectStates)) delete objectStates[key]
    }

    return {
        result,
        loading,
        loadError,
        sourceInfo,
        enabled,
        highlightedObjectCode,
        objectStates,
        objects,
        ensureLoaded,
        setEnabled,
        setObjectVisible,
        setObjectOpacity,
        setHighlighted,
        resetSession,
    }
})
