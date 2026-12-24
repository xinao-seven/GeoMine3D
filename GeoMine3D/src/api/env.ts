/**
 * Vite 环境变量读取（二期 U02）。
 *
 * 为什么单独抽一层：项目上下文（source + projectId + versionId）与 Java 客户端
 * 都要读取同一批 `VITE_*` 配置。集中在这里可以避免 `javaClient` 与
 * `workContext` 互相 import 形成循环依赖。
 *
 * 兼容性约定：首版 `.env.java` 的 `VITE_SECTION_SOURCE`、`VITE_JAVA_PROJECT_ID`、
 * `VITE_JAVA_VERSION_ID` 继续作为“未在路由中指定上下文”时的默认值；
 * 旧脚本只改 URL（/workspace/local）也能得到与首版一致的行为。
 */

/**
 * 读取配置项并去空白。
 * 交付静态构建可先加载 `/runtime-config.js` 注入 `window.__GEOMINE_RUNTIME_CONFIG__`，
 * 运行时配置优先于构建期 `import.meta.env`，避免把管理员口令打进 JS 包。
 */
export function readEnv(key: string): string {
    const config: Record<string, string | undefined> = {
        VITE_JAVA_API_BASE: import.meta.env.VITE_JAVA_API_BASE,
        VITE_JAVA_PROJECT_ID: import.meta.env.VITE_JAVA_PROJECT_ID,
        VITE_JAVA_VERSION_ID: import.meta.env.VITE_JAVA_VERSION_ID,
        VITE_SECTION_SOURCE: import.meta.env.VITE_SECTION_SOURCE,
        VITE_DEBUG_UI: import.meta.env.VITE_DEBUG_UI,
    }
    if (!Object.hasOwn(config, key)) return ''
    if (typeof window !== 'undefined') {
        const runtime = (window as unknown as { __GEOMINE_RUNTIME_CONFIG__?: Record<string, unknown> })
            .__GEOMINE_RUNTIME_CONFIG__
        const value = runtime?.[key]
        if (typeof value === 'string' && value.trim()) return value.trim()
    }
    const value = config[key]
    return typeof value === 'string' ? value.trim() : ''
}

/** Java 接口根路径：开发环境走 Vite 代理 `/java-api` → `http://127.0.0.1:18080/api` */
const apiPath = readEnv('VITE_JAVA_API_BASE').replace(/\/+$/, '')
export const JAVA_API_BASE = /^\/(?!\/)[a-zA-Z0-9_./-]+$/.test(apiPath) ? apiPath : '/java-api/v1'

/**
 * 默认数据源：交付版唯一业务来源是 Java。
 * 只有显式配置 `VITE_SECTION_SOURCE=fixture` 才进入冻结夹具（开发/验收用），
 * 未配置或配置为 `java` 都按 Java 处理。
 */
const SECTION_SOURCE_RAW = readEnv('VITE_SECTION_SOURCE').toLowerCase()
export const ENV_SECTION_SOURCE: 'java' | 'fixture' =
    SECTION_SOURCE_RAW === 'fixture' ? 'fixture' : 'java'

/** 环境变量里的默认 Java 项目 ID（旧入口 / 本地演示使用） */
export const ENV_JAVA_PROJECT_ID = readEnv('VITE_JAVA_PROJECT_ID')

/** 环境变量里的默认固定版本 ID（可空；空时由项目 activeVersionId 解析） */
export const ENV_JAVA_VERSION_ID = readEnv('VITE_JAVA_VERSION_ID')
