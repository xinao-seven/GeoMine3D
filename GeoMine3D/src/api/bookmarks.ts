import type { SectionPoint2 } from '@/types'
import { javaRequest, requireJavaProjectId } from './javaClient'
import { getWorkContext } from './workContext'

/**
 * 剖面书签契约（BREAKDOWN §2.2 P0-6 / §2.3 BookmarkWrite）。
 *
 * 与 Java 后端的字段保持一一对应：
 * - 端点 `a/b` 是项目 CRS 真实坐标，`retainedSide` 随 A→B 方向定义；
 * - `displayZScale` 只表示显示倍率，不参与几何运算；
 * - 相机位置/观察点保存为**工程坐标**（不是 Three.js 世界坐标），
 *   前端在保存/恢复时用 coordinateTransform 做双向换算；
 * - `layerStates` 按剖面对象编码保存显隐与不透明度。
 *
 * 本地演示扩展：`viewState` 记录剖面对象之外的场景图层开关（地层/钻孔/井巷）、
 * 整体透明度与边缘线等。它**不会**发给 Java（避免违反后端 objectCode 校验），
 * 只在 localStorage 书签里保留；接 Java 后端时这些字段由前端本地旁路保存。
 */

export interface BookmarkPoint3 {
    x: number
    y: number
    z: number
}

export interface BookmarkCamera {
    positionM: BookmarkPoint3
    targetM: BookmarkPoint3
    up: { x: number; y: number; z: number }
    zoom: number
}

export interface BookmarkLayerState {
    objectCode: string
    visible: boolean
    opacity: number
}

/** 书签写请求体（与 BREAKDOWN §2.3 一致） */
export interface BookmarkWrite {
    modelVersionId: string
    name: string
    a: SectionPoint2
    b: SectionPoint2
    corridorHalfWidthM: number
    retainedSide: 'LEFT' | 'RIGHT'
    displayZScale: number
    camera: BookmarkCamera
    layerStates: BookmarkLayerState[]
}

/** 本地扩展：剖面对象之外、仅前端可恢复的视图状态 */
export interface BookmarkViewState {
    layerVisible: Record<string, boolean>
    groupOpacity: Record<string, number>
    showEdges: boolean
    sectionEnabled: boolean
}

/** 书签实体（读响应：契约字段 + 服务端元信息 + 本地扩展） */
export interface Bookmark extends BookmarkWrite {
    id: string
    ownerId: string
    updatedAt: string
    viewState?: BookmarkViewState
}

export type BookmarkStorageMode = 'java' | 'local'

/** 书签存储适配器：Java CRUD 与本地 localStorage 实现同一接口 */
export interface BookmarkAdapter {
    mode: BookmarkStorageMode
    list(): Promise<Bookmark[]>
    get(id: string): Promise<Bookmark>
    create(write: BookmarkWrite): Promise<Bookmark>
    update(id: string, write: BookmarkWrite): Promise<Bookmark>
    remove(id: string): Promise<void>
}

/** 只保留契约字段，防止本地扩展泄漏到 Java 请求体 */
export function toWireBookmark(write: BookmarkWrite): BookmarkWrite {
    return {
        modelVersionId: write.modelVersionId,
        name: write.name,
        a: { x: write.a.x, y: write.a.y },
        b: { x: write.b.x, y: write.b.y },
        corridorHalfWidthM: write.corridorHalfWidthM,
        retainedSide: write.retainedSide,
        displayZScale: write.displayZScale,
        camera: {
            positionM: { ...write.camera.positionM },
            targetM: { ...write.camera.targetM },
            up: { ...write.camera.up },
            zoom: write.camera.zoom,
        },
        layerStates: write.layerStates.map(item => ({ ...item })),
    }
}

// ==================== 本地存储实现（fixture / local 演示） ====================

const LOCAL_KEY_PREFIX = 'geomine.section-bookmarks.v1.'

/**
 * 本地书签/视图旁路的存储作用域。
 * - fixture / 历史项目：仍用路由项目 ID，保持首版键名不变（F3 脚本直接断言）；
 * - Java 项目：附加 `@版本`，满足“书签的本地视图附加数据按项目/版本隔离”。
 */
