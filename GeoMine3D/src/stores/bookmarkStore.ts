import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
    createBookmarkAdapter,
    getLastBookmarkId,
    loadViewStateSidecar,
    removeViewStateSidecar,
    saveLocalViewState,
    saveViewStateSidecar,
    setLastBookmarkId,
    type Bookmark,
    type BookmarkAdapter,
    type BookmarkStorageMode,
    type BookmarkViewState,
    type BookmarkWrite,
} from '@/api/bookmarks'
import { useWorkContextStore } from '@/stores/workContextStore'

/** 保存时的完整捕获：契约字段 + 本地扩展视图状态 */
export interface BookmarkCapture extends BookmarkWrite {
    viewState: BookmarkViewState
}

/**
 * 视图桥：把“怎么读当前视图 / 怎么把书签写回场景”交给 SceneCanvas。
 * 书签 store 只负责契约、持久化与状态机，不直接碰 Three.js。
 */
export interface BookmarkViewBridge {
    capture: () => BookmarkCapture | null
    restore: (bookmark: Bookmark, viewState: BookmarkViewState | null) => Promise<void> | void
}

/**
 * 剖面书签会话（F3 / W6-01 前端侧）。
 *
 * - 存储：java 模式走 W6-01 CRUD（BREAKDOWN §2.2 P0-6）；fixture/local 演示
 *   走 localStorage 适配器，两者共用同一份 BookmarkWrite 契约。
 * - 恢复：书签的相机位姿是工程坐标，SceneCanvas 负责换算回 Three.js 世界坐标；
 *   剖面对象之外的图层开关放在 viewState 旁路里，不污染 Java 请求体。
 * - 重开项目：每个项目记录最后一个成功恢复的书签 ID（localStorage），
 *   工作区重新挂载后自动恢复同一视图。
 */
