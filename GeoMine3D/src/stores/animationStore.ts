import { defineStore } from 'pinia'
import { reactive } from 'vue'

export type FrameExporter = (options?: Record<string, unknown>) => Promise<unknown>


/** 扫掠目标：三轴剖切平面（clip）或勘探线剖面（section），两者互斥。 */
export type SweepTarget = 'clip' | 'section'

export interface SweepState {
    target: SweepTarget | null
    playing: boolean
    /** 起始值：clip 为场景 clipHeight（世界单位），section 为垂直剖面线偏移（工程米）。 */
    start: number
    end: number
    step: number
    /** 当前值（与 start/end/step 同单位）。 */
    current: number
    /** clip 原始位置；复位时回到此处。 */
    resetValue: number
    /** section 原始 A/B 端点；复位时恢复该剖面线。 */
    originalA: { x: number; y: number } | null
    originalB: { x: number; y: number } | null
    /** 复位请求序号；SceneCanvas 监听并应用复位。 */
    resetSeq: number
    /** 最近一次推进时间戳（性能/节流取证）。 */
    lastStepAt: number
    /** 已推进步数（自动化验收读取）。 */
    steps: number
}

/**
 * 剖面/剖切扫掠动画会话状态（P5-3b）。
 *
 * 只保存可序列化的扫掠参数；实际 rAF 推进与几何/平面更新在 SceneCanvas 中完成，
 * 保持“只改裁剪平面/剖面线，不重建几何”的性能约定。扫掠速度读取个人配置里的
 * animation.speed（默认 1×）。
 */
export const useAnimationStore = defineStore('animation', () => {
    const sweep = reactive<SweepState>({
        target: null,
        playing: false,
        start: 0,
        end: 0,
        step: 0,
        current: 0,
        resetValue: 0,
        originalA: null,
        originalB: null,
        resetSeq: 0,
        lastStepAt: 0,
        steps: 0,
    })

    function configureClip(config: {
        start: number; end: number; step: number; current: number; resetValue?: number
    }) {
        sweep.target = 'clip'
        sweep.playing = false
        sweep.start = config.start
        sweep.end = config.end
        sweep.step = Math.abs(config.step) || 1
        sweep.current = config.current
        sweep.resetValue = config.resetValue ?? config.current
        sweep.originalA = null
        sweep.originalB = null
        sweep.steps = 0
    }

    function configureSection(config: {
        start: number; end: number; step: number
        originalA: { x: number; y: number }
        originalB: { x: number; y: number }
    }) {
        sweep.target = 'section'
        sweep.playing = false
        sweep.start = config.start
        sweep.end = config.end
        sweep.step = Math.abs(config.step) || 1
        sweep.current = 0
        sweep.resetValue = 0
        sweep.originalA = { ...config.originalA }
        sweep.originalB = { ...config.originalB }
        sweep.steps = 0
    }

    function updateSweep(patch: Partial<Pick<SweepState, 'start' | 'end' | 'step'>>) {
        if (typeof patch.start === 'number' && Number.isFinite(patch.start)) sweep.start = patch.start
        if (typeof patch.end === 'number' && Number.isFinite(patch.end)) sweep.end = patch.end
        if (typeof patch.step === 'number' && Number.isFinite(patch.step)) sweep.step = Math.max(1e-6, Math.abs(patch.step))
        // 修改区间后若当前值越界则夹回；步进方向由 start/end 决定。
        const lo = Math.min(sweep.start, sweep.end)
        const hi = Math.max(sweep.start, sweep.end)
        sweep.current = Math.min(hi, Math.max(lo, sweep.current))
    }

    function setPlaying(playing: boolean) {
        if (!sweep.target) {
            sweep.playing = false
            return
        }
        sweep.playing = Boolean(playing)
        if (sweep.playing && sweep.step <= 0) sweep.playing = false
    }

    function requestReset() {
        sweep.playing = false
        sweep.resetSeq += 1
    }

    /** P6c：同屏联动层维护的扫掠基线（原始 A—B）与进度，避免外部直接改 sweep 内部字段 */
    function setSectionOrigin(a: { x: number; y: number }, b: { x: number; y: number }) {
        if (sweep.target !== 'section') return
        sweep.originalA = { ...a }
        sweep.originalB = { ...b }
    }

    function setSectionBaseline(a: { x: number; y: number }, b: { x: number; y: number }) {
        if (sweep.target !== 'section') return
        sweep.originalA = { ...a }
        sweep.originalB = { ...b }
        sweep.current = 0
        sweep.steps = 0
        sweep.resetValue = 0
    }

    function setCurrent(value: number) {
        if (typeof value === 'number' && Number.isFinite(value)) sweep.current = value
    }

    function resetProgress() {
        sweep.playing = false
        sweep.current = 0
        sweep.steps = 0
    }

    /** 关闭工具/切版本时彻底清空扫掠会话（不保留 rAF 状态）。 */
    function clearSweep() {
        sweep.target = null
        sweep.playing = false
        sweep.start = 0
        sweep.end = 0
        sweep.step = 0
        sweep.current = 0
        sweep.resetValue = 0
        sweep.originalA = null
        sweep.originalB = null
        sweep.steps = 0
        sweep.lastStepAt = 0
    }

    // P6：帧序列导出钩子由当前 SceneCanvas 注册；remoteControl / 面板通过 store 触发。
    let frameExporter: FrameExporter | null = null
    function registerFrameExporter(exporter: FrameExporter | null) {
        frameExporter = exporter
    }
    async function exportFrames(options: Record<string, unknown> = {}) {
        if (options.dryRun) {
            return {
                supported: Boolean(frameExporter),
                modes: ['settlement', 'sweep'],
                reservedFor: null,
                note: frameExporter
                    ? 'P6 帧序列导出：阶段动画（0/3/6/12 月）或剖面/剖切扫掠；dryRun 不截图'
                    : '当前画布尚未注册帧导出器',
            }
        }
        if (!frameExporter) return { supported: false, error: 'frame exporter not ready' }
        return frameExporter(options)
    }

    return {
        sweep, configureClip, configureSection, updateSweep, setPlaying, requestReset, clearSweep,
        setSectionOrigin, setSectionBaseline, setCurrent, resetProgress,
        registerFrameExporter, exportFrames,
    }
})
