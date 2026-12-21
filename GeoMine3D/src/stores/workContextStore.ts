/**
 * 工作上下文 Pinia 门面（二期 U02）。
 *
 * 职责：
 * 1. 从路由（projectId + ?source + ?version）推导 `source + projectId + versionId`；
 * 2. Java 模式加载项目、版本列表与当前版本；无 ?version 时解析 activeVersionId；
 * 3. 上下文变化时把 `ready` 置 false，让工作台先卸载三维/图表，再按新上下文重挂，
 *    从根上避免旧 Three.js / ECharts 资源与旧分析结果残留；
 * 4. 把 401/403/404/网络错误翻译成统一的界面状态。
 *
 * 注意：API 层不 import 本 store，而是读 `api/workContext` 的同步上下文；
 * 本 store 只负责“什么时候切换上下文”和“界面显示什么”。
 */
import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import {
    deriveWorkContext,
    getContextKey,
    getWorkContext,
    applyWorkContext,
    sourceLabel,
    type WorkContext,
    type WorkContextRouteInput,
    type WorkSource,
} from '@/api/workContext'
import {
    deleteJavaVersion,
    getJavaProject,
    getJavaProjectFresh,
    getJavaVersion,
    invalidateJavaProjectCache,
    listJavaVersions,
    publishJavaVersion,
    type JavaProjectInfo,
    type JavaPublicationView,
    type JavaVersionInfo,
} from '@/api/javaClient'
import { ApiError, describeApiError, isAbortError, type ApiErrorPresentation } from '@/api/errors'

