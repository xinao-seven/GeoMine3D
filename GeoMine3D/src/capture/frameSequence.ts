/**
 * 帧序列导出 manifest（P6）。
 *
 * 用 P5-3b 的单帧钩子逐帧取 PNG，记录帧号、时间（阶段月份或扫掠耗时）、
 * 当帧参数与 PNG 字节 SHA-256；PNG 与 manifest 同名批次一起下载，便于复现。
 */
export interface FrameSequenceOptions {
    /** auto：优先当前扫掠目标，否则沉陷阶段；settlement：0/3/6/12 月；sweep：剖面/剖切扫掠 */
    mode?: 'auto' | 'settlement' | 'sweep'
    /** 扫掠最大帧数（默认 12，至少 2 帧；包含起点与终点） */
    maxFrames?: number
    /** 是否触发浏览器下载（默认 true） */
    download?: boolean
    /** 只返回能力信息，不执行截图/下载（P5-3b 回归用） */
    dryRun?: boolean
    /** 文件名批次前缀（默认按模式+版本+时间生成） */
    prefix?: string
    /** 单帧等待目标状态与渲染完成的超时（毫秒，默认 15000；P6f 慢帧恢复用） */
    frameTimeoutMs?: number
}

export interface FrameSequenceFrame {
    frameIndex: number
    /** 阶段动画为月份（0/3/6/12）；扫掠为导出耗时毫秒 */
    time: number
    timeUnit: 'months' | 'ms'
    label: string
    file: string
    width: number
    height: number
    sha256: string
    /** 当帧参数（阶段索引/月份/夸大/着色；扫掠目标/值/步长/轴/实际已算参数等） */
    params: Record<string, unknown>
    /** 当帧实际使用的快照键（剖面快照键 / 沉陷阶段键 / 剖切封口构建键） */
    snapshotKey?: string
    /** 捕获状态：仅成功捕获的帧才会生成 PNG 与哈希 */
    status?: 'ok' | 'failed'
    /** 失败原因（超时/取消等）；失败帧不会补用上一帧画面 */
    error?: string
    capturedAt: string
}

export interface FrameSequenceManifest {
    kind: 'frame-sequence'
    mode: 'settlement' | 'sweep'
    target: string
    schemaVersion: 1
    generatedAt: string
    appCommit: string
    projectId: string
    versionId: string
    prefix: string
    frameCount: number
    /** 整批状态：成功/失败/取消 */
    status?: 'ok' | 'failed' | 'cancelled'
    failedFrameIndex?: number | null
    error?: string
    frameTimeoutMs?: number
    /** 导出前位置/游标/播放状态是否已在同会话恢复 */
    restored?: Record<string, unknown> | null
    frames: FrameSequenceFrame[]
    note: string
}

declare const __APP_COMMIT__: string

function resolveCommit(): string {
    return typeof __APP_COMMIT__ !== 'undefined' && __APP_COMMIT__ ? __APP_COMMIT__ : 'dev'
}

export function sanitizePrefixPart(value: string): string {
    return String(value || '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'
}

export function buildSequencePrefix(mode: 'settlement' | 'sweep', versionId: string, now = new Date()): string {
    const stamp = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
    return `frames_${mode}_v${sanitizePrefixPart(versionId || 'unversioned')}_${stamp}`
}

export function buildFrameSequenceManifest(input: {
    mode: 'settlement' | 'sweep'
    target: string
    projectId: string
    versionId: string
    prefix: string
    frames: FrameSequenceFrame[]
    note?: string
    generatedAt?: Date
    status?: 'ok' | 'failed' | 'cancelled'
    failedFrameIndex?: number | null
    error?: string
    frameTimeoutMs?: number
    restored?: Record<string, unknown> | null
}): FrameSequenceManifest {
    const now = input.generatedAt ?? new Date()
    return {
        kind: 'frame-sequence',
        mode: input.mode,
        target: input.target,
        schemaVersion: 1,
        generatedAt: now.toISOString(),
        appCommit: resolveCommit(),
        projectId: input.projectId,
        versionId: input.versionId,
        prefix: input.prefix,
        frameCount: input.frames.length,
        ...(input.status ? { status: input.status } : {}),
        ...(input.failedFrameIndex !== undefined ? { failedFrameIndex: input.failedFrameIndex } : {}),
        ...(input.error ? { error: input.error } : {}),
        ...(input.frameTimeoutMs !== undefined ? { frameTimeoutMs: input.frameTimeoutMs } : {}),
        ...(input.restored !== undefined ? { restored: input.restored } : {}),
        frames: input.frames,
        note: input.note ?? 'PNG 帧与 manifest 同名批次下载；每帧 sha256 为 PNG 文件字节 SHA-256。',
    }
}
