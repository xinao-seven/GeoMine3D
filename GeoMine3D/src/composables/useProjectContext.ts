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
import { deliveredHomePath } from '@/router/links'

export interface UseProjectContextOptions {
    /** 是否把解析出的版本回写到 URL（默认 true） */
    syncUrl?: boolean
    /** 是否解析 Java 版本（默认 true；纯展示骨架页可关掉） */
    resolveVersion?: boolean
    /**
     * P6f 白底出图：版本必须由地址显式给出，缺 ?version 时不得解析活动版本或发起加载。
     */
    requireExplicitVersion?: boolean
    /** 是否执行上下文解析（函数形式便于白底页在参数不合法时暂停加载） */
    enabled?: boolean | (() => boolean)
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
    const {
        syncUrl = true,
        resolveVersion = true,
        requireExplicitVersion = false,
        enabled = true,
    } = options
    const isEnabled = () => (typeof enabled === 'function' ? enabled() : enabled)

    // 防止 router.replace 触发的重复导航与正在执行的加载互相嵌套
    let applying = false

    async function applyRouteContext() {
        if (!isEnabled() || applying) return
        const explicitVersion = queryText(route.query.version)
        if (requireExplicitVersion && !explicitVersion) {
            // 白底出图禁止静默落回活动版本：不应用上下文、不加载、不写 URL
            return
        }
        applying = true
        try {
            const projectId = String(route.params.projectId ?? '')
            const changed = context.applyRoute({
                routeProjectId: projectId,
                source: queryText(route.query.source),
                version: explicitVersion,
            })
            if (!context.isJava || !resolveVersion) {
                if (!context.isJava) context.ready = true
                return
            }
            // URL 回写 / 同版本重复导航：上下文未变且已经就绪或正在加载，不再重复请求
            if (!changed && (context.ready || context.loading)) return
            // P7a：白底出图不静默回退版本；其余入口在显式版本已清/非 READY 时回活动版本。
            await context.load(undefined, { fallbackToActive: !requireExplicitVersion })
            // 项目已清/不存在：回演示工作台，而不是停留在红色错误页。
            if (context.missingProject) {
                const home = deliveredHomePath()
                const [homePath, homeQuery] = home.split('?')
                if (route.path !== homePath) {
                    const params = new URLSearchParams(homeQuery)
                    params.set('contextFallback', 'missing-project')
                    // 释放 applying，让重定向后的路由 watcher 立即解析演示项目上下文。
                    applying = false
                    await router.replace(`${homePath}?${params.toString()}`)
                }
                return
            }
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
        () => {
            if (!isEnabled()) return
            void applyRouteContext()
        },
        { immediate: true },
    )

    return context
}
