import { createRouter, createWebHistory } from 'vue-router'
import { isFigureId, isThesisReturnMode } from '@/capture/presets'
import { deliveredHomePath, workspaceLink } from '@/router/links'

/**
 * 第五章 V2 路由表：全站只剩「V2 工作台 + 白底出图」两种可见页面。
 *
 * P6f 白底访问契约（只由 URL / 浏览器脚本调用，工作台不提供任何入口）：
 * - 规范地址：`/thesis/:projectId/:figureId?version={v}&clean=1&mode=section`
 *   - 项目/版本必须显式、匹配且可读；图号仅 fig5-4 ~ fig5-7；
 *   - clean 缺省 1；仅接受 0/1，非法值由白底页明确报错；
 *   - mode 只决定 Esc 返回，不作任意跳转；不在白名单内由白底页明确报错；
 *   - 缺 version 不静默取活动版本，由白底页明确报错且不创建导出对象；
 * - 旧 `/thesis/:projectId?fig=...&version=...` 与
 *   `/workspace/:projectId?version=...&capture=...` 规范化跳转到规范地址；
 * - 旧 fig5-8 → 同版本沉陷工具；非法图号 → 工作台提示且不创建导出对象；
 * - `/overview/:projectId` 旧大屏深链转为工作台「统计」模块（P2）；
 * - `/projects/:projectId/modeling` 交付构建永远回工作台并提示「暂未开放」；
 * - `/workspace/local` 仅保留给开发/验收脚本直达。
 */

/** 交付静态构建：禁用开发夹具/调试桥深链，只保留 Java 正式工作台。 */
const DELIVERY_BUILD = import.meta.env.PROD

/**
 * 默认首屏工作台：
 * - 夹具开发环境回到 `/workspace/local`；
 * - 交付环境按 `VITE_JAVA_PROJECT_ID` 打开演示项目；版本为空时由上下文解析活动版本。
 * 注意：这里只服务“没有项目 ID 的首屏”，真实路由项目始终优先。
 */
function defaultWorkspacePath(): string {
    return deliveredHomePath()
}

function queryText(value: unknown): string {
    if (Array.isArray(value)) return String(value[0] ?? '').trim()
    return String(value ?? '').trim()
}

/** 给工作台地址追加 query（保留已有 query 与参数）。 */
function workspaceWithQuery(
    projectId: string,
    versionId: string | null,
    extra: Record<string, string>,
): string {
    const path = workspaceLink(projectId, versionId)
    const params = new URLSearchParams()
    const [pathname, existing] = path.split('?')
    if (existing) {
        for (const [key, value] of new URLSearchParams(existing)) params.append(key, value)
    }
    for (const [key, value] of Object.entries(extra)) {
        if (value !== '') params.set(key, value)
    }
    const search = params.toString()
    return search ? `${pathname}?${search}` : pathname
}

/** 规范白底地址的 query：只保留 version / clean / mode（其它旧参数不入规范地址）。 */
function canonicalThesisQuery(query: Record<string, unknown>, options: { defaultClean?: boolean } = {}): Record<string, string> {
    const out: Record<string, string> = {}
    const version = queryText(query.version)
    if (version) out.version = version
    const clean = queryText(query.clean)
    if (clean) out.clean = clean
    else if (options.defaultClean !== false) out.clean = '1'
    const mode = queryText(query.mode)
    if (mode) out.mode = mode
    return out
}

function sameQuery(current: Record<string, unknown>, canonical: Record<string, string>): boolean {
    const keys = Object.keys(current).filter(key => current[key] !== undefined)
    if (keys.length !== Object.keys(canonical).length) return false
    return keys.every(key => queryText(current[key]) === canonical[key])
}

/** 旧 fig5-8：回同版本沉陷工具；缺 version 时明确报错，不静默取活动版本。 */
function legacyFigure58Target(projectId: string, query: Record<string, unknown>) {
    const version = queryText(query.version)
    if (!version) {
        return workspaceWithQuery(projectId, null, { captureError: 'missing-version' })
    }
    return workspaceWithQuery(projectId, version, { mode: 'settlement', figureFallback: 'settlement' })
}