export const useBookmarkStore = defineStore('bookmark', () => {
    const workContext = useWorkContextStore()
    const projectId = ref('')
    const mode = ref<BookmarkStorageMode>('local')
    const list = ref<Bookmark[]>([])
    const loading = ref(false)
    const saving = ref(false)
    const error = ref<string | null>(null)
    const name = ref('')

    /** 最近保存/恢复的书签 ID（面板高亮与自动化断言用） */
    const lastSavedId = ref<string | null>(null)
    const lastRestoredId = ref<string | null>(null)
    /** 重开项目自动恢复的结果 */
    const autoRestoredId = ref<string | null>(null)
    const autoRestoreError = ref<string | null>(null)
    /** 手动恢复跨版本书签时的说明（不阻断恢复，只提示结果固定在书签版本） */
    const versionNotice = ref<string | null>(null)

    let adapter: BookmarkAdapter | null = null
    let bridge: BookmarkViewBridge | null = null
    let pendingRestoreId: string | null = null
    let autoRestoreTask: Promise<void> | null = null
    // 初始化代次：切项目/切版本后，旧适配器的异步列表结果不能覆盖新上下文
    let initSeq = 0

    const storageLabel = computed(() => (mode.value === 'java' ? 'Java W6 书签接口' : '本机存储（演示）'))
    const activeBookmark = computed(() =>
        list.value.find(item => item.id === (lastRestoredId.value ?? lastSavedId.value)) ?? null)
    /** 书签面板显示的当前上下文版本（Java 才有值） */
    const contextVersionId = computed(() => (workContext.isJava ? workContext.versionId : null))
    /** 版本短标签（v7）；用于面板标题，避免把版本 ID 当成版本号 */
    const contextVersionLabel = computed(() => (workContext.isJava ? workContext.versionNoLabel : ''))
    /** 判断书签是否属于当前版本（fixture 恒 true） */
    function belongsToCurrentVersion(bookmark: Bookmark) {
        return workContext.matchesVersion(bookmark.modelVersionId)
    }

    /** 打开工作区时初始化：选适配器、拉列表、安排自动恢复 */
    async function initForProject(routeProjectId: string) {
        const seq = ++initSeq
        projectId.value = routeProjectId
        // U02：Java 模式由工作上下文决定；/workspace/local 的 Java 演示仍用本机存储
        mode.value =
            workContext.isJava && routeProjectId !== 'local' && Boolean(workContext.projectId)
                ? 'java'
                : 'local'
        error.value = null
        try {
            adapter = createBookmarkAdapter(routeProjectId, mode.value)
        } catch (err) {
            adapter = null
            error.value = err instanceof Error ? err.message : String(err)
            return
        }
        await refresh()
        if (seq !== initSeq) return
        // local 演示不自动恢复：同一台机器上的多组演示/验证脚本会互相干扰。
        if (routeProjectId !== 'local') {
            pendingRestoreId = getLastBookmarkId(routeProjectId)
            void tryAutoRestore()
        }
    }

    /** SceneCanvas 场景就绪后注册视图桥；若已有待恢复书签则立即执行 */
    function attachViewBridge(next: BookmarkViewBridge) {
        bridge = next
        void tryAutoRestore()
    }

    function detachViewBridge() {
        bridge = null
    }

    async function refresh() {
        if (!adapter) return
        const seq = initSeq
        loading.value = true
        error.value = null
        try {
            const next = await adapter.list()
            // 拉取期间切了项目：旧列表直接丢弃
            if (seq !== initSeq) return
            list.value = next
        } catch (err) {
            if (seq !== initSeq) return
            error.value = err instanceof Error ? err.message : String(err)
        } finally {
            if (seq === initSeq) loading.value = false
        }
    }

    /** 保存当前视图：同名书签覆盖，否则新建 */
    async function saveCurrent(inputName?: string) {
        if (!adapter || !bridge) {
            error.value = '场景尚未就绪，无法保存书签'
            return null
        }
        const capture = bridge.capture()
        if (!capture) {
            error.value = '当前没有可保存的剖面视图（请先启用剖面填充）'
            return null
        }
        const finalName = (inputName ?? name.value).trim() || `剖面书签 ${list.value.length + 1}`
        const write: BookmarkWrite = { ...capture, name: finalName }
        saving.value = true
        error.value = null
        try {
            const existing = list.value.find(item => item.name === finalName)
            const saved = existing
                ? await adapter.update(existing.id, write)
                : await adapter.create(write)
            // viewState 旁路：Java 契约没有该字段；本地模式下同时写进书签本体
            saveViewStateSidecar(projectId.value, saved.id, capture.viewState)
            if (adapter.mode === 'local') {
                saveLocalViewState(projectId.value, saved.id, capture.viewState)
            }
            lastSavedId.value = saved.id
            // 保存即视为“本项目当前视图”：下次打开项目自动恢复到这份书签
            setLastBookmarkIdSafe(projectId.value, saved.id)
            name.value = ''
            await refresh()
            return saved
        } catch (err) {
            error.value = err instanceof Error ? err.message : String(err)
            return null
        } finally {
            saving.value = false
        }
    }

    /** 恢复书签：端点、保留侧、倍率、相机、图层状态 */
    async function restoreById(id: string) {
        if (!adapter || !bridge) {
            error.value = '场景尚未就绪，无法恢复书签'
            return false
        }
        loading.value = true
        error.value = null
        versionNotice.value = null
        try {
            const bookmark = list.value.find(item => item.id === id) ?? await adapter.get(id)
            const sidecar = loadViewStateSidecar(projectId.value, bookmark.id)
            const viewState = bookmark.viewState ?? sidecar
            await bridge.restore(bookmark, viewState)
            lastRestoredId.value = bookmark.id
            setLastBookmarkIdSafe(projectId.value, bookmark.id)
            // 跨版本书签按书签自身版本固定分析结果（SceneCanvas 会写 pinnedModelVersionId）；
            // 这里给出说明，避免用户以为当前顶栏版本已经切换。
            if (!belongsToCurrentVersion(bookmark)) {
                versionNotice.value = `该书签保存于版本 ${bookmark.modelVersionId}，已按书签版本固定分析结果；如需当前版本请用顶栏版本选择器。`
            }
            return true
        } catch (err) {
            error.value = err instanceof Error ? err.message : String(err)
            return false
        } finally {
            loading.value = false
        }
    }

    /** 删除书签（连同本地 viewState 旁路） */
    async function removeById(id: string) {
        if (!adapter) return
        error.value = null
        try {
            await adapter.remove(id)
            removeViewStateSidecar(projectId.value, id)
            if (lastSavedId.value === id) lastSavedId.value = null
            if (lastRestoredId.value === id) lastRestoredId.value = null
            if (getLastBookmarkId(projectId.value) === id) setLastBookmarkIdSafe(projectId.value, null)
            await refresh()
        } catch (err) {
            error.value = err instanceof Error ? err.message : String(err)
        }
    }

    /** 重开项目自动恢复（只执行一次，失败记录原因但不打断页面） */
    function tryAutoRestore() {
        if (autoRestoreTask || !bridge || !pendingRestoreId || !adapter) return
        const id = pendingRestoreId
        pendingRestoreId = null
        autoRestoreTask = (async () => {
            const seq = initSeq
            try {
                const bookmark = list.value.find(item => item.id === id) ?? await adapter!.get(id)
                if (seq !== initSeq) return
                // 自动恢复只恢复“当前上下文版本”的书签；跨版本静默套用会造成
                // 顶栏版本与剖面结果对不上，这里明确提示而不是硬恢复。
                if (!belongsToCurrentVersion(bookmark)) {
                    autoRestoreError.value = `书签「${bookmark.name}」保存于版本 ${bookmark.modelVersionId}，与当前版本不一致，已跳过自动恢复`
                    return
                }
                const viewState = bookmark.viewState ?? loadViewStateSidecar(projectId.value, bookmark.id)
                await bridge!.restore(bookmark, viewState)
                if (seq !== initSeq) return
                lastRestoredId.value = bookmark.id
                autoRestoredId.value = bookmark.id
                autoRestoreError.value = null
            } catch (err) {
                if (seq !== initSeq) return
                autoRestoreError.value = err instanceof Error ? err.message : String(err)
            }
        })()
    }

    /** 离开工作区：清空会话，但保留 localStorage 里的书签与“最后视图”指针 */
    function resetSession() {
        // 让仍在途的列表/适配器回调失效
        initSeq += 1
        list.value = []
        loading.value = false
        saving.value = false
        error.value = null
        projectId.value = ''
        lastSavedId.value = null
        lastRestoredId.value = null
        autoRestoredId.value = null
        autoRestoreError.value = null
        versionNotice.value = null
        pendingRestoreId = null
        autoRestoreTask = null
        adapter = null
        bridge = null
    }

    return {
        projectId,
        mode,
        list,
        loading,
        saving,
        error,
        name,
        lastSavedId,
        lastRestoredId,
        autoRestoredId,
        autoRestoreError,
        versionNotice,
        storageLabel,
        activeBookmark,
        contextVersionId,
        contextVersionLabel,
        belongsToCurrentVersion,
        initForProject,
        attachViewBridge,
        detachViewBridge,
        refresh,
        saveCurrent,
        restoreById,
        removeById,
        resetSession,
    }
})

/** 局部小工具：避免每次调用都写 try/catch */
function setLastBookmarkIdSafe(projectId: string, id: string | null) {
    setLastBookmarkId(projectId, id)
}
