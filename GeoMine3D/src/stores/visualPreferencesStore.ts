import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { ApiError, isAbortError } from '@/api/errors'
import { getWorkContext } from '@/api/workContext'
import {
    DEFAULT_ANIMATION,
    DEFAULT_OPACITY_RULE,
    DEFAULT_SCALAR_LEGEND,
    DEFAULT_SCALAR_RULE,
    DEFAULT_SCENE_LABELS,
    DEFAULT_VIEWPORT,
    DEFAULT_VISUAL_PREFERENCES,
    getMyVisualPreferences,
    normalizeVisualPreferences,
    saveMyVisualPreferences,
    type VisualPreferences, type Kind, type VisualStyle, type Representation,
    type ScalarRule, type OpacityRule, type SceneLabelsSettings, type ScalarLegendSettings,
    type ViewportSettings, type AnimationSettings,
} from '@/api/visualPreferences'
import { useSceneStore } from '@/stores/sceneStore'

/**
 * 统一设置模态框、模型检查器与一键组合共用的个人配置。
 *
 * - 打开工作台时按“当前项目 + 版本 + 认证账号”读取 Java 个人配置并应用到场景；
 * - 模态框内的修改立即预览（Z 缩放、悬停标签、背景、网格）；
 * - 显式保存时带 revision 提交，409 冲突进入 `conflict` 状态，提示重新加载；
 * - 切项目/版本时清空本地草稿并重新读取新版本配置。
 *
 * representation 只保存类别默认、显式的对象差异与一键组合。
 */
