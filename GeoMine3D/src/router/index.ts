import { createRouter, createWebHistory } from 'vue-router'
import { isFigureId, resolveFigureId } from '@/capture/presets'
import { MODELING_ENABLED } from '@/config/features'
import { ENV_JAVA_PROJECT_ID, ENV_JAVA_VERSION_ID, ENV_SECTION_SOURCE } from '@/api/env'
import { workspaceLink } from '@/router/links'

/**
 * 二期.5 路由表：全站只剩「工作台 + 大屏展示 + 白底出图」三种可见页面。
 *
 * - `/`、`/projects`、未知路径都直接进入工作台（按环境变量或演示项目/活动版本）；
 * - `/overview/:projectId` 为工作台顶栏「大屏」模式；
 * - `/thesis/:projectId/:figureId` 为「白底出图」模式；
 * - `/projects/:projectId/modeling` 代码保留但默认关闭（`VITE_MODELING_ENABLED`）；
 * - `/workspace/local` 仅保留给开发/验收脚本直达。
 *
 * 首版深链参数（`?remote=1`、`?version=`、`?capture=fig5-6` 等）继续透传。
 */

/** 交付演示项目：唯一保留的正式项目（锦界煤矿三维地质模型）。 */
const DELIVERED_DEMO_PROJECT_ID = '7'

/**
 * 默认首屏工作台：
 * - 夹具开发环境回到 `/workspace/local`；
 * - 交付环境按 `VITE_JAVA_PROJECT_ID` 打开演示项目；版本为空时由上下文解析活动版本。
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
        path: '/overview/:projectId',
        name: 'Overview',
        component: () => import('@/views/OverviewView.vue'),
        meta: { title: '大屏展示' },
    },
    {
        path: '/workspace/:projectId',
        name: 'GeoWorkspace',
        component: () => import('@/views/GeoWorkspaceView.vue'),
        meta: { title: '三维地质工作台' },
        /**
         * 首版习惯入口 `?capture=fig5-6` 统一跳到论文截图路由；
         * 非法图号不跳转，留在工作台并保留 query，避免白屏。
         */
        beforeEnter: (to: any) => {
            const raw = Array.isArray(to.query.capture) ? to.query.capture[0] : to.query.capture
            if (!raw || !isFigureId(raw)) return true
            const query = { ...to.query }
            delete query.capture
            return {
                name: 'ThesisCapture',
                params: { projectId: to.params.projectId, figureId: raw },
                query,
            }
        },
    },
    {
        path: '/projects/:projectId/modeling',
        name: 'ModelingTask',
        component: () => import('@/views/ModelingTaskView.vue'),
        meta: { title: '建模任务' },
    },
    {
        // 不带图号时从 ?fig= 解析；业主确认不含图 5-3，默认回退 fig5-4
        path: '/thesis/:projectId',
        redirect: (to: any) => {
            const raw = Array.isArray(to.query.fig) ? to.query.fig[0] : to.query.fig
            return {
                name: 'ThesisCapture',
                params: { projectId: to.params.projectId, figureId: resolveFigureId(raw) },
                query: to.query,
            }
        },
    },
    {
        path: '/thesis/:projectId/:figureId',
        name: 'ThesisCapture',
        component: () => import('@/views/ThesisCaptureView.vue'),
        meta: { title: '白底出图' },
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

/**
 * 功能开关在路由层生效：
 * 建模任务默认关闭，直接输入深链也回到工作台，并提示“该功能暂未开放”。
 */
router.beforeEach((to) => {
    if (to.name === 'ModelingTask' && !MODELING_ENABLED) {
        return defaultWorkspaceWithNotice('modeling')
    }
    return true
})

router.afterEach((to) => {
    const title = typeof to.meta.title === 'string' ? to.meta.title : ''
    document.title = title ? `${title} · ${SITE_TITLE}` : SITE_TITLE
})

export default router
