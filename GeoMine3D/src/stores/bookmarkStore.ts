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
import { JAVA_PROJECT_ID } from '@/api/javaClient'
import { SECTION_DATA_SOURCE } from '@/api/section'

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

    let adapter: BookmarkAdapter | null = null
    let bridge: BookmarkViewBridge | null = null
    let pendingRestoreId: string | null = null
    let autoRestoreTask: Promise<void> | null = null

    const storageLabel = computed(() => (mode.value === 'java' ? 'Java W6 书签接口' : '本机存储（演示）'))
    const activeBookmark = computed(() =>
        list.value.find(item => item.id === (lastRestoredId.value ?? lastSavedId.value)) ?? null)

    /** 打开工作区时初始化：选适配器、拉列表、安排自动恢复 */
    async function initForProject(routeProjectId: string) {
        projectId.value = routeProjectId
        mode.value =
            SECTION_DATA_SOURCE === 'java' && routeProjectId !== 'local' && Boolean(JAVA_PROJECT_ID)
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
        loading.value = true
        error.value = null
        try {
            list.value = await adapter.list()
        } catch (err) {
            error.value = err instanceof Error ? err.message : String(err)
        } finally {
            loading.value = false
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
        try {
            const bookmark = list.value.find(item => item.id === id) ?? await adapter.get(id)
            const sidecar = loadViewStateSidecar(projectId.value, bookmark.id)
            const viewState = bookmark.viewState ?? sidecar
            await bridge.restore(bookmark, viewState)
            lastRestoredId.value = bookmark.id
            setLastBookmarkIdSafe(projectId.value, bookmark.id)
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
            try {
                const bookmark = list.value.find(item => item.id === id) ?? await adapter!.get(id)
                const viewState = bookmark.viewState ?? loadViewStateSidecar(projectId.value, bookmark.id)
                await bridge!.restore(bookmark, viewState)
                lastRestoredId.value = bookmark.id
                autoRestoredId.value = bookmark.id
                autoRestoreError.value = null
            } catch (err) {
                autoRestoreError.value = err instanceof Error ? err.message : String(err)
            }
        })()
    }

    /** 离开工作区：清空会话，但保留 localStorage 里的书签与“最后视图”指针 */
    function resetSession() {
        list.value = []
        loading.value = false
        saving.value = false
        error.value = null
        projectId.value = ''
        lastSavedId.value = null
        lastRestoredId.value = null
        autoRestoredId.value = null
        autoRestoreError.value = null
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
        storageLabel,
        activeBookmark,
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
