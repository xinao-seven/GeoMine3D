/**
 * 工作上下文（二期 U02 的唯一权威）。
 *
 * 设计稿 §2.3 与拆解 §3.1 要求：所有页面共享 `source + projectId + versionId`，
 * Java 客户端、资产、剖面、虚拟孔、书签都从同一上下文取参数；切换上下文时
 * 必须终止在途请求，旧响应不得回填。
 *
 * 实现分两层：
 * - 本模块是“无 UI 依赖”的运行时上下文，API 层（javaClient/javaAssets/section/
 *   virtualBorehole/bookmarks）在发请求时同步读取；
 * - `stores/workContextStore.ts` 是 Pinia 响应式门面，负责从路由解析、加载项目/
 *   版本元数据，并在上下文变化时通知页面清理界面状态。
 *
 * 这样 API 层不需要 import Pinia，避免 store ↔ api 的循环依赖。
 */
import {
    ENV_JAVA_PROJECT_ID,
    ENV_JAVA_VERSION_ID,
    ENV_SECTION_SOURCE,
} from './env'

/** 项目数据源：Java 正式接口 / 冻结夹具 / 历史 Python 项目 */
export type WorkSource = 'java' | 'fixture' | 'python'

export interface WorkContext {
    /** 数据源；决定 Java 接口是否启用、徽标显示 */
    source: WorkSource
    /** 路由里的原始项目 ID（可能是 local，也可能是 Python 项目 ID） */
    routeProjectId: string
    /** Java 侧项目 ID；source !== 'java' 时为空字符串 */
    projectId: string
    /** 当前分析版本；null 表示 Java 待解析（或夹具/历史项目无版本） */
    versionId: string | null
    /** 是否本地演示路由（/workspace/local） */
    local: boolean
}

export interface WorkContextRouteInput {
    routeProjectId: string
    /** 路由 query.source（可空） */
    source?: string | null
    /** 路由 query.version（可空） */
    version?: string | null
}

const SOURCE_LABELS: Record<WorkSource, string> = {
    java: 'Java',
    fixture: 'Fixture',
    python: 'Python',
}

/** 数据源展示名（徽标与溯源文案共用） */
export function sourceLabel(source: WorkSource): string {
    return SOURCE_LABELS[source]
}

function parseSource(value?: string | null): WorkSource | null {
    const text = String(value ?? '').trim().toLowerCase()
    if (text === 'java' || text === 'fixture' || text === 'python') return text
    return null
}

/**
 * 从路由参数推导工作上下文（纯函数，便于单测与冒烟脚本核对）。
 *
 * 兼容规则（与首版脚本共存）：
 * 1. `/workspace/local` 在没有显式 `?source=` 时仍按夹具处理；
 *     若 `VITE_SECTION_SOURCE=java`，则沿用环境变量里的 Java 项目/版本
 *     （W6/图 5-5/图 5-7 的取证脚本就是这样进入 /workspace/local 的）。
 * 2. 非 local 路由在夹具模式下视为“历史 Python 项目”（Python 徽标）；
 *     分析仍走冻结夹具，不拿 Java 数据补齐。
 * 3. 只有显式 `?source=java` 或环境变量 `VITE_SECTION_SOURCE=java` 才启用 Java。
 * 4. 显式 `?source=java` 且路由带真实项目 ID 时，路由项目优先于环境变量项目，
 *     这是二期“Java 正常入口从路由获得真实项目与版本”的约定；
 *     未显式声明时保留首版“环境变量项目”行为，避免旧脚本失效。
 * 5. 版本只对 Java 有意义：query.version 优先，其次环境变量固定版本；
 *     都没有时保持 null，由 store 解析项目 activeVersionId 后回写 URL。
 */
export function deriveWorkContext(input: WorkContextRouteInput): WorkContext {
    const routeProjectId = String(input.routeProjectId ?? '').trim()
    const routeVersion = String(input.version ?? '').trim() || null
    const explicitSource = parseSource(input.source)
    const local = !routeProjectId || routeProjectId === 'local'

    // 默认数据源：环境变量 java 优先；否则 local=fixture、非 local=python
    const source: WorkSource = explicitSource
        ?? (ENV_SECTION_SOURCE === 'java' ? 'java' : (local ? 'fixture' : 'python'))

    if (source !== 'java') {
        return {
            source,
            routeProjectId,
            projectId: '',
            // 夹具/历史项目没有 Java 版本概念；忽略 URL 里的 version，避免产生假上下文
            versionId: null,
            local,
        }
    }

    const routeHasRealProject = Boolean(routeProjectId) && !local
    const explicitJava = explicitSource === 'java'
    // 显式 source=java 时路由项目优先；否则沿用环境变量配置的 Java 项目
    let projectId = explicitJava && routeHasRealProject ? routeProjectId : ENV_JAVA_PROJECT_ID
    if (!projectId && routeHasRealProject) projectId = routeProjectId

    // 只有“环境变量项目”才继承环境变量固定版本；路由指定的新项目不串版本
    let versionId = routeVersion
    if (!versionId && projectId === ENV_JAVA_PROJECT_ID) {
        versionId = ENV_JAVA_VERSION_ID || null
    }

    return { source, routeProjectId, projectId, versionId, local }
}

