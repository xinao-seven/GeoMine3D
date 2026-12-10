<template>
    <section class="progress-panel" data-testid="job-progress-card"
        :data-task-id="task?.id ?? ''" :data-status="task?.status ?? 'IDLE'">
        <header class="panel-head">
            <div>
                <span class="panel-index">02</span>
                <b>当前任务</b>
                <small>{{ task ? `#${task.id}` : '等待提交' }}</small>
            </div>
            <span class="sse-chip" :class="`is-${streamState}`" data-testid="sse-state">
                <i aria-hidden="true"></i>
                {{ sseLabel }}
            </span>
        </header>

        <div v-if="!task" class="job-empty" data-testid="job-empty">
            <div class="empty-mark" aria-hidden="true"><i></i><i></i><i></i></div>
            <b>尚未提交建模任务</b>
            <p>提交双表后，任务状态、六阶段进度、逐行诊断与 READY 版本会在这里出现。</p>
        </div>

        <template v-else>
            <div class="job-top">
                <div class="job-id">
                    <b>#{{ task.id }}</b>
                    <span>{{ task.label || '建模任务' }}</span>
                    <small>
                        attempt {{ task.attemptNo }}
                        <template v-if="task.retryOf"> · retryOf #{{ task.retryOf }}</template>
                        <template v-if="task.traceId"> · trace {{ task.traceId }}</template>
                    </small>
                </div>
                <div class="job-status">
                    <span data-testid="modeling-task-status" :data-status="task.status">
                        <StatusChip :status="task.status" />
                    </span>
                    <span class="stage-chip">{{ displayStage }}</span>
                </div>
            </div>

            <div class="progress-main">
                <div class="progress-number" data-testid="task-progress">
                    {{ Math.round(task.progress) }}<small>%</small>
                </div>
                <div class="progress-copy">
                    <b>后台任务进度</b>
                    <span>阶段 {{ task.stage || '—' }} · {{ stageRange }}</span>
                    <small>{{ task.message || '等待后端推进…' }}</small>
                </div>
            </div>
            <div class="progress-bar" :class="`is-${task.status.toLowerCase()}`">
                <i :style="{ width: `${Math.max(0, Math.min(100, task.progress))}%` }"></i>
            </div>
            <div class="progress-ticks" aria-hidden="true">
                <span>0</span><span>9</span><span>90</span><span>100</span>
            </div>

            <StageTimeline :task="task" />

            <dl class="job-meta">
                <div><dt>创建</dt><dd>{{ formatTime(task.createdAt) }}</dd></div>
                <div><dt>开始</dt><dd>{{ formatTime(task.startedAt) }}</dd></div>
                <div><dt>结束</dt><dd>{{ formatTime(task.finishedAt) }}</dd></div>
                <div><dt>警告 / 错误</dt><dd>{{ diagnostics.warningCount }} / {{ diagnostics.errorCount }}</dd></div>
            </dl>

            <div class="param-strip">
                <span v-for="item in parameterChips" :key="item.label">
                    {{ item.label }} <b>{{ item.value }}</b>
                </span>
                <span class="thesis-flag" :class="{ custom: !thesis }">
                    {{ thesis ? '论文口径' : '非论文口径' }}
                </span>
            </div>

            <div v-if="streamNote" class="stream-note" :class="{ warn: streamState === 'reconnecting' || streamState === 'polling' }">
                {{ streamNote }}
            </div>

            <div v-if="task.status === 'SUCCEEDED'" class="terminal success" data-testid="task-success">
                <div class="terminal-copy">
                    <b>建模完成，已登记 READY 版本</b>
                    <span>
                        版本 <b>{{ task.versionId || '—' }}</b>
                        <template v-if="meshNodes"> · 网格 {{ meshNodes }} 节点</template>
                        <template v-if="duration"> · 引擎 {{ duration }} s</template>
                    </span>
                </div>
                <button type="button" class="primary-action" data-testid="open-version" @click="$emit('open-version')">
                    打开版本并进入工作台 →
                </button>
            </div>

            <div v-else-if="task.status === 'FAILED'" class="terminal failed" data-testid="task-failed">
                <div class="terminal-copy">
                    <b>任务失败 · {{ task.errorCode || 'MODELING_FAILED' }}</b>
                    <span>{{ task.errorMessage || '后端未提供更详细的失败原因。' }}</span>
                </div>
                <div class="terminal-actions">
                    <button v-if="task.retryable" type="button" class="primary-action" data-testid="retry-task"
                        :disabled="retrying" @click="$emit('retry')">
                        {{ retrying ? '正在重试…' : '用原输入重试' }}
                    </button>
                    <span v-else class="not-retryable">输入校验失败，修正表格后重新提交</span>
                    <button type="button" class="ghost-action" @click="$emit('refresh')">刷新状态</button>
                </div>
            </div>

            <div v-else class="job-actions">
                <button type="button" class="ghost-action" @click="$emit('refresh')">刷新状态</button>
                <button type="button" class="ghost-action" @click="scrollToDiagnostics">查看诊断</button>
            </div>

            <div v-if="actionError" class="action-error">
                {{ actionError.title }}：{{ actionError.detail || actionError.message }}
            </div>
        </template>
    </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import StatusChip from '@/components/common/StatusChip.vue'
