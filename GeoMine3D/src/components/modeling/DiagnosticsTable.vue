<template>
    <section class="diagnostics-panel" data-testid="modeling-diagnostics">
        <header class="panel-head">
            <div>
                <span class="panel-index">04</span>
                <b>诊断明细</b>
                <small>{{ task ? `#${task.id}` : '本次提交' }}</small>
            </div>
            <div class="head-actions">
                <StatusChip v-if="task" :status="task.status" />
                <button type="button" class="download-link" :disabled="!rows.length" data-testid="download-diagnostics"
                    @click="downloadCsv">
                    下载 CSV
                </button>
            </div>
        </header>

        <div class="diag-meta">
            <span class="diag-count err" data-testid="diagnostic-errors">{{ bundle.errorCount }} 错误</span>
            <span class="diag-count warn" data-testid="diagnostic-warnings">{{ bundle.warningCount }} 告警</span>
            <span class="diag-total">共 {{ rows.length }} 条</span>
            <span v-if="task?.stage" class="diag-stage">阶段 {{ task.stage }}</span>
            <span v-if="task?.traceId" class="diag-trace">trace {{ task.traceId }}</span>
        </div>

        <div class="filter-row">
            <button v-for="item in FILTERS" :key="item.key" type="button" class="diag-chip"
                :class="{ on: severity === item.key }" :data-testid="`diagnostic-filter-${item.key}`"
                @click="severity = item.key">
                {{ item.label }}
            </button>
            <span class="spacer"></span>
            <span v-if="bundle.truncatedHint" class="truncate-hint">{{ bundle.truncatedHint }}</span>
        </div>

        <div class="diag-list">
            <button v-for="(row, index) in filteredRows" :key="`${row.code}-${row.file}-${row.row}-${index}`"
                type="button" class="diag-row" :class="row.severity === 'ERROR' ? 'is-error' : 'is-warning'"
                data-testid="diagnostic-row" @click="$emit('locate', { file: row.file, row: row.row })">
                <span class="diag-severity">{{ row.severity === 'ERROR' ? '错误' : '告警' }}</span>
                <span class="diag-main">
                    <span class="diag-top">
                        <b class="diag-code">{{ row.code }}</b>
                        <span class="diag-where">
                            {{ row.file }}<template v-if="row.row"> · 第 {{ row.row }} 行</template>
                            <template v-if="row.column && row.column !== '—'"> · {{ row.column }}</template>
                        </span>
                        <span v-if="row.holeCode && row.holeCode !== '—'" class="diag-hole">孔号 {{ row.holeCode }}</span>
                    </span>
                    <span class="diag-message">{{ row.message }}</span>
                </span>
            </button>
            <div v-if="!filteredRows.length" class="diag-empty" data-testid="diagnostics-empty">
                {{ rows.length ? '当前筛选没有诊断' : '当前任务没有逐行诊断或引擎错误。' }}
            </div>
        </div>

        <details v-if="bundle.stderrTail" class="stderr-box">
            <summary>引擎 stderr 尾部（{{ bundle.stderrTail.length }} 字符）</summary>
            <pre>{{ bundle.stderrTail }}</pre>
        </details>
    </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import StatusChip from '@/components/common/StatusChip.vue'
import type { ModelingTaskView } from '@/types/modeling'
import type { DiagnosticBundle, DiagnosticRow } from '@/utils/modelingDiagnostics'
import { diagnosticsToCsv } from '@/utils/modelingDiagnostics'
import { downloadTextFile } from '@/utils/modelingCsv'

/**
 * 逐行诊断表：M01 双表诊断与 M03 引擎失败诊断合并在同一张表，
 * 用 severity 区分错误/告警；点击行把“文件 + 物理行号”回传给上传区做定位提示。
 */
const props = defineProps<{
    task: ModelingTaskView | null
    bundle: DiagnosticBundle
}>()

defineEmits<{ locate: [target: { file: string; row: number | null }] }>()

