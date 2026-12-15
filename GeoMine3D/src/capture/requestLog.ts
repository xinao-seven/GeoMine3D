/**
 * 白底出图请求记录（P6f）。
 *
 * 只在白底页面打开记录作用域，`javaClient` 每次实际发送请求时调用
 * `recordJavaRequest`。记录内容用于 provenance.requests：
 * - 方法、Java API 逻辑路径（/api/v1/...）与浏览器客户端路径（/java-api/v1/...）；
 * - 仅保留非敏感参数：Authorization 头、登录凭据与 token/password 字段一律脱敏，
 *   不进入地址、日志或 provenance。
 *
 * 未打开记录作用域时调用是空操作，不影响工作台/其他页面的请求开销。
 */

export interface CaptureRequestRecord {
    method: string
    /** Java API 逻辑路径，例如 /api/v1/projects/7/analysis/section */
    path: string
    /** 浏览器实际请求的客户端路径（含开发代理前缀） */
    clientPath: string
    params: Record<string, unknown> | null
    /** 本条记录中被脱敏的字段 */
    redacted: string[]
}

export interface CaptureRequestLog {
    records: CaptureRequestRecord[]
}

const SENSITIVE_KEY = /(authorization|password|passwd|token|secret|credential)/i

let activeLog: CaptureRequestLog | null = null

/** 开始记录；返回的日志句柄交由调用方传给 stop/reset/snapshot。 */
export function startCaptureRequestLog(): CaptureRequestLog {
    const log: CaptureRequestLog = { records: [] }
    activeLog = log
    return log
}

export function stopCaptureRequestLog(log: CaptureRequestLog | null) {
    if (log && activeLog === log) activeLog = null
}

export function resetCaptureRequestLog(log: CaptureRequestLog | null) {
    if (log) log.records.length = 0
}

export function snapshotCaptureRequestLog(log: CaptureRequestLog | null): CaptureRequestRecord[] {
    if (!log) return []
    return log.records.map(record => ({
        ...record,
        params: record.params ? JSON.parse(JSON.stringify(record.params)) : null,
        redacted: [...record.redacted],
    }))
}

function sanitize(input: unknown, redacted: string[], prefix = ''): unknown {
    if (input === null || input === undefined) return null
    if (Array.isArray(input)) {
        return input.map((item, index) => sanitize(item, redacted, `${prefix}[${index}]`))
    }
    if (typeof input === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
            const path = prefix ? `${prefix}.${key}` : key
            if (SENSITIVE_KEY.test(key)) {
                redacted.push(path)
                out[key] = '[REDACTED]'
            } else {
                out[key] = sanitize(value, redacted, path)
            }
        }
        return out
    }
    return input
}

function normalizeBody(body: BodyInit | null | undefined, login: boolean): {
    params: Record<string, unknown> | null
    redacted: string[]
} {
    if (login) return { params: { redacted: true }, redacted: ['credentials'] }
    if (body === null || body === undefined) return { params: null, redacted: [] }
    if (typeof body === 'string') {
        try {
            const parsed = JSON.parse(body)
            const redacted: string[] = []
            const safe = sanitize(parsed, redacted)
            return {
                params: safe && typeof safe === 'object' && !Array.isArray(safe)
                    ? safe as Record<string, unknown>
                    : { body: safe },
                redacted,
            }
        } catch {
            // 非 JSON 文本不记录原文，避免把意外凭据写进 provenance
            return { params: { text: '[REDACTED_NON_JSON]', length: body.length }, redacted: ['body'] }
        }
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
        return { params: { multipart: true, fields: [...body.keys()] }, redacted: ['multipart-body'] }
    }
    return { params: { body: '[UNRECORDED_BODY]' }, redacted: ['body'] }
}

export function recordJavaRequest(input: {
    method?: string
    path: string
    body?: BodyInit | null
    /** 浏览器侧 API 前缀，例如 /java-api/v1 */
    clientBase?: string
    /** 登录接口：请求体只记 {redacted:true} */
    login?: boolean
}) {
    if (!activeLog) return
    const method = String(input.method || 'GET').toUpperCase()
    const rawPath = String(input.path || '')
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
    const logicalPath = ` /api/v1${normalizedPath}`.trim()
    const clientBase = String(input.clientBase || '').replace(/\/+$/, '')
    const { params, redacted } = normalizeBody(input.body, Boolean(input.login))
    activeLog.records.push({
        method,
        path: logicalPath,
        clientPath: `${clientBase}${normalizedPath}`,
        params,
        redacted,
    })
}