import StageTimeline from './StageTimeline.vue'
import type { ModelingTaskView } from '@/types/modeling'
import { MODELING_STAGES, toDisplayStage } from '@/types/modeling'
import { collectTaskDiagnostics } from '@/utils/modelingDiagnostics'
import { isThesisProfile } from '@/utils/modelingParameters'
import type { ApiErrorPresentation } from '@/api/errors'
import type { ModelingStreamState } from '@/stores/modelingStore'

/**
 * 当前任务卡：状态、六阶段、SSE 状态、参数口径与终态动作。
 * 成功后提供“打开版本”直达工作台；失败按 retryable 决定是否允许原输入重试。
 */
const props = withDefaults(defineProps<{
    task: ModelingTaskView | null
    streamState?: ModelingStreamState
    streamNote?: string
    retrying?: boolean
    actionError?: ApiErrorPresentation | null
}>(), {
    streamState: 'idle',
    streamNote: '',
    retrying: false,
    actionError: null,
})

defineEmits<{ retry: []; refresh: []; 'open-version': [] }>()

const displayStage = computed(() => toDisplayStage(props.task?.stage, props.task?.status))
const stageRange = computed(() => MODELING_STAGES.find(item => item.key === displayStage.value)?.range ?? '—')
const diagnostics = computed(() => collectTaskDiagnostics(props.task))
const thesis = computed(() => !props.task?.parameters || isThesisProfile(props.task.parameters))
const parameterChips = computed(() => {
    const params = props.task?.parameters
    if (!params) return []
    return [
        { label: 'grid', value: params.gridSpacing },
        { label: 'margin', value: params.margin },
        { label: 'pinch', value: params.pinchThreshold },
        { label: 'scale', value: `${params.displayScale}×` },
        { label: 'ext', value: params.externalCorrections },
    ]
})
const meshNodes = computed(() => {
    const mesh = props.task?.engineProfile?.mesh
    const nodes = Number(mesh?.nodes)
    return Number.isFinite(nodes) && nodes > 0 ? nodes.toLocaleString('zh-CN') : ''
})
const duration = computed(() => {
    const value = Number(props.task?.engineProfile?.durationSeconds)
    return Number.isFinite(value) && value > 0 ? value.toFixed(1) : ''
})

const sseLabel = computed(() => {
    switch (props.streamState) {
        case 'connecting': return 'SSE 连接中'
        case 'open': return 'SSE 已连接'
        case 'reconnecting': return '重连中'
        case 'polling': return '轮询中'
        default: return props.task && (props.task.status === 'PENDING' || props.task.status === 'RUNNING') ? 'SSE 待连接' : '未连接'
    }
})

function formatTime(value: string | null) {
    if (!value) return '—'
    try {
        return new Date(value).toLocaleString('zh-CN', { hour12: false })
    } catch {
        return value
    }
}

function scrollToDiagnostics() {
    document.querySelector('[data-testid="modeling-diagnostics"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<style scoped>
.progress-panel {
    min-width: 0;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 10px 13px;
    border-bottom: 1px solid #1e3149;
}

.panel-head > div {
    display: flex;
    align-items: baseline;
    gap: 9px;
}

.panel-index {
    color: #57def4;
    font: 700 10px/1 Bahnschrift, sans-serif;
    letter-spacing: .1em;
}

.panel-head b {
    font-size: 12.5px;
    font-weight: 600;
    color: #e8f0fa;
}

.panel-head small {
    color: #55708c;
    font-size: 9.5px;
    font-family: Bahnschrift, monospace;
}

.sse-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
    height: 20px;
    padding: 0 7px;
    border: 1px solid #304760;
    border-radius: 3px;
    color: #7c93ab;
    font: 600 9px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .04em;
}

.sse-chip i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
}

.sse-chip.is-open { color: #60d5a2; border-color: rgba(96, 213, 162, .4); }
.sse-chip.is-connecting { color: #57def4; border-color: rgba(87, 222, 244, .4); }
.sse-chip.is-reconnecting,
.sse-chip.is-polling { color: #f4c46b; border-color: rgba(244, 196, 107, .4); }

.job-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 280px;
    padding: 26px 18px;
    text-align: center;
}

.job-empty b {
    color: #d7e6f5;
    font-size: 12px;
    font-weight: 500;
}

.job-empty p {
    max-width: 330px;
    margin: 0;
    color: #55708c;
    font-size: 10px;
    line-height: 1.7;
}

.empty-mark {
    display: flex;
    gap: 5px;
    margin-bottom: 5px;
}

.empty-mark i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #304760;
}

.empty-mark i:nth-child(2) { background: rgba(87, 222, 244, .6); }

.progress-panel > :deep(.stage-timeline) {
    margin: 0 13px;
}

.job-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 13px 8px;
}

.job-id {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.job-id b {
    color: #e8f0fa;
    font: 600 14px/1.2 Bahnschrift, Consolas, monospace;
}

.job-id span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #a9bed4;
    font-size: 10.5px;
}