type SeverityFilter = 'ALL' | 'ERROR' | 'WARNING'
const severity = ref<SeverityFilter>('ALL')
const FILTERS: Array<{ key: SeverityFilter; label: string }> = [
    { key: 'ALL', label: '全部' },
    { key: 'ERROR', label: '错误' },
    { key: 'WARNING', label: '告警' },
]

const rows = computed<DiagnosticRow[]>(() => props.bundle.rows)
const filteredRows = computed(() =>
    severity.value === 'ALL' ? rows.value : rows.value.filter(row => row.severity === severity.value),
)

function downloadCsv() {
    if (!rows.value.length) return
    const suffix = props.task ? `task-${props.task.id}` : 'submit'
    downloadTextFile(`modeling-diagnostics-${suffix}.csv`, diagnosticsToCsv(rows.value))
}
</script>

<style scoped>
.diagnostics-panel {
    min-width: 0;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
    display: flex;
    flex-direction: column;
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

.head-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

.download-link {
    border: 0;
    background: transparent;
    color: #57def4;
    font-size: 10px;
    cursor: pointer;
}

.download-link:disabled { color: #55708c; cursor: default; }

.diag-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 7px;
    padding: 8px 13px;
    border-bottom: 1px solid #1e3149;
}

.diag-count {
    font: 600 9.5px/1.4 Bahnschrift, 'Noto Sans SC', sans-serif;
}

.diag-count.err { color: #ff8d96; }
.diag-count.warn { color: #f4c46b; }

.diag-total,
.diag-stage,
.diag-trace {
    color: #55708c;
    font: 9px/1.4 Bahnschrift, 'Noto Sans SC', sans-serif;
}

.diag-trace {
    font-family: Bahnschrift, Consolas, monospace;
}

.filter-row {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 7px 13px;
    border-bottom: 1px solid #1e3149;
}

.diag-chip {
    height: 21px;
    padding: 0 8px;
    border: 1px solid #304760;
    border-radius: 11px;
    background: transparent;
    color: #7c93ab;
    font-size: 9px;
    cursor: pointer;
}

.diag-chip.on {
    border-color: rgba(87, 222, 244, .5);
    background: rgba(87, 222, 244, .1);
    color: #57def4;
}

.spacer { flex: 1; }

.truncate-hint {
    color: #f4c46b;
    font-size: 9px;
}

.diag-list {
    flex: 1;
    min-height: 120px;
    max-height: 330px;
    overflow: auto;
    padding: 4px 0;
}

.diag-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    width: 100%;
    padding: 7px 13px;
    border: 0;
    border-left: 2px solid transparent;
    border-bottom: 1px solid #16263a;
    background: transparent;
    text-align: left;
    cursor: pointer;
}

.diag-row:hover { background: rgba(87, 222, 244, .04); }

.diag-row.is-error { border-left-color: #ff8d96; }
.diag-row.is-warning { border-left-color: #f4c46b; }

.diag-severity {
    flex: none;
    width: 30px;
    padding-top: 1px;
    font: 700 8.5px/1.3 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .04em;
}

.diag-row.is-error .diag-severity { color: #ff8d96; }
.diag-row.is-warning .diag-severity { color: #f4c46b; }

.diag-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.diag-top {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 7px;
}

.diag-code {
    color: #e8f0fa;
    font: 600 9.5px/1.3 Bahnschrift, Consolas, monospace;
}

.diag-where {
    color: #7c93ab;
    font-size: 9px;
}

.diag-hole {
    color: #a9bed4;
    font-size: 9px;
}

.diag-message {
    color: #a9bed4;
    font-size: 9.5px;
    line-height: 1.55;
    word-break: break-word;
}

.diag-empty {
    padding: 28px 13px;
    color: #55708c;
    text-align: center;
    font-size: 10px;
}

.stderr-box {
    margin: 0 13px 12px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #0d1724;
}

.stderr-box summary {
    padding: 6px 8px;
    color: #7c93ab;
    font-size: 9px;
    cursor: pointer;
}

.stderr-box pre {
    max-height: 160px;
    margin: 0;
    padding: 7px 9px;
    overflow: auto;
    border-top: 1px solid #1e3149;
    color: #a9bed4;
    font: 9px/1.5 Consolas, monospace;
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
