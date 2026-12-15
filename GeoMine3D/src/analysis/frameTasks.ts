/**
 * 帧级任务队列（P6d 性能）：同一帧只执行一个重任务，按优先级排序并合并同键任务。
 *
 * 结果应用时同时触发三项较重的响应式工作：主剖面 ECharts 重建、选层厚度重采样/重绘、
 * 三维填充面网格重建。若在同一帧同步执行，会叠加成 35–50 ms 的长任务导致掉帧。
 * 这里用单一 rAF 循环每帧只跑一个任务：主图优先，其次三维填充，最后厚度曲线，
 * 三项在连续三帧内完成（本机 60fps 下约 30–50 ms，仍满足响应→图表 p95 ≤ 100 ms），
 * 且每帧主线程阻塞显著低于 33 ms。
 */
export interface FrameTaskOptions {
    /** 越小越优先（默认 10） */
    priority?: number
}

interface FrameTaskEntry {
    key: string
    fn: () => void
    priority: number
    seq: number
}

const queue = new Map<string, FrameTaskEntry>()
let rafId = 0
let seqCounter = 0
let installed = false

function runFrame() {
    rafId = 0
    if (!queue.size) return
    let bestKey: string | null = null
    let best: FrameTaskEntry | null = null
    for (const entry of queue.values()) {
        if (!best || entry.priority < best.priority || (entry.priority === best.priority && entry.seq < best.seq)) {
            best = entry
            bestKey = entry.key
        }
    }
    if (best && bestKey) {
        queue.delete(bestKey)
        try {
            best.fn()
        } catch (err) {
            console.error('[frameTasks] task failed', bestKey, err)
        }
    }
    if (queue.size) schedule()
}

function schedule() {
    if (rafId || installed === false && typeof window === 'undefined') return
    rafId = requestAnimationFrame(runFrame)
}

/**
 * 安排一个帧任务；同 key 只保留最后一次调用（覆盖待执行目标）。
 * 不同 key 按 priority 依次在不同帧执行。
 */
export function scheduleFrameTask(key: string, fn: () => void, options: FrameTaskOptions = {}) {
    installed = true
    const existing = queue.get(key)
    queue.set(key, {
        key,
        fn,
        priority: options.priority ?? 10,
        seq: existing ? existing.seq : ++seqCounter,
    })
    schedule()
}

/** 取消某个待执行的帧任务（关工具/切版本/卸载/代次变化时调用） */
export function cancelFrameTask(key: string) {
    queue.delete(key)
}

export function cancelAllFrameTasks(prefix?: string) {
    if (!prefix) {
        queue.clear()
        return
    }
    for (const key of [...queue.keys()]) {
        if (key.startsWith(prefix)) queue.delete(key)
    }
}

/** 诊断：待执行任务键（测试/性能取证用） */
export function pendingFrameTasks(): string[] {
    return [...queue.keys()]
}