function bookmarkStorageScope(projectId: string) {
    const context = getWorkContext()
    const version = context.source === 'java' ? context.versionId : null
    const project = projectId || 'local'
    return version ? `${project}@${version}` : project
}

function localKey(projectId: string) {
    return `${LOCAL_KEY_PREFIX}${bookmarkStorageScope(projectId)}`
}

function readLocal(projectId: string): Bookmark[] {
    try {
        const raw = localStorage.getItem(localKey(projectId))
        const parsed = raw ? JSON.parse(raw) : []
        return Array.isArray(parsed) ? parsed as Bookmark[] : []
    } catch {
        // 隐私模式/存储被禁用时按空集合处理，页面仍可用
        return []
    }
}

function writeLocal(projectId: string, list: Bookmark[]) {
    try {
        localStorage.setItem(localKey(projectId), JSON.stringify(list))
    } catch {
        // 忽略写入失败：书签是便利功能，不应阻断剖面
    }
}

function nowIso() {
    return new Date().toISOString()
}

/** 本地书签适配器：按项目隔离，模拟服务端 ID/所有者/更新时间 */
export function createLocalBookmarkAdapter(projectId: string): BookmarkAdapter {
    const key = projectId || 'local'
    return {
        mode: 'local',
        async list() {
            return readLocal(key).slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        },
        async get(id: string) {
            const found = readLocal(key).find(item => item.id === id)
            if (!found) throw new Error(`书签 ${id} 不存在`)
            return found
        },
        async create(write: BookmarkWrite) {
            const list = readLocal(key)
            const bookmark: Bookmark = {
                ...toWireBookmark(write),
                id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
                ownerId: 'local',
                updatedAt: nowIso(),
            }
            list.push(bookmark)
            writeLocal(key, list)
            return bookmark
        },
        async update(id: string, write: BookmarkWrite) {
            const list = readLocal(key)
            const index = list.findIndex(item => item.id === id)
            if (index < 0) throw new Error(`书签 ${id} 不存在`)
            const merged: Bookmark = {
                ...toWireBookmark(write),
                id,
                ownerId: list[index].ownerId ?? 'local',
                updatedAt: nowIso(),
                // 本地扩展只在本地更新时保留
                viewState: list[index].viewState,
            }
            list[index] = merged
            writeLocal(key, list)
            return merged
        },
        async remove(id: string) {
            const list = readLocal(key)
            writeLocal(key, list.filter(item => item.id !== id))
        },
    }
}

/** 直接写回本地书签里的 viewState（仅本地模式的书签列表） */
export function saveLocalViewState(projectId: string, bookmarkId: string, viewState: BookmarkViewState) {
    const list = readLocal(projectId || 'local')
    const index = list.findIndex(item => item.id === bookmarkId)
    if (index < 0) return
    list[index] = { ...list[index], viewState }
    writeLocal(projectId || 'local', list)
}

// ==================== 视图状态旁路（Java 模式同样可用） ====================

const VIEW_STATE_KEY_PREFIX = 'geomine.section-bookmark-view.v1.'

/**
 * 书签的场景级视图状态旁路。
 * Java 契约的 layerStates 只覆盖剖面对象；地层/钻孔/井巷等图层开关不属于
 * 服务端契约，因此统一由前端本地按“项目 [+ 版本] + 书签 ID”保存，恢复时再合并。
 * 版本作用域只在 Java 上下文附加；fixture 的键名与首版完全一致。
 */
export function saveViewStateSidecar(projectId: string, bookmarkId: string, state: BookmarkViewState) {
    try {
        const key = `${VIEW_STATE_KEY_PREFIX}${bookmarkStorageScope(projectId)}`
        const raw = localStorage.getItem(key)
        const map = raw ? JSON.parse(raw) : {}
        map[bookmarkId] = state
        localStorage.setItem(key, JSON.stringify(map))
    } catch {
        // 忽略存储不可用
    }
}

