/**
 * 建模任务 API（二期 U04，M03 契约）。
 *
 * 与普通 JSON 接口的差异：
 * 1. 提交是 multipart（双表 + 可选支持表 + paramsJson），用 XHR 才能拿到
 *    浏览器真实的上传进度；鉴权沿用 `javaLogin()` 的 JWT。
 * 2. 进度是 SSE，但 `EventSource` 不能携带 Authorization，因此用 `javaFetch`
 *    发一个带 Bearer 的 GET，再手工读取 `ReadableStream` 解析 SSE 帧。
 * 3. 断线恢复由调用方（modelingStore）负责：本模块只报告 `onClose`/`onError`，
 *    不在 API 层偷偷重连，避免切页后仍有余留连接。
 */
import type {
    ModelingTaskEvent,
    ModelingTaskPageMeta,
    ModelingTaskView,
    SubmitModelingInput,
} from '@/types/modeling'
import { MODELING_CONTRACT_VERSION, MODELING_DEPTH_CONVENTION } from '@/types/modeling'
import { ApiError, isAbortError } from './errors'
import { JAVA_API_BASE, javaFetch, javaLogin, javaRequest, javaRequestPage } from './javaClient'
import { combineSignals } from './workContext'
import { isModelingMockEnabled, mockJavaFetch } from './modelingMock'

function taskBase(projectId: string): string {
    return `/projects/${encodeURIComponent(projectId)}/modeling-tasks`
}

/** 构造 multipart 请求体；字段名严格按 M03 契约。 */
export function buildModelingFormData(input: SubmitModelingInput): FormData {
    const form = new FormData()
    form.append('locationFile', input.locationFile, input.locationFile.name)
    form.append('strataFile', input.strataFile, input.strataFile.name)
    if (input.supportFile) {
        // 通用支持表别名等价于 terrainSupportFile；二者只出现一个
        form.append('supportFile', input.supportFile, input.supportFile.name)
    }
    form.append('paramsJson', JSON.stringify(input.parameters))
    form.append('contractVersion', input.contractVersion || MODELING_CONTRACT_VERSION)
    form.append('depthConvention', input.depthConvention || MODELING_DEPTH_CONVENTION)
    const label = (input.label || '').trim()
    if (label) form.append('label', label)
    return form
}

interface SubmitOptions {
    onUploadProgress?: (percent: number) => void
    signal?: AbortSignal
}

/** 解析错误响应体，保留 M01 的 `details` 供诊断表展示。 */
function errorFromBody(path: string, status: number, body: any): ApiError {
    return new ApiError({
        status,
        code: body?.code ?? null,
        traceId: body?.traceId ?? null,
        detail: body?.message ?? body?.code ?? `HTTP ${status}`,
        details: body?.details ?? null,
        path,
    })
}

/** 真实上传：XHR 提供 upload.onprogress；响应仍是 `{data}` 信封。 */
function submitViaXhr(
    path: string,
    form: FormData,
    options: SubmitOptions,
): Promise<ModelingTaskView> {
    return new Promise<ModelingTaskView>((resolve, reject) => {
        void (async () => {
            let token: string
            try {
                token = await javaLogin()
            } catch (error) {
                reject(error)
                return
            }
            const xhr = new XMLHttpRequest()
            xhr.open('POST', `${JAVA_API_BASE}${path}`)
            xhr.setRequestHeader('Accept', 'application/json')
            xhr.setRequestHeader('Authorization', `Bearer ${token}`)

            let aborted = false
            const onAbort = () => {
                aborted = true
                xhr.abort()
            }
            options.signal?.addEventListener('abort', onAbort, { once: true })

            xhr.upload.onprogress = event => {
                if (!event.lengthComputable) return
                const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)))
                options.onUploadProgress?.(percent)
            }
            xhr.onerror = () => {
                options.signal?.removeEventListener('abort', onAbort)
                reject(new ApiError({ kind: 'network', path, detail: '上传连接失败' }))
            }
            xhr.onabort = () => {
                options.signal?.removeEventListener('abort', onAbort)
                reject(aborted
                    ? new ApiError({ kind: 'aborted', path })
                    : new ApiError({ kind: 'network', path, detail: '上传被浏览器中断' }))
            }
            xhr.onload = () => {
                options.signal?.removeEventListener('abort', onAbort)
                let body: any = null
                try { body = JSON.parse(xhr.responseText || 'null') } catch { body = null }
                if (xhr.status < 200 || xhr.status >= 300) {
                    reject(errorFromBody(path, xhr.status, body))
                    return
                }
                if (!body || !('data' in body)) {
                    reject(new ApiError({ status: xhr.status, detail: '响应不是 {data} 信封', path }))
                    return
                }
                options.onUploadProgress?.(100)
                resolve(body.data as ModelingTaskView)
            }
            xhr.send(form)
        })()
    })
}

/** 提交建模任务（202 + 任务快照）。 */
export async function submitModelingTask(
    projectId: string,
    input: SubmitModelingInput,
    options: SubmitOptions = {},
): Promise<ModelingTaskView> {
    const path = taskBase(projectId)
    const form = buildModelingFormData(input)
    if (isModelingMockEnabled()) {
        options.onUploadProgress?.(0)
        const response = await mockJavaFetch(path, { method: 'POST', body: form })
        options.onUploadProgress?.(100)
        if (!response) throw new ApiError({ status: 404, detail: 'mock 未处理提交接口', path })
        const body = await response.json().catch(() => null)
        if (!response.ok) throw errorFromBody(path, response.status, body)
        return body?.data as ModelingTaskView
    }
    return submitViaXhr(path, form, options)
}

