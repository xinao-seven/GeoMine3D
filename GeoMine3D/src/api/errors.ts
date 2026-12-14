/**
 * 统一 HTTP / 网络错误的 UI 语义（二期 U02）。
 *
 * 首版把 Java 错误直接拼成一段字符串，401/403/404 在界面上看起来一样。
 * 二期要求“HTTP 权限错误在 UI 明示（401/403/404 区分提示）”，因此：
 * - `ApiError` 保留状态码、业务码、traceId 与后端原文；
 * - `describeApiError` 把错误翻译成“发生了什么 + 影响 + 下一步”，
 *   供状态面板、剖面/虚拟孔面板和版本解析共用。
 */

export type ApiErrorKind =
    | 'unauthorized'
    | 'forbidden'
    | 'not-found'
    | 'conflict'
    | 'validation'
    | 'payload-too-large'
    | 'timeout'
    | 'network'
    | 'server'
    | 'aborted'
    | 'unknown'

export interface ApiErrorPresentation {
    kind: ApiErrorKind
    /** 短标题，例如“无权限（403）” */
    title: string
    /** 说明影响与下一步 */
    message: string
    /** 建议动作文案；空字符串表示不需要额外动作 */
    action: string
    status: number | null
    code: string | null
    traceId: string | null
    /** 后端原始 message / details，排障用 */
    detail: string | null
    /** 是否值得让用户点“重试” */
    retryable: boolean
}

/** 带 HTTP 语义的错误；Java 请求与夹具请求共用 */
export class ApiError extends Error {
    readonly status: number | null
    readonly code: string | null
    readonly traceId: string | null
    readonly detail: string | null
    readonly kind: ApiErrorKind
    /** 后端字段级明细（M01 建模诊断、W2 导入问题等）；非数组时为 null */
    readonly details: unknown

    constructor(input: {
        status?: number | null
        code?: string | null
        traceId?: string | null
        detail?: string | null
        path?: string
        kind?: ApiErrorKind
        details?: unknown
    }) {
        const presentation = describeApiError({
            status: input.status ?? null,
            code: input.code ?? null,
            traceId: input.traceId ?? null,
            detail: input.detail ?? null,
            kind: input.kind,
            path: input.path,
        })
        const pathText = input.path ? ` ${input.path}` : ''
        const traceText = input.traceId ? `（traceId ${input.traceId}）` : ''
        // 固定文案只说明类别；后端/上下文的原始原因附在后面，避免面板只剩“参数错误”
        const detailText = input.detail && !presentation.message.includes(input.detail)
            ? `：${input.detail}`
            : ''
        super(`${presentation.title}${pathText}：${presentation.message}${detailText}${traceText}`)
        this.name = 'ApiError'
        this.status = input.status ?? null
        this.code = input.code ?? null
        this.traceId = input.traceId ?? null
        this.detail = input.detail ?? null
        this.details = input.details ?? null
        this.kind = presentation.kind
    }
}

interface DescribeInput {
    status?: number | null
    code?: string | null
    traceId?: string | null
    detail?: string | null
    kind?: ApiErrorKind
    path?: string
}

/** 从 HTTP 状态码推断默认类别；后端业务码可覆盖（如 409 的版本未就绪） */
function kindOfStatus(status: number | null | undefined): ApiErrorKind {
    if (status === 401) return 'unauthorized'
    if (status === 403) return 'forbidden'
    if (status === 404) return 'not-found'
    if (status === 409) return 'conflict'
    if (status === 413) return 'payload-too-large'
    if (status === 408 || status === 504) return 'timeout'
    if (status && status >= 400 && status < 500) return 'validation'
    if (status && status >= 500) return 'server'
    return 'unknown'
}

/**
 * 把错误翻译成界面可读的六态信息。
 * 兼容 `Error`、`DOMException`、`ApiError` 和普通对象，调用方不需要先分类。
 */
