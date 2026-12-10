import { createRouter, createWebHistory } from 'vue-router'
import { isFigureId, resolveFigureId } from '@/capture/presets'

/**
 * 二期路由表（U01 设计稿 §2.1）。
 *
 * 保留：
 * - `/workspace/local`（首版拖放 GLB 演示）；
 * - 首版深链参数（`?toolbox=settlement`、`?remote=1`、`?version=` 等原样透传）；
 * - `VITE_SECTION_SOURCE=fixture|java` 的默认数据源行为（由 workContext 解析）。
 *
 * 新增：
 * - `/overview/:projectId` 总览（U03 落地内容，U02 提供路由与上下文骨架）；
 * - `/projects/:projectId/modeling` 建模任务（U04 落地内容）；
 * - `/thesis/:projectId/:figureId` 论文截图（白底干净模式）；
 * - `/workspace/:projectId?capture=fig5-6` 重定向到论文截图，避免两套截图态。
 */
const routes = [
    {
        path: '/',
        redirect: '/projects',
    },
    {
        path: '/projects',
        name: 'ProjectCenter',
        component: () => import('@/views/ProjectCenterView.vue'),
        meta: { title: '项目中心' },
    },
    {
        path: '/overview/:projectId',
        name: 'Overview',
        component: () => import('@/views/OverviewView.vue'),
        meta: { title: '项目总览' },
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
        meta: { title: '论文截图' },
    },
    {
        // 未知路径回到项目中心，避免刷新深链后白屏
        path: '/:pathMatch(.*)*',
        redirect: '/projects',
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

export default router