export function loadViewStateSidecar(projectId: string, bookmarkId: string): BookmarkViewState | null {
    try {
        // 先读当前作用域（Java 带版本），再回退首版的“仅项目”键，旧书签仍可恢复
        const scopedKey = `${VIEW_STATE_KEY_PREFIX}${bookmarkStorageScope(projectId)}`
        const legacyKey = `${VIEW_STATE_KEY_PREFIX}${projectId}`
        for (const key of scopedKey === legacyKey ? [scopedKey] : [scopedKey, legacyKey]) {
            const raw = localStorage.getItem(key)
            if (!raw) continue
            const map = JSON.parse(raw)
            if (map?.[bookmarkId]) return map[bookmarkId]
        }
        return null
    } catch {
        return null
    }
}

export function removeViewStateSidecar(projectId: string, bookmarkId: string) {
    try {
        const keys = new Set([
            `${VIEW_STATE_KEY_PREFIX}${bookmarkStorageScope(projectId)}`,
            `${VIEW_STATE_KEY_PREFIX}${projectId}`,
        ])
        for (const key of keys) {
            const raw = localStorage.getItem(key)
            if (!raw) continue
            const map = JSON.parse(raw)
            delete map[bookmarkId]
            localStorage.setItem(key, JSON.stringify(map))
        }
    } catch {
        // 忽略存储不可用
    }
}

// ==================== Java 后端实现（W6-01 契约） ====================

/**
 * Java 书签适配器。
 * 路由：/projects/{p}/section-bookmarks 与 /projects/{p}/section-bookmarks/{b}
 * 项目 ID 从工作上下文读取（显式 Java 深链用路由项目，旧入口用环境变量项目）。
 */
export function createJavaBookmarkAdapter(projectId: string = requireJavaProjectId()): BookmarkAdapter {
    if (!projectId) {
        throw new Error('Java 书签缺少项目 ID：请检查工作上下文')
    }
    const base = `/projects/${projectId}/section-bookmarks`
    return {
        mode: 'java',
        async list() {
            const data = await javaRequest<Bookmark[]>(base)
            return Array.isArray(data) ? data : []
        },
        async get(id: string) {
            return javaRequest<Bookmark>(`${base}/${id}`)
        },
        async create(write: BookmarkWrite) {
            return javaRequest<Bookmark>(base, {
                method: 'POST',
                body: JSON.stringify(toWireBookmark(write)),
            })
        },
        async update(id: string, write: BookmarkWrite) {
            return javaRequest<Bookmark>(`${base}/${id}`, {
                method: 'PUT',
                body: JSON.stringify(toWireBookmark(write)),
            })
        },
        async remove(id: string) {
            await javaRequest<void>(`${base}/${id}`, { method: 'DELETE' })
        },
    }
}

/** 打开工作区时按数据源选择适配器（local 演示固定走本机存储） */
export function createBookmarkAdapter(
    routeProjectId: string,
    mode: BookmarkStorageMode,
): BookmarkAdapter {
    const context = getWorkContext()
    if (mode === 'java' && routeProjectId !== 'local' && context.projectId) {
        return createJavaBookmarkAdapter(context.projectId)
    }
    return createLocalBookmarkAdapter(routeProjectId)
}

// ==================== “重新打开项目恢复同一视图”的本地指针 ====================

const LAST_VIEW_KEY_PREFIX = 'geomine.last-section-bookmark.v1.'

/**
 * “最后视图”指针的作用域：Java 按项目+版本隔离，fixture 保持首版键名。
 * 这样切回同一个版本时恢复的是该版本的视图，而不是另一个版本的书签。
 */
function lastViewScope(projectId: string) {
    return bookmarkStorageScope(projectId)
}

export function setLastBookmarkId(projectId: string, bookmarkId: string | null) {
    try {
        const key = `${LAST_VIEW_KEY_PREFIX}${lastViewScope(projectId)}`
        if (bookmarkId) localStorage.setItem(key, bookmarkId)
        else localStorage.removeItem(key)
    } catch {
        // 忽略存储不可用
    }
}

export function getLastBookmarkId(projectId: string): string | null {
    try {
        const scoped = localStorage.getItem(`${LAST_VIEW_KEY_PREFIX}${lastViewScope(projectId)}`)
        if (scoped) return scoped
        // 回退首版“仅项目”指针：老用户升级后仍能自动恢复上次视图
        return localStorage.getItem(`${LAST_VIEW_KEY_PREFIX}${projectId}`)
    } catch {
        return null
    }
}
