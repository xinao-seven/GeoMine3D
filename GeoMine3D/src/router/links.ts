/**
 * 二期路由链接构造（U02）。
 * 统一在这里拼 `?version=`，避免各页面手写字符串导致版本深链丢失。
 * 版本为空时不追加 query，保持首版干净 URL 的习惯。
 *
 * P6f：白底出图地址只由调用方按契约直接输入或旧 URL 规范化跳转生成，
 * 工作台与其它 UI 不再构造 `/thesis/...` 链接（已移除 thesisLink）。
 */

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

/** 建模任务 */
export function modelingLink(projectId: string, versionId?: string | null) {
    return withVersion(`/projects/${encodeURIComponent(projectId)}/modeling`, versionId)
}
