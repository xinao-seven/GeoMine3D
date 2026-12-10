/**
 * 建模任务状态（二期 U04）。
 *
 * 职责边界：
 * - 任务列表、当前任务、上传进度、SSE 连接状态集中在 store，页面组件只做展示；
 * - SSE 断开时按“重连 3 次 → 3 s 轮询”降级（U01 设计稿 §4.4）；
 * - 切项目/离开页面必须 `stop()`，避免旧任务的流继续回填。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
    ModelingParameters,
    ModelingTaskEvent,
    ModelingTaskPageMeta,
    ModelingTaskView,
    SubmitModelingInput,
} from '@/types/modeling'
import { MODELING_CONTRACT_VERSION, MODELING_DEPTH_CONVENTION } from '@/types/modeling'
import {
    getModelingTask,
    listModelingTasks,
    retryModelingTask,
    submitModelingTask,
    subscribeModelingTaskEvents,
    type ModelingStreamSubscription,
} from '@/api/modeling'
import { ApiError, describeApiError, isAbortError, type ApiErrorPresentation } from '@/api/errors'
import { collectTaskDiagnostics, rowsFromErrorDetails, type DiagnosticRow } from '@/utils/modelingDiagnostics'

export type ModelingTaskFilter = 'ALL' | 'ACTIVE' | 'FAILED' | 'SUCCEEDED'
export type ModelingStreamState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'polling'

const MAX_RECONNECT = 3
const POLL_INTERVAL = 3000

function isActiveTask(task: ModelingTaskView | null | undefined): boolean {
    return task?.status === 'PENDING' || task?.status === 'RUNNING'
}

export const useModelingStore = defineStore('modeling', () => {
    const projectId = ref('')
    const tasks = ref<ModelingTaskView[]>([])
    const meta = ref<ModelingTaskPageMeta>({ page: 1, pageSize: 20, total: 0 })
    const filter = ref<ModelingTaskFilter>('ALL')
    const selectedId = ref<string | null>(null)
    const listLoading = ref(false)
    const listError = ref<ApiErrorPresentation | null>(null)

    const submitting = ref(false)
    const uploadPercent = ref(0)
    const submitError = ref<ApiErrorPresentation | null>(null)
    const submitRows = ref<DiagnosticRow[]>([])
    const actionError = ref<ApiErrorPresentation | null>(null)
    const retryingId = ref<string | null>(null)

    const streamState = ref<ModelingStreamState>('idle')
    const streamNote = ref('')
    let stream: ModelingStreamSubscription | null = null
    let streamTaskId: string | null = null
    let reconnectTimer: number | null = null
    let pollTimer: number | null = null
    let reconnectAttempts = 0

    const selectedTask = computed<ModelingTaskView | null>(() => {
        if (selectedId.value) {
            const found = tasks.value.find(task => task.id === selectedId.value)
            if (found) return found
        }
        return tasks.value[0] ?? null
    })

    const visibleTasks = computed(() => {
        switch (filter.value) {
            case 'ACTIVE': return tasks.value.filter(task => isActiveTask(task))
            case 'FAILED': return tasks.value.filter(task => task.status === 'FAILED')
            case 'SUCCEEDED': return tasks.value.filter(task => task.status === 'SUCCEEDED')
            default: return tasks.value
        }
    })

    const activeTask = computed(() => tasks.value.find(task => isActiveTask(task)) ?? null)

    /** 当前展示的诊断：本次提交被 422 拒绝时优先展示错误明细，其次是任务详情。 */
    const diagnostics = computed(() => {
        if (submitError.value) {
            return {
                rows: submitRows.value,
                errorCount: submitRows.value.filter(row => row.severity === 'ERROR').length,
                warningCount: submitRows.value.filter(row => row.severity === 'WARNING').length,
                stderrTail: '',
                truncatedHint: submitRows.value.length
                    ? '本次提交未创建任务，诊断来自 422 错误信封。'
                    : null,
            }
        }
        if (selectedTask.value) return collectTaskDiagnostics(selectedTask.value)
        return {
            rows: [],
            errorCount: 0,
            warningCount: 0,
            stderrTail: '',
            truncatedHint: null,
        }
    })

    function updateTask(next: ModelingTaskView) {
        const index = tasks.value.findIndex(task => task.id === next.id)
        if (index >= 0) {
            const copy = tasks.value.slice()
            copy[index] = { ...tasks.value[index], ...next }
            tasks.value = copy
        } else {
            tasks.value = [next, ...tasks.value]
            meta.value = { ...meta.value, total: meta.value.total + 1 }
        }
    }

    function mergeEvent(event: ModelingTaskEvent) {
        const current = tasks.value.find(task => task.id === event.id)
        if (!current) {
            // 列表尚未包含该任务（例如直接打开详情）：稍后由详情请求补齐
            return
        }
        updateTask({
            ...current,
            status: event.status,
            stage: event.stage,
            progress: event.progress,
            // 引擎子阶段的文字进度也要随 SSE 更新；事件缺省时保留详情已取到的值。
            message: event.message ?? current.message,
            attemptNo: event.attemptNo,
            retryable: event.retryable,
            versionId: event.versionId ?? current.versionId,
            importRunId: event.importRunId ?? current.importRunId,
            traceId: event.traceId ?? current.traceId,
            updatedAt: event.updatedAt ?? current.updatedAt,
        })
    }

    function clearTimers() {
        if (reconnectTimer !== null) {
            window.clearTimeout(reconnectTimer)
            reconnectTimer = null
        }
        if (pollTimer !== null) {
            window.clearInterval(pollTimer)
            pollTimer = null
        }
    }

    function closeStream() {
        stream?.close()
        stream = null
        streamTaskId = null
    }

    function stop() {
        clearTimers()
        closeStream()
        streamState.value = 'idle'
        streamNote.value = ''
        reconnectAttempts = 0
    }

    function reset(nextProjectId = '') {
        stop()
        projectId.value = nextProjectId
        tasks.value = []
        meta.value = { page: 1, pageSize: 20, total: 0 }
        selectedId.value = null
        listError.value = null
        submitError.value = null
        submitRows.value = []
        actionError.value = null
        uploadPercent.value = 0
    }

    function messageOf(error: unknown): string {
        if (error instanceof ApiError) return error.detail || error.message
        return error instanceof Error ? error.message : String(error)
    }

    /** 订阅当前任务；连接失败按设计稿降级。 */
    function connect(taskId: string) {
        const task = tasks.value.find(item => item.id === taskId)
        if (!task || !isActiveTask(task)) {
            streamState.value = 'idle'
            return
        }
        closeStream()
        streamTaskId = taskId
        streamState.value = reconnectAttempts > 0 ? 'reconnecting' : 'connecting'
        streamNote.value = reconnectAttempts > 0 ? `正在重连（第 ${reconnectAttempts + 1} 次）` : '正在连接任务进度…'
        stream = subscribeModelingTaskEvents(projectId.value, taskId, {
            onSnapshot: event => {
                streamState.value = 'open'
                streamNote.value = 'SSE 已连接，进度实时刷新'
                reconnectAttempts = 0
                mergeEvent(event)
            },
            onTerminal: event => {
                streamState.value = 'idle'
                streamNote.value = ''
                reconnectAttempts = 0
                mergeEvent(event)
                void finalize(taskId)
            },
            onError: reason => handleStreamIssue(taskId, reason),
            onClose: () => handleStreamIssue(taskId, 'SSE 连接结束'),
        })
    }

    /** 断线：先重连，连续 3 次失败后退化为 3 s 轮询。 */
    function handleStreamIssue(taskId: string, reason: string) {
        if (streamTaskId !== taskId) return
        const task = tasks.value.find(item => item.id === taskId)
        if (!task || !isActiveTask(task)) {
            streamState.value = 'idle'
            return
        }
        if (reconnectTimer !== null || pollTimer !== null) return
        reconnectAttempts += 1
        if (reconnectAttempts <= MAX_RECONNECT) {
            streamState.value = 'reconnecting'
            streamNote.value = `${reason}；第 ${reconnectAttempts} 次重连…`
            reconnectTimer = window.setTimeout(() => {
                reconnectTimer = null
                connect(taskId)
            }, 1500)
            return
        }
        streamState.value = 'polling'
        streamNote.value = `${reason}；已降级为 3 秒轮询`
        startPolling(taskId)
    }

    function startPolling(taskId: string) {
        if (pollTimer !== null) return
        pollTimer = window.setInterval(() => {
            const task = tasks.value.find(item => item.id === taskId)
            if (!task || !isActiveTask(task)) {
                clearTimers()
                streamState.value = 'idle'
                return
            }
            void finalize(taskId, false)
        }, POLL_INTERVAL)
    }

    /** 回读任务详情：终态后补全诊断、版本与 engineProfile。 */
    async function finalize(taskId: string, reloadList = true) {
        try {
            const fresh = await getModelingTask(projectId.value, taskId)
            updateTask(fresh)
            if (!isActiveTask(fresh)) {
                clearTimers()
                streamState.value = 'idle'
                streamNote.value = ''
                closeStream()
                if (reloadList) void loadTasks(false)
            }
        } catch (error) {
            if (!isAbortError(error)) {
                streamNote.value = `任务详情读取失败：${messageOf(error)}`
            }
        }
    }

    /** 载入任务列表；默认优先选中仍在执行的任务，没有则选最新一条。 */
    async function loadTasks(select = true) {
        if (!projectId.value) return
        listLoading.value = true
        listError.value = null
        try {
            const result = await listModelingTasks(projectId.value, { page: 1, pageSize: 50 })
            tasks.value = result.items
            meta.value = result.meta
            if (select) {
                const active = result.items.find(item => isActiveTask(item))
                const nextId = active?.id ?? result.items[0]?.id ?? null
                selectedId.value = nextId
                if (nextId) {
                    if (active) connect(nextId)
                    else streamState.value = 'idle'
                }
            }
        } catch (error) {
            if (!isAbortError(error)) listError.value = describeApiError(error)
        } finally {
            listLoading.value = false
        }
    }

    /** 切换项目：先释放旧流，再载入新项目任务。 */
    async function setProject(nextProjectId: string) {
        if (projectId.value !== nextProjectId) reset(nextProjectId)
        await loadTasks()
    }

    /** 提交任务；失败时把 422 明细转成诊断表。 */
    async function submit(input: SubmitModelingInput): Promise<ModelingTaskView | null> {
        if (!projectId.value) return null
        submitting.value = true
        uploadPercent.value = 0
        submitError.value = null
        submitRows.value = []
        actionError.value = null
        try {
            const task = await submitModelingTask(projectId.value, input, {
                onUploadProgress: percent => { uploadPercent.value = percent },
            })
            // 上传与后台执行分开：上传到 100% 只代表文件已收到，任务仍在异步推进
            uploadPercent.value = 100
            updateTask(task)
            selectedId.value = task.id
            reconnectAttempts = 0
            connect(task.id)
            return task
        } catch (error) {
            if (!isAbortError(error)) {
                submitError.value = describeApiError(error)
                if (error instanceof ApiError) submitRows.value = rowsFromErrorDetails(error.details)
                // 422 不创建任务行，但列表里可能已有历史任务；保持当前选中不变
            }
            return null
        } finally {
            submitting.value = false
        }
    }

    /** 选中任务；若仍在执行则接管 SSE。 */
    async function selectTask(taskId: string) {
        selectedId.value = taskId
        actionError.value = null
        // 选中历史任务意味着用户已离开“本次提交失败”的上下文
        submitError.value = null
        submitRows.value = []
        clearTimers()
        closeStream()
        reconnectAttempts = 0
        const task = tasks.value.find(item => item.id === taskId)
        if (task && isActiveTask(task)) {
            connect(taskId)
            return
        }
        streamState.value = 'idle'
        streamNote.value = ''
        // 列表项已经包含完整快照；仍回读一次，确保诊断/版本是最新的
        void finalize(taskId, false)
    }

    /** 重试失败任务：创建新 attempt 并自动选中。 */
    async function retry(taskId: string): Promise<ModelingTaskView | null> {
        if (!projectId.value) return null
        retryingId.value = taskId
        actionError.value = null
        submitError.value = null
        submitRows.value = []
        try {
            const task = await retryModelingTask(projectId.value, taskId)
            updateTask(task)
            selectedId.value = task.id
            reconnectAttempts = 0
            connect(task.id)
            return task
        } catch (error) {
            if (!isAbortError(error)) actionError.value = describeApiError(error)
            return null
        } finally {
            retryingId.value = null
        }
    }

    /** 手动刷新当前任务。 */
    async function refresh(taskId?: string) {
        const id = taskId || selectedTask.value?.id
        if (!id) {
            await loadTasks()
            return
        }
        await finalize(id, false)
    }

    /** 当前选中任务的参数（新建表单默认回填最近一次参数）。 */
    function lastParameters(): ModelingParameters | null {
        return selectedTask.value?.parameters ?? null
    }

    return {
        // 状态
        projectId,
        tasks,
        meta,
        filter,
        selectedId,
        selectedTask,
        visibleTasks,
        activeTask,
        listLoading,
        listError,
        submitting,
        uploadPercent,
        submitError,
        submitRows,
        actionError,
        retryingId,
        streamState,
        streamNote,
        diagnostics,
        // 动作
        reset,
        stop,
        loadTasks,
        setProject,
        submit,
        selectTask,
        retry,
        refresh,
        finalize,
        lastParameters,
        // 供模板显示契约常量
        contractVersion: MODELING_CONTRACT_VERSION,
        depthConvention: MODELING_DEPTH_CONVENTION,
    }
})
