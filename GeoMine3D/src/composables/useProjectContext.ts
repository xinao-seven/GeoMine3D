/**
 * 页面级工作上下文同步（二期 U02）。
 *
 * 总览、工作台、建模任务、论文截图都调用它：
 * 1. 把路由 `:projectId` + `?source` + `?version` 应用到 `workContextStore`；
 * 2. Java 模式加载项目与版本；无 ?version 时解析活动版本；
 * 3. 解析成功后把版本回写 URL（`router.replace`），保证刷新/分享/截图可复现。
 *
 * `/workspace/local` 的旧 Java 演示不回写 URL：首版取证脚本直接访问干净地址，
 * 版本继续由环境变量/VITE_JAVA_VERSION_ID 提供，行为与首版一致。
 */
import { watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkContextStore } from '@/stores/workContextStore'

export interface UseProjectContextOptions {
    /** 是否把解析出的版本回写到 URL（默认 true） */
    syncUrl?: boolean
    /** 是否解析 Java 版本（默认 true；纯展示骨架页可关掉） */
    resolveVersion?: boolean
}

/** query 值可能是数组；统一取第一个字符串并去空白 */
function queryText(value: unknown): string {
    if (Array.isArray(value)) return String(value[0] ?? '').trim()
    return String(value ?? '').trim()
}

export function useProjectContext(options: UseProjectContextOptions = {}) {
    const route = useRoute()
    const router = useRouter()
    const context = useWorkContextStore()
    const { syncUrl = true, resolveVersion = true } = options

    // 防止 router.replace 触发的重复导航与正在执行的加载互相嵌套
    let applying = false

    async function applyRouteContext() {
        if (applying) return
        applying = true
        try {
            const projectId = String(route.params.projectId ?? '')
            const changed = context.applyRoute({
                routeProjectId: projectId,
                source: queryText(route.query.source),
                version: queryText(route.query.version),
            })
            if (!context.isJava || !resolveVersion) {
                if (!context.isJava) context.ready = true
                return
            }
            // URL 回写 / 同版本重复导航：上下文未变且已经就绪或正在加载，不再重复请求
            if (!changed && (context.ready || context.loading)) return
            await context.load()
            // 只给“真实 Java 项目”写版本；local 旧入口保持原有干净 URL
            if (syncUrl && context.isJava && context.versionId && projectId !== 'local') {
                const current = queryText(route.query.version)
                if (current !== String(context.versionId)) {
                    await router.replace({
                        query: { ...route.query, version: String(context.versionId) },
                    })
                }
            }
        } finally {
            applying = false
        }
    }

    watch(
        () => [
            String(route.params.projectId ?? ''),
            queryText(route.query.source),
            queryText(route.query.version),
        ],
        () => { void applyRouteContext() },
        { immediate: true },
    )

    return context
}