.job-id small {
    color: #55708c;
    font: 9px/1.4 Bahnschrift, Consolas, monospace;
}

.job-status {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
}

.stage-chip {
    height: 20px;
    padding: 0 6px;
    border: 1px solid #304760;
    border-radius: 3px;
    color: #a9bed4;
    font: 600 8.5px/20px Bahnschrift, sans-serif;
    letter-spacing: .04em;
}

.progress-main {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 3px 13px 6px;
}

.progress-number {
    flex: none;
    color: #57def4;
    font: 300 44px/1 Bahnschrift, sans-serif;
    letter-spacing: -.02em;
}

.progress-number small {
    margin-left: 1px;
    font-size: 15px;
    color: #7c93ab;
}

.progress-copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.progress-copy b {
    color: #e8f0fa;
    font-size: 11px;
    font-weight: 600;
}

.progress-copy span {
    color: #7c93ab;
    font-size: 9.5px;
}

.progress-copy small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #55708c;
    font-size: 9px;
}

.progress-bar {
    height: 6px;
    margin: 0 13px;
    border-radius: 3px;
    background: #16263a;
    overflow: hidden;
}

.progress-bar i {
    display: block;
    height: 100%;
    background: linear-gradient(90deg, #43c9d8, #57def4);
    transition: width .35s ease;
}

.progress-bar.is-succeeded i { background: linear-gradient(90deg, #3fae82, #60d5a2); }
.progress-bar.is-failed i { background: linear-gradient(90deg, #d76b74, #ff8d96); }

.progress-ticks {
    display: flex;
    justify-content: space-between;
    padding: 3px 13px 8px;
    color: #55708c;
    font: 8px/1 Bahnschrift, sans-serif;
}

.job-meta {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    margin: 9px 13px 0;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #1e3149;
    overflow: hidden;
}

.job-meta div {
    padding: 6px 8px;
    background: #0d1724;
}

.job-meta dt {
    color: #55708c;
    font-size: 8.5px;
}

.job-meta dd {
    margin: 2px 0 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #d7e6f5;
    font: 9.5px/1.3 Bahnschrift, Consolas, monospace;
}

.param-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 8px 13px 0;
}

.param-strip span {
    padding: 2px 6px;
    border: 1px solid #1e3149;
    border-radius: 2px;
    background: #0d1724;
    color: #55708c;
    font: 8.5px/1.4 Bahnschrift, sans-serif;
}

.param-strip b {
    color: #a9bed4;
    font-weight: 600;
}

.param-strip .thesis-flag {
    border-color: rgba(96, 213, 162, .35);
    color: #60d5a2;
}

.param-strip .thesis-flag.custom {
    border-color: rgba(244, 196, 107, .4);
    color: #f4c46b;
}

.stream-note {
    margin: 8px 13px 0;
    color: #55708c;
    font-size: 9px;
}

.stream-note.warn { color: #f4c46b; }

.terminal {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 10px 13px 13px;
    padding: 9px 10px;
    border: 1px solid rgba(96, 213, 162, .35);
    border-radius: 3px;
    background: rgba(96, 213, 162, .06);
}

.terminal.failed {
    border-color: rgba(255, 141, 150, .4);
    background: rgba(255, 141, 150, .06);
}

.terminal-copy {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.terminal-copy b {
    color: #60d5a2;
    font-size: 11px;
}

.terminal.failed .terminal-copy b { color: #ff8d96; }

.terminal-copy span {
    overflow: hidden;
    text-overflow: ellipsis;
    color: #a9bed4;
    font-size: 9.5px;
    line-height: 1.5;
}

.terminal-copy span b { color: #e8f0fa; font-size: inherit; }

.primary-action {
    flex: none;
    height: 28px;
    padding: 0 11px;
    border: 1px solid rgba(96, 213, 162, .55);
    border-radius: 3px;
    background: rgba(96, 213, 162, .12);
    color: #60d5a2;
    font-size: 10px;
    font-weight: 600;
    cursor: pointer;
}

.terminal.failed .primary-action {
    border-color: rgba(255, 141, 150, .55);
    background: rgba(255, 141, 150, .1);
    color: #ff8d96;
}

.primary-action:disabled { opacity: .5; cursor: default; }

.terminal-actions {
    display: flex;
    align-items: center;
    gap: 7px;
    flex: none;
}

.not-retryable {
    color: #f4c46b;
    font-size: 9.5px;
}

.job-actions {
    display: flex;
    gap: 6px;
    margin: 9px 13px 13px;
}

.ghost-action {
    height: 26px;
    padding: 0 10px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    font-size: 10px;
    cursor: pointer;
}

.ghost-action:hover { border-color: #57def4; color: #e8f0fa; }

.action-error {
    margin: 0 13px 13px;
    padding: 6px 8px;
    border: 1px solid rgba(255, 141, 150, .4);
    border-radius: 3px;
    color: #ff8d96;
    font-size: 9.5px;
    line-height: 1.55;
}

@media (max-width: 760px) {
    .job-meta { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .terminal { flex-direction: column; align-items: stretch; }
    .primary-action { width: 100%; }
}
</style>