export const useVisualPreferencesStore = defineStore('visualPreferences', () => {
    const sceneStore = useSceneStore()

    const preferences = ref<VisualPreferences>(normalizeVisualPreferences())
    const savedPreferences = ref<VisualPreferences>(normalizeVisualPreferences())
    const revision = ref(0)
    const updatedAt = ref<string | null>(null)
    const loading = ref(false)
    const saving = ref(false)
    const error = ref<string | null>(null)
    /** 并发冲突：其他窗口先保存，当前草稿基于过期 revision。 */
    const conflict = ref(false)

    const hasUnsavedChanges = computed(() =>
        JSON.stringify(preferences.value) !== JSON.stringify(savedPreferences.value))

    let loadedKey = ''
    let loadSeq = 0
    let controller: AbortController | null = null

    /** 把当前草稿应用到三维场景（纯显示，不触发网络）。 */
    function applyToScene(value: VisualPreferences = preferences.value) {
        sceneStore.setVerticalScale(value.displayZScale)
        sceneStore.setHoverLabelEnabled(value.hoverLabel.enabled)
        sceneStore.setHoverLabelContent(value.hoverLabel.content)
        sceneStore.setGridVisible(value.grid.enabled)
        sceneStore.setBackgroundEnabled(value.background.enabled)
        sceneStore.setSceneBackground(value.background.color)
    }

    function resetLocal() {
        const defaults = normalizeVisualPreferences(DEFAULT_VISUAL_PREFERENCES)
        preferences.value = defaults
        savedPreferences.value = normalizeVisualPreferences(DEFAULT_VISUAL_PREFERENCES)
        revision.value = 0
        updatedAt.value = null
        error.value = null
        conflict.value = false
        loading.value = false
        saving.value = false
        loadedKey = ''
    }

    /**
     * 读取当前上下文的个人设置并应用。
     * 非 Java 上下文（local 演示）只使用本地默认值，不发请求。
     */
    async function loadForContext(force = false): Promise<boolean> {
        const context = getWorkContext()
        if (context.source !== 'java' || !context.projectId || !context.versionId) {
            // 夹具/local 演示没有 Java 个人配置：只重置草稿，不改写场景当前显示状态
            // （书签/fixture 基线可能已经设置了竖向倍率，不能被默认值覆盖）。
            resetLocal()
            return false
        }
        const key = `${context.projectId}:${context.versionId}`
        if (!force && key === loadedKey) return true

        const seq = ++loadSeq
        controller?.abort()
        const current = new AbortController()
        controller = current
        loading.value = true
        saving.value = false
        error.value = null
        conflict.value = false
        try {
            const envelope = await getMyVisualPreferences(current.signal)
            if (current.signal.aborted || seq !== loadSeq) return false
            preferences.value = normalizeVisualPreferences(envelope.preferences)
            savedPreferences.value = normalizeVisualPreferences(envelope.preferences)
            revision.value = Number(envelope.revision) || 0
            updatedAt.value = envelope.updatedAt
            loadedKey = key
            applyToScene()
            return true
        } catch (err) {
            if (isAbortError(err) || seq !== loadSeq) return false
            error.value = err instanceof Error ? err.message : String(err)
            conflict.value = err instanceof ApiError && (err.status === 409 || err.code === 'REVISION_CONFLICT')
            // 读取失败时回落到本地默认值，避免把上一版本的设置带进新上下文。
            preferences.value = normalizeVisualPreferences(DEFAULT_VISUAL_PREFERENCES)
            savedPreferences.value = normalizeVisualPreferences(DEFAULT_VISUAL_PREFERENCES)
            revision.value = 0
            applyToScene()
            return false
        } finally {
            if (seq === loadSeq) loading.value = false
        }
    }

    /** 模态框修改：立即预览并保留未保存草稿。 */
    function update(patch: Partial<VisualPreferences>) {
        const current = preferences.value
        preferences.value = normalizeVisualPreferences({
            ...current,
            ...patch,
            hoverLabel: { ...current.hoverLabel, ...(patch.hoverLabel ?? {}) },
            background: { ...current.background, ...(patch.background ?? {}) },
            grid: { ...current.grid, ...(patch.grid ?? {}) },
            viewport: { ...(current.viewport ?? DEFAULT_VIEWPORT), ...(patch.viewport ?? {}) },
            animation: { ...(current.animation ?? DEFAULT_ANIMATION), ...(patch.animation ?? {}) },
        })
        applyToScene()
    }

    /** 对象键以 `<kind>:` 归组，如 stratum:L01、workingFace:working_faces。 */
    function keyInKind(key: string, kind: Kind) {
        return key.startsWith(`${kind}:`)
    }

    /**
     * 全局/类别作用域操作后，清除该类别对象覆盖中的对应字段。
     * fields 为 null 表示删除整条对象覆盖（重置类别）。
     */
    function clearObjectOverrides(
        sources: Record<string, Partial<VisualStyle>> | undefined,
        kind: Kind,
        fields: string[] | null,
    ): Record<string, Partial<VisualStyle>> {
        const next: Record<string, Partial<VisualStyle>> = {}
        for (const [key, style] of Object.entries(sources ?? {})) {
            if (!style || !keyInKind(key, kind)) {
                next[key] = style
                continue
            }
            if (fields === null) continue
            const rest = { ...style }
            for (const field of fields) Reflect.deleteProperty(rest, field)
            if (Object.keys(rest).length) next[key] = rest
        }
        return next
    }

    // 对象只记录修改过的字段，未改字段随类别默认值变化。
    function changeStyle(kind: Kind, key: string | undefined, patch?: Partial<VisualStyle>) {
        const config = preferences.value.representation
        // 对象作用域：仅合并该对象的差异字段；重置时删除该对象覆盖。
        if (key) {
            const objects: Record<string, Partial<VisualStyle>> = { ...config.objects }
            if (patch) {
                const merged = JSON.parse(JSON.stringify({ ...objects[key], ...patch })) as Partial<VisualStyle>
                if (Object.keys(merged).length) objects[key] = merged
                else delete objects[key]
            } else delete objects[key]
            setRepresentation({ ...config, objects })
            return
        }
        // 全局/类别作用域（界面「类别默认」/组操作）：写入类别默认，并清除该类别
        // 对象覆盖里的同名字段，保证所有对象立即采用新的全局值、不留旧 override。
        const categories: Representation['categories'] = { ...(config.categories ?? {}) }
        let objects: Record<string, Partial<VisualStyle>> = config.objects ?? {}
        if (patch) {
            const fields = Object.keys(patch)
            const merged = JSON.parse(JSON.stringify({ ...(categories[kind] ?? {}), ...patch })) as Partial<VisualStyle>
            if (Object.keys(merged).length) categories[kind] = merged
            else delete categories[kind]
            objects = clearObjectOverrides(objects, kind, fields)
        } else {
            delete categories[kind]
            objects = clearObjectOverrides(objects, kind, null)
        }
        const next: Representation = { ...config }
        if (Object.keys(categories).length) next.categories = categories
        else delete next.categories
        if (Object.keys(objects).length) next.objects = objects
        else delete next.objects
        setRepresentation(next)
    }

    function setRepresentation(config: Representation) {
        preferences.value.representation = JSON.parse(JSON.stringify(config))
    }

    // ==================== P5-3a：标量着色 / 透明度 / 标签 / 图例 ====================

    /** 只保留其他类别的对象覆盖；类别作用域（针对全部地层）操作时用于清空单层覆盖。 */
    function withoutKind<T>(sources: Record<string, T> | undefined, kind: Kind): Record<string, T> {
        const next: Record<string, T> = {}
        for (const [key, value] of Object.entries(sources ?? {})) {
            if (!keyInKind(key, kind)) next[key] = value
        }
        return next
    }

    /** 修改着色规则：target 为 null 时改类别默认（针对全部地层，清除单层覆盖），否则改对象覆盖。 */
    function updateScalarRule(target: string | null, patch: Partial<ScalarRule>) {
        const current = preferences.value.scalarColoring ?? {
            category: { ...DEFAULT_SCALAR_RULE }, objects: {},
        }
        const config = JSON.parse(JSON.stringify(current))
        if (target) config.objects[target] = { ...(config.objects[target] ?? {}), ...patch }
        else {
            config.category = { ...config.category, ...patch }
            config.objects = withoutKind(config.objects, 'stratum')
        }
        preferences.value = normalizeVisualPreferences({ ...preferences.value, scalarColoring: config })
    }

    /** 删除对象覆盖；类别默认重置时一并清除全部地层对象覆盖，避免单层残留。 */
    function resetScalarRule(target: string | null) {
        const current = preferences.value.scalarColoring ?? { category: { ...DEFAULT_SCALAR_RULE }, objects: {} }
        const config = JSON.parse(JSON.stringify(current))
        if (target) delete config.objects[target]
        else {
            config.category = { ...DEFAULT_SCALAR_RULE }
            config.objects = withoutKind(config.objects, 'stratum')
        }
        preferences.value = normalizeVisualPreferences({ ...preferences.value, scalarColoring: config })
    }

    /** 修改透明度映射：target 为 null 时改类别默认（针对全部地层，清除单层覆盖），否则改对象覆盖。 */
    function updateOpacityRule(target: string | null, patch: Partial<OpacityRule>) {
        const current = preferences.value.opacityMapping ?? {
            category: { ...DEFAULT_OPACITY_RULE }, objects: {},
        }
        const config = JSON.parse(JSON.stringify(current))
        if (target) config.objects[target] = { ...(config.objects[target] ?? {}), ...patch }
        else {
            config.category = { ...config.category, ...patch }
            config.objects = withoutKind(config.objects, 'stratum')
        }
        preferences.value = normalizeVisualPreferences({ ...preferences.value, opacityMapping: config })
    }

    function resetOpacityRule(target: string | null) {
        const current = preferences.value.opacityMapping ?? { category: { ...DEFAULT_OPACITY_RULE }, objects: {} }
        const config = JSON.parse(JSON.stringify(current))
        if (target) delete config.objects[target]
        else {
            config.category = { ...DEFAULT_OPACITY_RULE }
            config.objects = withoutKind(config.objects, 'stratum')
        }
        preferences.value = normalizeVisualPreferences({ ...preferences.value, opacityMapping: config })
    }

    function updateLabels(patch: Partial<SceneLabelsSettings>) {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value,
            labels: { ...(preferences.value.labels ?? DEFAULT_SCENE_LABELS), ...patch },
        })
    }

    function resetLabels() {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value, labels: { ...DEFAULT_SCENE_LABELS },
        })
    }

    function updateLegend(patch: Partial<ScalarLegendSettings>) {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value,
            scalarLegend: { ...(preferences.value.scalarLegend ?? DEFAULT_SCALAR_LEGEND), ...patch },
        })
    }

    function resetLegend() {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value, scalarLegend: { ...DEFAULT_SCALAR_LEGEND },
        })
    }

    // ==================== P5-3b：视图/投影/叠加开关与动画 ====================

    function updateViewport(patch: Partial<ViewportSettings>) {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value,
            viewport: { ...(preferences.value.viewport ?? DEFAULT_VIEWPORT), ...patch },
        })
    }

    function resetViewport() {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value, viewport: { ...DEFAULT_VIEWPORT },
        })
    }

    function updateAnimation(patch: Partial<AnimationSettings>) {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value,
            animation: { ...(preferences.value.animation ?? DEFAULT_ANIMATION), ...patch },
        })
    }

    function resetAnimation() {
        preferences.value = normalizeVisualPreferences({
            ...preferences.value, animation: { ...DEFAULT_ANIMATION },
        })
    }

    /** 放弃未保存修改，恢复上一次成功读取/保存的值。 */
    function revertToSaved() {
        preferences.value = normalizeVisualPreferences(savedPreferences.value)
        conflict.value = false
        error.value = null
        applyToScene()
    }

    /**
     * 显式保存。返回是否成功；409 冲突时置 `conflict=true`，界面提示“重新加载”。
     */
    async function save(): Promise<boolean> {
        const context = getWorkContext()
        if (context.source !== 'java' || !context.projectId || !context.versionId) {
            error.value = '当前不是 Java 项目/版本上下文，个人设置无法保存'
            return false
        }
        if (saving.value || loading.value) return false
        const seq = loadSeq
        const draft = JSON.stringify(preferences.value)
        saving.value = true
        error.value = null
        try {
            const envelope = await saveMyVisualPreferences(preferences.value, revision.value, controller?.signal)
            if (seq !== loadSeq) return false
            if (draft === JSON.stringify(preferences.value)) preferences.value = normalizeVisualPreferences(envelope.preferences)
            savedPreferences.value = normalizeVisualPreferences(envelope.preferences)
            revision.value = Number(envelope.revision) || revision.value
            updatedAt.value = envelope.updatedAt
            loadedKey = `${context.projectId}:${context.versionId}`
            conflict.value = false
            applyToScene()
            return true
        } catch (err) {
            if (seq !== loadSeq) return false
            const isConflict = err instanceof ApiError && (err.status === 409 || err.code === 'REVISION_CONFLICT')
            conflict.value = isConflict
            error.value = isConflict
                ? '设置已在其他窗口更新，请重新加载后再保存'
                : (err instanceof Error ? err.message : String(err))
            return false
        } finally {
            if (seq === loadSeq) saving.value = false
        }
    }

    /** 冲突后重新加载服务端最新值。 */
    async function reload() {
        return loadForContext(true)
    }

    /** 切项目/版本时由页面调用：中止在途读取并清空草稿。 */
    function resetSession() {
        loadSeq += 1
        controller?.abort()
        controller = null
        resetLocal()
    }

    return {
        preferences, changeStyle, setRepresentation,
        updateScalarRule, resetScalarRule,
        updateOpacityRule, resetOpacityRule,
        updateLabels, resetLabels, updateLegend, resetLegend,
        updateViewport, resetViewport, updateAnimation, resetAnimation,
        savedPreferences,
        revision,
        updatedAt,
        loading,
        saving,
        error,
        conflict,
        hasUnsavedChanges,
        loadForContext,
        update,
        revertToSaved,
        save,
        reload,
        applyToScene,
        resetSession,
    }
})
