import { createRouter, createWebHistory } from 'vue-router'
import { isFigureId } from '@/capture/presets'
import { ENV_JAVA_PROJECT_ID, ENV_JAVA_VERSION_ID, ENV_SECTION_SOURCE } from '@/api/env'
import { workspaceLink } from '@/router/links'

/**
 * 第五章 V2 路由表：全站只剩「V2 工作台 + 白底出图」两种可见页面。
 *
 * - `/`、`/projects`、未知路径都直接进入工作台（真实项目/版本由路由解析，
 *   部署默认只用于首屏）；
 * - `/overview/:projectId` 旧大屏深链转为工作台「统计」模块（P2 删除大屏）；
 * - `/thesis/:projectId/:figureId` 为「白底出图」模式（P6，预设 fig5-4~5-7）；
 *   old fig5-8 → 同版本沉陷；非法图号 → 工作台提示；
 * - `/projects/:projectId/modeling` 交付构建永远回工作台并提示「暂未开放」；
 * - `/workspace/local` 仅保留给开发/验收脚本直达。
 *
 * 首版深链参数在实际工作台入口统一归一化（见 `normalizeWorkspaceQuery`）。
 */

/** 交付演示项目：唯一保留的正式项目（锦界煤矿三维地质模型）。 */
const DELIVERED_DEMO_PROJECT_ID = '7'

/**
 * 默认首屏工作台：
 * - 夹具开发环境回到 `/workspace/local`；
 * - 交付环境按 `VITE_JAVA_PROJECT_ID` 打开演示项目；版本为空时由上下文解析活动版本。
 * 注意：这里只服务“没有项目 ID 的首屏”，真实路由项目始终优先。
 */
function defaultWorkspacePath(): string {
    if (ENV_SECTION_SOURCE === 'fixture') return '/workspace/local'
    return workspaceLink(ENV_JAVA_PROJECT_ID || DELIVERED_DEMO_PROJECT_ID, ENV_JAVA_VERSION_ID || null)
}

/** 给默认工作台追加提示参数（路径可能已带 ?version=）。 */
function defaultWorkspaceWithNotice(notice: string): string {
    const path = defaultWorkspacePath()
    return `${path}${path.includes('?') ? '&' : '?'}unavailable=${notice}`
}

function queryText(value: unknown): string {
    if (Array.isArray(value)) return String(value[0] ?? '').trim()
    return String(value ?? '').trim()
}

/** 旧工具箱参数 → V2 分析任务（迁移期兼容，随后从 URL 删除 toolbox）。 */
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
 * 工作台入口参数归一化：
 * - `?capture=fig5-x` 先转白底出图路由（保留旧习惯）；
 * - `?toolbox=section|analysis|measure|clip|settlement` 转为 `mode` 并删除 toolbox；
 * - `?mode=bookmarks/overview/stats` 转为 V2 任务/模块。
 * 只做解析和跳转，不加载旧组件或旧数据源。
 */
function normalizeWorkspaceQuery(to: any) {
    const rawCapture = queryText(to.query.capture)
    if (rawCapture && isFigureId(rawCapture)) {
        const query = { ...to.query }
        delete query.capture
        return {
            name: 'ThesisCapture',
            params: { projectId: to.params.projectId, figureId: rawCapture },
            query,
        }
    }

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

    return changed ? { name: 'GeoWorkspace', params: to.params, query } : true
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
        // 不带图号时从 ?fig= 解析；P6 交付预设为 fig5-4~5-7：
        // 旧 fig5-8 → 同版本沉陷对比；其他无效图号 → 工作台提示；缺省回 fig5-4。
        path: '/thesis/:projectId',
        redirect: (to: any) => {
            const raw = String(Array.isArray(to.query.fig) ? to.query.fig[0] ?? '' : to.query.fig ?? '').trim()
            const query = { ...to.query }
            delete query.fig
            if (raw === 'fig5-8') {
                const path = workspaceLink(String(to.params.projectId ?? ''), queryText(query.version) || null)
                return `${path}${path.includes('?') ? '&' : '?'}mode=settlement&figureFallback=settlement`
            }
            if (raw && !isFigureId(raw)) {
                const path = workspaceLink(String(to.params.projectId ?? ''), queryText(query.version) || null)
                return `${path}${path.includes('?') ? '&' : '?'}invalidFigure=${encodeURIComponent(raw)}`
            }
            return {
                name: 'ThesisCapture',
                params: { projectId: to.params.projectId, figureId: isFigureId(raw) ? raw : 'fig5-4' },
                query,
            }
        },
    },
    {
        path: '/thesis/:projectId/:figureId',
        name: 'ThesisCapture',
        component: () => import('@/views/ThesisCaptureView.vue'),
        meta: { title: '白底出图' },
        beforeEnter: (to: any) => {
            const raw = String(to.params.figureId ?? '').trim()
            if (raw === 'fig5-8') {
                const path = workspaceLink(String(to.params.projectId ?? ''), queryText(to.query.version) || null)
                return `${path}${path.includes('?') ? '&' : '?'}mode=settlement&figureFallback=settlement`
            }
            if (!isFigureId(raw)) {
                const path = workspaceLink(String(to.params.projectId ?? ''), queryText(to.query.version) || null)
                return `${path}${path.includes('?') ? '&' : '?'}invalidFigure=${encodeURIComponent(raw)}`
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