function invalidFigureTarget(projectId: string, query: Record<string, unknown>, rawFigure: string) {
    const version = queryText(query.version) || null
    return workspaceWithQuery(projectId, version, { invalidFigure: rawFigure })
}

/** 旧参数 → V2 分析任务（迁移期兼容，随后从 URL 删除 toolbox）。 */
const LEGACY_TOOLBOX_MODES: Record<string, string> = {
    section: 'section',
    analysis: 'section',
    measure: 'measure',
    clip: 'clip',
    settlement: 'settlement',
}

/** 旧 `?mode=` 值归一化（bookmarks 打开同一个剖面面板，virtual/measure/clip 直达任务）。 */
const LEGACY_MODE_ALIASES: Record<string, string> = {
    bookmarks: 'section',
    overview: 'statistics',
    stats: 'statistics',
    model: 'model',
}

/**
 * 把旧 `/workspace/:projectId?capture=fig5-x` 转到规范白底地址。
 * mode 只在属于 Esc 返回白名单时保留；非法图号/旧 fig5-8 按契约回工作台处理。
 */
function workspaceCaptureTarget(to: any): any | null {
    const rawCapture = queryText(to.query.capture)
    if (!rawCapture) return null
    const projectId = String(to.params.projectId ?? '')
    if (rawCapture === 'fig5-8') {
        return legacyFigure58Target(projectId, to.query)
    }
    if (!isFigureId(rawCapture)) {
        const query = { ...to.query }
        delete query.capture
        query.invalidFigure = rawCapture
        const version = queryText(query.version)
        if (!version) delete query.version
        return { name: 'GeoWorkspace', params: to.params, query }
    }
    const query: Record<string, string> = {}
    const version = queryText(to.query.version)
    if (version) query.version = version
    const clean = queryText(to.query.clean)
    query.clean = clean || '1'
    const rawMode = queryText(to.query.mode)
    if (isThesisReturnMode(rawMode)) query.mode = rawMode
    return {
        name: 'ThesisCapture',
        params: { projectId, figureId: rawCapture },
        query,
    }
}

/**
 * 工作台入口参数归一化：
 * - `?capture=fig5-x` 转白底规范路由（兼容旧习惯；非法图号/旧 fig5-8 回工作台提示）；
 * - `?toolbox=section|analysis|measure|clip|settlement` 转为 `mode` 并删除 toolbox；
 * - `?mode=bookmarks/overview/stats/virtual/measure` 转为 V2 任务/模块；
 * - 交付构建拒绝 `/workspace/local`、`?source=python`、`?remote=1`；
 * 只做解析和跳转，不加载旧组件或旧数据源。
 */
function normalizeWorkspaceQuery(to: any) {
    // 交付静态构建不允许 `/workspace/local` 夹具入口：回演示项目并保留提示位。
    if (DELIVERY_BUILD && String(to.params.projectId ?? '') === 'local') {
        return defaultWorkspacePath()
    }

    const captureTarget = workspaceCaptureTarget(to)
    if (captureTarget) return captureTarget

    const query = { ...to.query }
    let changed = false

    const toolbox = queryText(query.toolbox)
    if (toolbox) {
        delete query.toolbox
        changed = true
        const mapped = LEGACY_TOOLBOX_MODES[toolbox]
        if (mapped) query.mode = mapped
    }

    const mode = queryText(query.mode)
    if (mode && LEGACY_MODE_ALIASES[mode]) {
        query.mode = LEGACY_MODE_ALIASES[mode]
        changed = true
    }

    // 交付版不再接受 `?source=python`：统一落回 Java 上下文（夹具只由构建期开启）。
    if (queryText(query.source).toLowerCase() === 'python') {
        delete query.source
        changed = true
    }

    // 交付构建不暴露远程调试桥：`?remote=1` 不能进入地址栏或网络请求。
    if (DELIVERY_BUILD && query.remote !== undefined) {
        delete query.remote
        changed = true
    }

    return changed ? { name: 'GeoWorkspace', params: to.params, query } : true
}