export function describeApiError(error: unknown, path?: string): ApiErrorPresentation {
    let status: number | null = null
    let code: string | null = null
    let traceId: string | null = null
    let detail: string | null = null
    let kind: ApiErrorKind | undefined
    let rawName = ''

    if (error && typeof error === 'object') {
        const value = error as Record<string, unknown>
        if (typeof value.status === 'number') status = value.status
        if (typeof value.code === 'string') code = value.code
        if (typeof value.traceId === 'string') traceId = value.traceId
        if (typeof value.detail === 'string') detail = value.detail
        if (typeof value.kind === 'string') kind = value.kind as ApiErrorKind
        if (typeof value.name === 'string') rawName = value.name
        if (!detail && typeof value.message === 'string') detail = value.message
        if (!path && typeof value.path === 'string') path = value.path
    } else if (typeof error === 'string') {
        detail = error
    }

    // 取消请求是正常控制流，不应当作失败提示
    if (rawName === 'AbortError' || code === 'ABORT_ERR') {
        return {
            kind: 'aborted', title: '请求已取消', message: '上下文或操作已切换，旧请求结果不会回填。',
            action: '', status, code, traceId, detail, retryable: false,
        }
    }

    // 浏览器 fetch 断网/跨域失败统一抛 TypeError；超时可能是 TimeoutError
    const networkish = rawName === 'TypeError'
        || rawName === 'TimeoutError'
        || /failed to fetch|networkerror|load failed|fetch failed/i.test(detail ?? '')
    const inferredKind: ApiErrorKind | undefined = networkish
        ? (rawName === 'TimeoutError' ? 'timeout' : 'network')
        : undefined

    const resolvedKind = kind ?? inferredKind ?? kindOfStatus(status)
    const where = path ? `（${path}）` : ''

    switch (resolvedKind) {
        case 'unauthorized':
            return {
                kind: resolvedKind, title: '登录已失效（401）',
                message: `当前请求未携带有效令牌，无法读取 Java 数据${where}。请刷新页面重新登录后再试。`,
                action: '刷新页面', status: status ?? 401, code, traceId, detail, retryable: true,
            }
        case 'forbidden':
            return {
                kind: resolvedKind, title: '无权限（403）',
                message: `当前账号无权访问该项目、版本或执行该操作${where}。请申请权限或切换到有权限的项目。`,
                action: '返回工作台', status: status ?? 403, code, traceId, detail, retryable: false,
            }
        case 'not-found':
            return {
                kind: resolvedKind, title: '未找到（404）',
                message: `项目、版本或对象不存在，也可能无权查看${where}。请确认链接中的项目与版本后重试。`,
                action: '返回工作台', status: status ?? 404, code, traceId, detail, retryable: false,
            }
        case 'conflict':
            return {
                kind: resolvedKind, title: '状态冲突（409）',
                message: `数据当前状态不允许本次操作${where}（例如版本尚未 READY）。请刷新版本状态后重试。`,
                action: '刷新状态', status: status ?? 409, code, traceId, detail, retryable: true,
            }
        case 'payload-too-large':
            return {
                kind: resolvedKind, title: '文件过大（413）',
                message: `上传内容超过服务端限额${where}。请压缩或拆分后重新提交。`,
                action: '', status: status ?? 413, code, traceId, detail, retryable: false,
            }
        case 'validation':
            // M01 建模输入校验：服务端已逐行解析并返回 details，与前端“格式不支持”区分。
            if (code === 'MODELING_INPUT_INVALID') {
                return {
                    kind: resolvedKind, title: `服务端校验失败（${status ?? 422}）`,
                    message: `服务端逐行校验未通过${where}，本次未创建建模任务。`
                        + '请按诊断明细修正表格后重新提交（格式问题请在本地先转换为 .csv 或 .xlsx）。',
                    action: '按诊断修正后重试', status: status ?? 422, code, traceId, detail,
                    retryable: false,
                }
            }
            return {
                kind: resolvedKind, title: `请求被拒绝（${status ?? '参数错误'}）`,
                message: `服务端未接受本次请求${where}。请检查项目、版本与请求参数。`,
                action: '检查后重试', status, code, traceId, detail, retryable: false,
            }
        case 'timeout':
            return {
                kind: resolvedKind, title: '请求超时',
                message: `数据服务在约定时间内没有响应${where}。请稍后重试或检查后端状态。`,
                action: '同源重试', status, code, traceId, detail, retryable: true,
            }
        case 'network':
            return {
                kind: resolvedKind, title: '数据服务不可达',
                message: `无法连接数据服务${where}。请确认后端已启动、网络与代理配置正常。`,
                action: '同源重试', status, code, traceId, detail, retryable: true,
            }
        case 'server':
            if (status === 502 && !traceId) {
                return {
                    kind: resolvedKind, title: '网关错误（502）',
                    message: `网关未收到有效响应${where}。请检查 Java 服务与代理连接后重试。`,
                    action: '同源重试', status, code, traceId, detail, retryable: true,
                }
            }
            return {
                kind: resolvedKind, title: '服务端失败（5xx）',
                message: `数据服务处理本次请求时出错${where}。${traceId ? '请复制 traceId 并联系维护人员。' : '请稍后重试或联系维护人员。'}`,
                action: '同源重试', status: status ?? 500, code, traceId, detail, retryable: true,
            }
        case 'aborted':
            return {
                kind: 'aborted', title: '请求已取消', message: '上下文或操作已切换，旧请求结果不会回填。',
                action: '', status, code, traceId, detail, retryable: false,
            }
        default:
            return {
                kind: 'unknown', title: '读取失败',
                message: detail || `请求未能完成${where}。请稍后重试。`,
                action: '同源重试', status, code, traceId, detail, retryable: true,
            }
    }
}

/** 判断一个错误是否是取消（用于请求流水账与静默处理） */
export function isAbortError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as { name?: unknown; code?: unknown; kind?: unknown }
    return value.name === 'AbortError' || value.code === 'ABORT_ERR' || value.kind === 'aborted'
}

/** 把任意错误转成 ApiError，便于 throw 后统一被 describeApiError 识别 */
export function toApiError(error: unknown, path?: string): ApiError {
    if (error instanceof ApiError) return error
    if (isAbortError(error)) {
        return new ApiError({ kind: 'aborted', path })
    }
    const presentation = describeApiError(error, path)
    const value = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>
    return new ApiError({
        status: typeof value.status === 'number' ? value.status : null,
        code: typeof value.code === 'string' ? value.code : null,
        traceId: typeof value.traceId === 'string' ? value.traceId : null,
        detail: typeof value.message === 'string' ? value.message : presentation.detail,
        kind: presentation.kind,
        path,
    })
}
