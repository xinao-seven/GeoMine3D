/**
 * 二期路由链接构造（U02）。
 * 统一在这里拼 `?version=`，避免各页面手写字符串导致版本深链丢失。
 * 版本为空时不追加 query，保持首版干净 URL 的习惯。
 *
 * P6f：白底出图地址只由调用方按契约直接输入或旧 URL 规范化跳转生成，
 * 工作台与其它 UI 不再构造 `/thesis/...` 链接（已移除 thesisLink）。
 *
 * P7a：交付首页（`/`、`/projects`、未知路由、已清项目深链）统一落到这里，
 * 把演示项目与固定版本口径集中在一处，路由与上下文校验共用。
 */

import { ENV_JAVA_PROJECT_ID, ENV_JAVA_VERSION_ID, ENV_SECTION_SOURCE } from '@/api/env'

/** 交付演示项目：唯一保留的正式项目（锦界煤矿三维地质模型）。 */
export const DELIVERED_DEMO_PROJECT_ID = '7'

/** 交付首页：夹具开发环境保留 `/workspace/local`，其余回 Java 演示项目。 */
export function deliveredHomePath(): string {
    if (ENV_SECTION_SOURCE === 'fixture') return '/workspace/local'
    return workspaceLink(ENV_JAVA_PROJECT_ID || DELIVERED_DEMO_PROJECT_ID, ENV_JAVA_VERSION_ID || null)
}

function withVersion(path: string, versionId?: string | null) {
    const version = String(versionId ?? '').trim()
    return version ? `${path}?version=${encodeURIComponent(version)}` : path
}

/** 项目中心 */
export function projectsLink() {
    return '/projects'
}

/** 总览大屏已并入 V2 工作台「统计」模块（P2）；旧链接仍指向同项目/版本。 */
export function statisticsLink(projectId: string, versionId?: string | null) {
    const path = withVersion(`/workspace/${encodeURIComponent(projectId)}`, versionId)
    return `${path}${path.includes('?') ? '&' : '?'}mode=statistics`
}

/** 兼容旧调用名：大屏生成器在 P2 已删除，统一转为工作台统计模块。 */
export function overviewLink(projectId: string, versionId?: string | null) {
    return statisticsLink(projectId, versionId)
}

/** 分析工作台 */
export function workspaceLink(projectId: string, versionId?: string | null) {
    return withVersion(`/workspace/${encodeURIComponent(projectId)}`, versionId)
}