export const useWorkContextStore = defineStore('workContext', () => {
    // 同步一份响应式上下文，供模板直接绑定；模块级上下文仍是 API 层的唯一读取点
    const context = reactive<WorkContext>({ ...getWorkContext() })

    const project = ref<JavaProjectInfo | null>(null)
    const versions = ref<JavaVersionInfo[]>([])
    const version = ref<JavaVersionInfo | null>(null)
    const activeVersionId = ref<string | null>(null)

    /** 元数据加载中（项目 + 版本列表 + 当前版本） */
    const loading = ref(false)
    /** 页面是否可以挂载三维/图表：非 Java 恒为 true；Java 在解析完成前为 false */
    const ready = ref(getWorkContext().source !== 'java')
    /** 结构化错误（401/403/404/网络等） */
    const error = ref<ApiErrorPresentation | null>(null)
    /** 有效空状态的原因（例如项目没有 READY 版本） */
    const emptyReason = ref<string | null>(null)
    /** 项目已被清理/不存在：由页面统一回演示工作台，而不是停在错误页 */
    const missingProject = ref(false)
    /**
     * 版本兼容提示（P7a）：显式深链指向已清版本/非 READY 版本时，
     * 自动回到项目活动版本并说明原因；白底出图不启用该回退。
     */
    const notice = ref<string | null>(null)

    let loadSeq = 0

    const isJava = computed(() => context.source === 'java')
    const isLocal = computed(() => context.local)
    const sourceText = computed(() => sourceLabel(context.source as WorkSource))
    const contextKey = computed(() => getContextKey(context))
    const hasVersionSelection = computed(() => isJava.value && versions.value.length > 0)
    const versionNoLabel = computed(() => {
        const current = version.value
        if (!current) return 'v—'
        return current.versionNo ? `v${current.versionNo}` : `v${current.id}`
    })
    const versionState = computed(() => version.value?.state ?? '—')
    const isActiveVersion = computed(() =>
        Boolean(version.value && activeVersionId.value && String(version.value.id) === String(activeVersionId.value)))
    const isHistoricalVersion = computed(() => Boolean(version.value && !isActiveVersion.value))
    /** 顶栏/版本条一句话摘要：v7 · READY · 活动 */
    const versionSummary = computed(() => {
        if (!isJava.value) return sourceText.value
        return [versionNoLabel.value, versionState.value, isActiveVersion.value ? '活动' : (isHistoricalVersion.value ? '历史版本' : '')]
            .filter(Boolean)
            .join(' · ')
    })
    const readyVersions = computed(() => versions.value.filter(item => item.state === 'READY'))

    /** 清空上一上下文的元数据；保留 context 本身 */
    function resetMetadata() {
        project.value = null
        versions.value = []
        version.value = null
        activeVersionId.value = null
        error.value = null
        emptyReason.value = null
        missingProject.value = false
        notice.value = null
    }

    /**
     * 应用路由上下文。
     * 返回 true 表示上下文真的变了（调用方需要清理分析会话/书签并等待重新加载）。
     */
    function applyRoute(input: WorkContextRouteInput): boolean {
        const next = deriveWorkContext(input)
        // 同一项目内的 URL 变更（例如追加 ?mode=section）不带 version 时，
        // 不能把已解析的活动版本清空再重载——那会让 SceneCanvas 重挂、工具状态丢失。
        const sameProject = Boolean(next.projectId) && next.projectId === context.projectId
        const noExplicitVersion = !String(input.version ?? '').trim()
        if (sameProject && noExplicitVersion && context.versionId) {
            next.versionId = context.versionId
        }
        const changed = getContextKey(next) !== getContextKey(context)
        const applied = applyWorkContext(next)
        Object.assign(context, next)
        if (changed || applied) {
            loadSeq += 1
            resetMetadata()
            ready.value = next.source !== 'java'
        }
        return changed || applied
    }

    /**
     * 解析路由并加载元数据。`applyRoute` 与 `load` 分开，
     * 便于组合式函数在 URL 回写后避免重复加载。
     */
    async function prepareFromRoute(input: WorkContextRouteInput): Promise<boolean> {
        const changed = applyRoute(input)
        if (!isJava.value) {
            ready.value = true
            return false
        }
        // 上下文未变且已经就绪/正在加载：URL 回写或重复导航，不重复请求
        if (!changed && (ready.value || loading.value)) return false
        await load()
        return true
    }

    /**
     * 读取项目、版本列表并确定当前版本。
     * - 项目 404：标记 missingProject，由页面回演示工作台；
     * - 显式版本已清/非 READY：默认回项目活动版本并写 notice；
     *   白底出图（requireExplicitVersion）传 `{ fallbackToActive: false }`，显式报错。
     */
    async function load(signal?: AbortSignal, options: { fallbackToActive?: boolean } = {}) {
        if (!isJava.value) {
            ready.value = true
            return
        }
        const allowFallback = options.fallbackToActive !== false
        const seq = ++loadSeq
        loading.value = true
        error.value = null
        emptyReason.value = null
        missingProject.value = false
        ready.value = false
        try {
            if (!context.projectId) {
                throw new ApiError({
                    kind: 'validation',
                    detail: 'Java 上下文缺少项目 ID：请在路由中指定项目，或配置 VITE_JAVA_PROJECT_ID',
                })
            }
            const [projectInfo, versionList] = await Promise.all([
                getJavaProject(context.projectId, signal),
                listJavaVersions(context.projectId, signal),
            ])
            if (seq !== loadSeq) return
            project.value = projectInfo
            versions.value = versionList
            activeVersionId.value = projectInfo.activeVersionId ? String(projectInfo.activeVersionId) : null

            const requestedVersionId = context.versionId
            let targetVersionId = requestedVersionId
            if (!targetVersionId) {
                targetVersionId = activeVersionId.value
                // 无指定版本时解析活动版本；同步模块级上下文，API 层后续请求即使用该版本
                if (targetVersionId) commitVersion(targetVersionId)
            }
            if (!targetVersionId) {
                version.value = null
                emptyReason.value = '该项目还没有已发布（READY）版本，无法进入分析或出图。'
                return
            }

            const findVersion = (versionId: string) =>
                versionList.find(item => String(item.id) === String(versionId))
            let current = findVersion(targetVersionId)
            if (!current) {
                try {
                    current = await getJavaVersion(targetVersionId, signal, context.projectId)
                } catch (err) {
                    if (!allowFallback || isAbortError(err)) throw err
                    const fallback = activeVersionId.value ? findVersion(activeVersionId.value) : undefined
                    if (!fallback || String(fallback.id) === String(targetVersionId) || fallback.state !== 'READY') throw err
                    if (seq !== loadSeq) return
                    notice.value = `版本 ${requestedVersionId ?? targetVersionId} 已不可用，已回到活动版本 ${fallback.versionNo ? `v${fallback.versionNo}` : fallback.id}`
                    commitVersion(String(fallback.id))
                    current = fallback
                }
            }
            if (!current) {
                throw new ApiError({ kind: 'not-found', detail: `版本 ${targetVersionId} 不存在` })
            }
            if (seq !== loadSeq) return
            // 显式版本存在但不是 READY（例如已清/归档）：回活动 READY 版本并提示。
            if (current.state !== 'READY' && allowFallback && requestedVersionId
                && activeVersionId.value && String(activeVersionId.value) !== String(current.id)) {
                const fallback = findVersion(activeVersionId.value)
                if (fallback && fallback.state === 'READY') {
                    notice.value = `版本 ${requestedVersionId} 状态为 ${current.state}，已回到活动版本 ${fallback.versionNo ? `v${fallback.versionNo}` : fallback.id}`
                    commitVersion(String(fallback.id))
                    current = fallback
                }
            }
            version.value = current
            if (current.state !== 'READY') {
                error.value = describeApiError(new ApiError({
                    kind: 'conflict',
                    detail: `版本 ${current.id} 状态为 ${current.state}，分析接口只接受 READY 版本`,
                }))
            }
        } catch (err) {
            if (seq !== loadSeq || isAbortError(err)) return
            const presentation = describeApiError(err)
            version.value = null
            if (presentation.kind === 'not-found' && allowFallback) {
                // 项目已被清理或地址写错：工作台回演示工作台（不显示红色错误页）。
                missingProject.value = true
            } else {
                // 白底出图等显式版本场景：保留 404 结构化错误，不静默跳转。
                error.value = presentation
            }
        } finally {
            if (seq === loadSeq) {
                loading.value = false
                ready.value = true
            }
        }
    }

    /**
     * 内部提交版本：只更新上下文与模块级取消信号，不触发新的 load。
     * 用于“无 ?version 时解析活动版本”这一步，避免递归加载。
     */
    function commitVersion(versionId: string | null) {
        context.versionId = versionId ? String(versionId) : null
        applyWorkContext({ ...context })
    }

    /**
     * 用户切换版本（版本选择器）。
     * 先让页面进入未就绪态（卸载旧三维/图表），再按新版本加载。
     * URL 回写由调用方（版本选择器组件）负责，便于保持其它 query 参数。
     */
    async function selectVersion(versionId: string | null) {
        if (!isJava.value) return
        const next = versionId ? String(versionId) : null
        if (next === context.versionId && ready.value) return
        commitVersion(next)
        loadSeq += 1
        resetMetadata()
        await load()
    }

    /** 回到项目活动版本（版本选择器底部动作） */
    async function selectActiveVersion() {
        if (!activeVersionId.value) return
        await selectVersion(activeVersionId.value)
    }

    /**
     * 使项目/版本缓存失效并重新读取项目与版本列表（导入、设为活动、删除版本后调用）。
     * 不重置 ready/context：仅刷新元数据时不卸载工作台；若当前版本已不存在则清空 version，
     * 由调用方决定是否回退到活动版本。
     */
    async function refreshMetadata(): Promise<{ project: JavaProjectInfo | null; versions: JavaVersionInfo[] }> {
        if (!isJava.value || !context.projectId) {
            return { project: project.value, versions: versions.value }
        }
        const projectId = context.projectId
        invalidateJavaProjectCache(projectId)
        const [projectInfo, versionList] = await Promise.all([
            getJavaProject(projectId),
            listJavaVersions(projectId),
        ])
        project.value = projectInfo
        versions.value = versionList
        activeVersionId.value = projectInfo.activeVersionId ? String(projectInfo.activeVersionId) : null
        if (context.versionId) {
            const current = versionList.find(item => String(item.id) === String(context.versionId))
            version.value = current ?? null
        }
        return { project: projectInfo, versions: versionList }
    }

    /**
     * 将指定 READY 版本设为项目活动版本：先读取最新项目 revision，再调用发布接口。
     * 成功后刷新项目/版本列表并更新 activeVersionId；当前查看的版本与 URL 不变。
     * 若目标已是活动版本（例如同内容复用且原本就活动），跳过发布直接刷新并返回 null。
     */
    async function activateVersion(versionId: string): Promise<JavaPublicationView | null> {
        if (!isJava.value || !context.projectId) {
            throw new ApiError({ kind: 'validation', detail: 'Java 上下文缺少项目 ID，无法设为活动版本' })
        }
        const projectId = context.projectId
        const fresh = await getJavaProjectFresh(projectId)
        if (fresh.activeVersionId && String(fresh.activeVersionId) === String(versionId)) {
            await refreshMetadata()
            return null
        }
        const publication = await publishJavaVersion(projectId, String(versionId), fresh.revision)
        await refreshMetadata()
        return publication
    }

    /**
     * 删除非活动历史版本。
     * 删除成功后刷新项目/版本列表；若删除的是当前查看版本，则回退到活动版本
     * （无活动版本时取最新 READY 版本）并重新加载，返回回退后的版本 ID 供调用方同步 URL。
     */
    async function deleteVersion(versionId: string): Promise<{
        deletedCurrent: boolean
        nextVersionId: string | null
    }> {
        if (!isJava.value || !context.projectId) {
            throw new ApiError({ kind: 'validation', detail: 'Java 上下文缺少项目 ID，无法删除版本' })
        }
        const projectId = context.projectId
        const target = String(versionId)
        const wasCurrent = String(context.versionId ?? '') === target
        await deleteJavaVersion(projectId, target)
        const { versions: versionList } = await refreshMetadata()
        if (!wasCurrent) {
            return { deletedCurrent: false, nextVersionId: context.versionId }
        }
        const active = activeVersionId.value
            ? versionList.find(item => String(item.id) === String(activeVersionId.value))
            : undefined
        const fallback = active ?? versionList.find(item => item.state === 'READY')
        if (fallback) {
            await selectVersion(String(fallback.id))
            return { deletedCurrent: true, nextVersionId: context.versionId }
        }
        // 理论上活动版本不可删；但项目可能尚未发布任何版本，此时没有可回退的 READY 版本
        commitVersion(null)
        version.value = null
        error.value = null
        emptyReason.value = '该项目还没有已发布（READY）版本，无法进入分析或出图。'
        ready.value = true
        return { deletedCurrent: true, nextVersionId: null }
    }

    /** 重新加载当前上下文（403/404/网络错误后的“重试”） */
    async function retry() {
        await load()
    }

    /** 版本是否与当前 Java 上下文一致（书签自动恢复前校验） */
    function matchesVersion(versionId: string | null | undefined): boolean {
        if (!isJava.value) return true
        if (!versionId) return false
        return String(versionId) === String(context.versionId ?? '')
    }

    return {
        // 状态
        context,
        source: computed(() => context.source),
        projectId: computed(() => context.projectId),
        routeProjectId: computed(() => context.routeProjectId),
        versionId: computed(() => context.versionId),
        project,
        versions,
        readyVersions,
        version,
        activeVersionId,
        loading,
        ready,
        error,
        emptyReason,
        missingProject,
        notice,
        // 展示
        isJava,
        isLocal,
        sourceText,
        contextKey,
        hasVersionSelection,
        versionNoLabel,
        versionState,
        isActiveVersion,
        isHistoricalVersion,
        versionSummary,
        // 动作
        applyRoute,
        prepareFromRoute,
        load,
        selectVersion,
        selectActiveVersion,
        refreshMetadata,
        activateVersion,
        deleteVersion,
        retry,
        matchesVersion,
    }
})