/**
 * 上下文缓存键：同时包含路由项目与 Java 项目/版本。
 * 这样从 /workspace/7 切到 /workspace/8（同一个 Java 环境项目）也会触发重挂载。
 */
export function getContextKey(context: WorkContext = currentContext): string {
    return [
        context.source,
        context.projectId || '-',
        context.versionId ?? '-',
        context.routeProjectId || '-',
    ].join('|')
}

function sameContext(a: WorkContext, b: WorkContext): boolean {
    return a.source === b.source
        && a.projectId === b.projectId
        && (a.versionId ?? null) === (b.versionId ?? null)
        && a.routeProjectId === b.routeProjectId
        && a.local === b.local
}

// 初始值来自环境变量：API 模块在页面路由尚未应用前也能得到首版行为
let initialContext: WorkContext = {
    source: ENV_SECTION_SOURCE === 'java' ? 'java' : 'fixture',
    routeProjectId: '',
    projectId: ENV_SECTION_SOURCE === 'java' ? ENV_JAVA_PROJECT_ID : '',
    versionId: ENV_SECTION_SOURCE === 'java' ? (ENV_JAVA_VERSION_ID || null) : null,
    local: true,
}
let currentContext: WorkContext = { ...initialContext }

/**
 * 上下文级 AbortController：
 * 每次上下文切换都会 abort 旧信号，所有带 `combineSignals` 的请求随之取消。
 * 这是“切版本/切项目时终止在途请求”的兜底，不依赖各面板是否记得 reset。
 */
let contextController = new AbortController()

type ContextListener = (next: WorkContext, previous: WorkContext) => void
const listeners = new Set<ContextListener>()

/** 读取当前上下文（同步；API 层在发请求时调用） */
export function getWorkContext(): WorkContext {
    return currentContext
}

/** 当前上下文的取消信号 */
export function getContextSignal(): AbortSignal {
    return contextController.signal
}

/**
 * 应用新上下文。
 * 只有真正变化时才 abort 在途请求并通知订阅者；同键更新直接返回 false，
 * 避免路由 query 回写（version 解析后 replaceState）造成重复清理。
 */
export function applyWorkContext(next: WorkContext): boolean {
    const normalized: WorkContext = {
        source: next.source,
        routeProjectId: next.routeProjectId,
        projectId: next.projectId,
        versionId: next.versionId ?? null,
        local: next.local,
    }
    if (sameContext(currentContext, normalized)) {
        currentContext = normalized
        return false
    }
    const previous = currentContext
    currentContext = normalized
    // 先换新信号再通知：订阅者若立刻发请求，拿到的是新上下文的信号
    const oldController = contextController
    contextController = new AbortController()
    oldController.abort()
    for (const listener of listeners) {
        try {
            listener(currentContext, previous)
        } catch (error) {
            console.error('[workContext] 上下文订阅回调失败', error)
        }
    }
    return true
}

/** 订阅上下文变化；返回取消订阅函数 */
export function onWorkContextChange(listener: ContextListener): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/**
 * 合并多个 AbortSignal：任一 abort 都取消请求。
 * 优先用原生 `AbortSignal.any`，避免给长生命周期的上下文信号累积监听器；
 * 老浏览器没有该 API 时退化为“只监听显式 signal”，上下文切换仍会通过
 * sectionStore/bookmarkStore 的 resetSession 清空结果，不会回填。
 */
export function combineSignals(...signals: Array<AbortSignal | null | undefined>): AbortSignal | undefined {
    const valid = signals.filter((signal): signal is AbortSignal => Boolean(signal))
    if (!valid.length) return undefined
    if (valid.length === 1) return valid[0]
    const anySignal = (AbortSignal as unknown as { any?: (items: AbortSignal[]) => AbortSignal }).any
    if (typeof anySignal === 'function') return anySignal(valid)
    return valid[0]
}

/** 测试/远程桥：读取初始上下文（环境变量推导结果） */
export function getInitialWorkContext(): WorkContext {
    return { ...initialContext }
}