/** 任务列表（分页；状态过滤由调用方决定传 `status` 还是前端过滤）。 */
export async function listModelingTasks(
    projectId: string,
    options: { status?: string; page?: number; pageSize?: number; signal?: AbortSignal } = {},
): Promise<{ items: ModelingTaskView[]; meta: ModelingTaskPageMeta }> {
    const params = new URLSearchParams()
    if (options.status) params.set('status', options.status)
    params.set('page', String(options.page ?? 1))
    params.set('pageSize', String(options.pageSize ?? 20))
    return javaRequestPage<ModelingTaskView>(`${taskBase(projectId)}?${params.toString()}`, {
        signal: options.signal,
    })
}

/** 任务详情（状态、阶段、诊断、engineProfile、版本引用）。 */
export async function getModelingTask(
    projectId: string,
    taskId: string,
    signal?: AbortSignal,
): Promise<ModelingTaskView> {
    return javaRequest<ModelingTaskView>(
        `${taskBase(projectId)}/${encodeURIComponent(taskId)}`,
        { signal },
    )
}

/** 用原输入重试失败任务；返回新 attempt。 */
export async function retryModelingTask(
    projectId: string,
    taskId: string,
): Promise<ModelingTaskView> {
    return javaRequest<ModelingTaskView>(
        `${taskBase(projectId)}/${encodeURIComponent(taskId)}/retry`,
        { method: 'POST' },
    )
}

export interface ModelingStreamHandlers {
    /** progress 事件；终态前也可能收到当前快照 */
    onSnapshot?: (event: ModelingTaskEvent) => void
    /** done / failed 终态事件 */
    onTerminal?: (event: ModelingTaskEvent, kind: 'done' | 'failed') => void
    /** 连接层错误（HTTP 非 2xx、SSE error 事件、解析失败） */
    onError?: (message: string) => void
    /** 流结束但没有收到终态事件（用于 store 重连或降级轮询） */
    onClose?: () => void
}

export interface ModelingStreamSubscription {
    close: () => void
}

function parseEventBlock(block: string): { event: string; data: string } | null {
    let event = 'message'
    const dataLines: string[] = []
    for (const rawLine of block.split('\n')) {
        const line = rawLine.replace(/\r$/, '')
        if (!line || line.startsWith(':')) continue
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
    }
    if (!dataLines.length) return null
    return { event, data: dataLines.join('\n') }
}

/**
 * 订阅 M03 SSE。
 * 使用 fetch 流而不是 EventSource：EventSource 无法设置 Authorization，
 * 而 Java 接口统一要求 Bearer。
 */
export function subscribeModelingTaskEvents(
    projectId: string,
    taskId: string,
    handlers: ModelingStreamHandlers = {},
    signal?: AbortSignal,
): ModelingStreamSubscription {
    const controller = new AbortController()
    const combined = combineSignals(controller.signal, signal)
    let closed = false
    let terminal = false
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

    const close = () => {
        closed = true
        controller.abort()
        void reader?.cancel().catch(() => { /* 已关闭 */ })
        reader = null
    }

    void (async () => {
        try {
            const path = `${taskBase(projectId)}/${encodeURIComponent(taskId)}/events`
            const response = await javaFetch(path, {
                headers: { Accept: 'text/event-stream' },
                signal: combined,
            })
            if (!response.ok) {
                const body = await response.json().catch(() => null)
                handlers.onError?.(body?.message || `SSE 连接失败（HTTP ${response.status}）`)
                return
            }
            if (!response.body) {
                handlers.onError?.('浏览器不支持流式响应，无法读取任务进度')
                return
            }
            reader = response.body.getReader()
            const decoder = new TextDecoder('utf-8')
            let buffer = ''
            while (!closed) {
                const { value, done } = await reader.read()
                if (done) break
                buffer += decoder.decode(value, { stream: true })
                buffer = buffer.replace(/\r\n/g, '\n')
                let boundary = buffer.indexOf('\n\n')
                while (boundary >= 0) {
                    const block = buffer.slice(0, boundary)
                    buffer = buffer.slice(boundary + 2)
                    const frame = parseEventBlock(block)
                    if (frame) dispatch(frame)
                    if (closed || terminal) return
                    boundary = buffer.indexOf('\n\n')
                }
            }
            if (!closed && !terminal) handlers.onClose?.()
        } catch (error) {
            if (closed || isAbortError(error)) return
            handlers.onError?.(error instanceof Error ? error.message : '任务进度连接异常')
        } finally {
            if (!closed && !terminal) {
                // 流被服务端正常结束（例如 3 分钟 SSE 超时）也通知调用方重连
                handlers.onClose?.()
            }
        }
    })()

    function dispatch(frame: { event: string; data: string }) {
        if (frame.event === 'progress') {
            try {
                handlers.onSnapshot?.(JSON.parse(frame.data) as ModelingTaskEvent)
            } catch {
                handlers.onError?.('任务进度帧不是合法 JSON')
            }
            return
        }
        if (frame.event === 'done' || frame.event === 'failed') {
            terminal = true
            let event: ModelingTaskEvent
            try {
                event = JSON.parse(frame.data) as ModelingTaskEvent
            } catch {
                handlers.onError?.('任务终态帧不是合法 JSON')
                close()
                return
            }
            handlers.onTerminal?.(event, frame.event)
            close()
            return
        }
        if (frame.event === 'error') {
            handlers.onError?.(frame.data || '任务不存在或已被删除')
            close()
        }
    }

    return { close }
}