/** 旧 `/thesis/:projectId?fig=...&version=...` 规范化跳转。 */
function legacyThesisQueryTarget(to: any) {
    const projectId = String(to.params.projectId ?? '')
    const rawFigure = queryText(to.query.fig)
    if (!rawFigure) {
        return workspaceWithQuery(projectId, queryText(to.query.version) || null, { captureError: 'missing-figure' })
    }
    if (rawFigure === 'fig5-8') {
        return legacyFigure58Target(projectId, to.query)
    }
    if (!isFigureId(rawFigure)) {
        return invalidFigureTarget(projectId, to.query, rawFigure)
    }
    return {
        name: 'ThesisCapture',
        params: { projectId, figureId: rawFigure },
        query: canonicalThesisQuery(to.query, { defaultClean: true }),
    }
}

const routes = [
    {
        path: '/',
        redirect: () => defaultWorkspacePath(),
    },
    {
        // 项目中心不再作为独立页面；旧链接统一回工作台。
        path: '/projects',
        redirect: () => defaultWorkspacePath(),
    },
    {
        // P2：大屏入口删除。旧深链保留兼容，转入 V2 工作台「统计」模块。
        path: '/overview/:projectId',
        redirect: (to: any) => ({
            name: 'GeoWorkspace',
            params: { projectId: to.params.projectId },
            query: { ...to.query, mode: 'statistics' },
        }),
    },
    {
        path: '/workspace/:projectId',
        name: 'GeoWorkspace',
        component: () => import('@/views/GeoWorkspaceView.vue'),
        meta: { title: '三维地质工作台' },
        beforeEnter: (to: any) => normalizeWorkspaceQuery(to),
    },
    {
        // 建模暂停：交付构建里该路由永远回工作台，不加载 ModelingTaskView，
        // 即使误配 VITE_MODELING_ENABLED 也不会重新打开旧建模页。
        path: '/projects/:projectId/modeling',
        redirect: (to: any) => {
            const path = workspaceLink(String(to.params.projectId ?? ''), queryText(to.query.version) || null)
            return `${path}${path.includes('?') ? '&' : '?'}unavailable=modeling`
        },
    },
    {
        // 旧白底 URL：`/thesis/:projectId?fig=fig5-x&version=v`。
        // 合法旧 URL 规范化到 `/thesis/:projectId/:figureId`；fig5-8/非法图号/缺图号回工作台提示。
        path: '/thesis/:projectId',
        redirect: (to: any) => legacyThesisQueryTarget(to),
    },
    {
        // 规范白底地址：`/thesis/:projectId/:figureId?version=v&clean=1&mode=section`。
        path: '/thesis/:projectId/:figureId',
        name: 'ThesisCapture',
        component: () => import('@/views/ThesisCaptureView.vue'),
        meta: { title: '白底出图' },
        beforeEnter: (to: any) => {
            const projectId = String(to.params.projectId ?? '')
            const rawFigure = String(to.params.figureId ?? '').trim()
            if (rawFigure === 'fig5-8') {
                return legacyFigure58Target(projectId, to.query)
            }
            if (!isFigureId(rawFigure)) {
                return invalidFigureTarget(projectId, to.query, rawFigure)
            }
            const canonical = canonicalThesisQuery(to.query, { defaultClean: true })
            if (!sameQuery(to.query, canonical)) {
                return {
                    name: 'ThesisCapture',
                    params: { projectId, figureId: rawFigure },
                    query: canonical,
                }
            }
            return true
        },
    },
    {
        // 未知路径回到默认工作台，避免刷新深链后白屏
        path: '/:pathMatch(.*)*',
        redirect: () => defaultWorkspacePath(),
    },
]

const router = createRouter({
    history: createWebHistory(),
    routes,
    // 保留锚点；页面切换回到顶部（工作台本身不滚动）
    scrollBehavior(_to, _from, savedPosition) {
        return savedPosition ?? { top: 0 }
    },
})

/** 统一页面标题：不再使用工程代号，避免测试字样出现在浏览器标签/收藏夹。 */
const SITE_TITLE = '锦界煤矿三维地质模型'

router.afterEach((to) => {
    const title = typeof to.meta.title === 'string' ? to.meta.title : ''
    document.title = title ? `${title} · ${SITE_TITLE}` : SITE_TITLE
})

export default router
