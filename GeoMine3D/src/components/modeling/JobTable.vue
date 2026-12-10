<template>
    <section class="job-table-panel" data-testid="job-table">
        <header class="panel-head">
            <div>
                <span class="panel-index">03</span>
                <b>任务历史</b>
                <small>共 {{ meta.total }} 条 · 本地筛选</small>
            </div>
            <button type="button" class="refresh-link" :disabled="loading" @click="$emit('refresh')">
                {{ loading ? '刷新中…' : '刷新' }}
            </button>
        </header>

        <div class="filters">
            <button v-for="item in FILTERS" :key="item.key" type="button" class="filter-chip"
                :class="{ on: filter === item.key }" :data-testid="`filter-${item.key}`"
                @click="$emit('update:filter', item.key)">
                {{ item.label }}
            </button>
        </div>

        <div v-if="listError" class="list-error" data-testid="job-list-error">
            {{ listError.title }}：{{ listError.detail || listError.message }}
        </div>

        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>任务号</th>
                        <th>提交时间</th>
                        <th>状态</th>
                        <th>阶段</th>
                        <th>尝试</th>
                        <th>版本</th>
                        <th>操作</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="task in visibleTasks" :key="task.id"
                        :class="{ selected: task.id === selectedId }" :data-testid="`job-row-${task.id}`"
                        @click="$emit('select', task.id)">
                        <td class="id-cell">#{{ task.id }}</td>
                        <td class="mono">{{ formatTime(task.createdAt) }}</td>
                        <td>
                            <StatusChip :status="task.status" />
                        </td>
                        <td class="stage-cell">
                            {{ displayStageOf(task) }} · {{ Math.round(task.progress) }}%
                        </td>
                        <td class="mono">
                            {{ task.attemptNo }}
                            <span v-if="task.retryOf" class="retry-of" :title="`retryOf #${task.retryOf}`">↺</span>
                        </td>
                        <td class="mono">{{ task.versionId ? `v${task.versionId}` : '—' }}</td>
                        <td class="action-cell">
                            <button v-if="task.status === 'SUCCEEDED'" type="button" class="row-action"
                                :data-testid="`row-open-version-${task.id}`"
                                @click.stop="$emit('open-version', task)">
                                查看版本
                            </button>
                            <button v-else-if="task.status === 'FAILED' && task.retryable" type="button"
                                class="row-action is-retry" :data-testid="`row-retry-${task.id}`"
                                @click.stop="$emit('retry', task.id)">
                                重试
                            </button>
                            <button v-else type="button" class="row-action"
                                @click.stop="$emit('select', task.id)">
                                {{ task.status === 'FAILED' ? '诊断' : '查看' }}
                            </button>
                        </td>
                    </tr>
                    <tr v-if="loading && !visibleTasks.length">
                        <td colspan="7" class="table-empty">正在读取建模任务…</td>
                    </tr>
                    <tr v-else-if="!visibleTasks.length">
                        <td colspan="7" class="table-empty">
                            {{ tasks.length ? '当前筛选没有任务' : '该项目还没有建模任务' }}
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <footer class="table-foot">
            <span>每页 50 · 后端按提交时间倒序</span>
            <span>{{ visibleTasks.length }} / {{ tasks.length }} 条</span>
        </footer>
    </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import StatusChip from '@/components/common/StatusChip.vue'
import type { ModelingTaskPageMeta, ModelingTaskView } from '@/types/modeling'
import { toDisplayStage } from '@/types/modeling'
import type { ModelingTaskFilter } from '@/stores/modelingStore'
import type { ApiErrorPresentation } from '@/api/errors'

/**
 * 任务历史表：状态筛选、选中联动诊断、成功跳版本、失败原地重试。
 * 行点击与操作按钮分开，避免“点重试却只选中、没有触发动作”。
 */
withDefaults(defineProps<{
    tasks: ModelingTaskView[]
    visibleTasks: ModelingTaskView[]
    meta: ModelingTaskPageMeta
    filter: ModelingTaskFilter
    selectedId: string | null
    loading?: boolean
    listError?: ApiErrorPresentation | null
}>(), {
    loading: false,
    listError: null,
})

defineEmits<{
    select: [taskId: string]
    'update:filter': [filter: ModelingTaskFilter]
    refresh: []
    retry: [taskId: string]
    'open-version': [task: ModelingTaskView]
}>()

const FILTERS: Array<{ key: ModelingTaskFilter; label: string }> = [
    { key: 'ALL', label: '全部' },
    { key: 'ACTIVE', label: '进行中' },
    { key: 'FAILED', label: '失败' },
    { key: 'SUCCEEDED', label: '成功' },
]

const displayStageOf = (task: ModelingTaskView) => toDisplayStage(task.stage, task.status)

function formatTime(value: string | null) {
    if (!value) return '—'
    try {
        return new Date(value).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        })
    } catch {
        return value
    }
}
</script>

<style scoped>
.job-table-panel {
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
}

.refresh-link {
    border: 0;
    background: transparent;
    color: #57def4;
    font-size: 10px;
    cursor: pointer;
}

.refresh-link:disabled { color: #55708c; cursor: default; }

.filters {
    display: flex;
    gap: 5px;
    padding: 8px 13px;
    border-bottom: 1px solid #1e3149;
}

.filter-chip {
    height: 22px;
    padding: 0 9px;
    border: 1px solid #304760;
    border-radius: 11px;
    background: transparent;
    color: #7c93ab;
    font-size: 9.5px;
    cursor: pointer;
}

.filter-chip:hover { color: #e8f0fa; border-color: #57def4; }

.filter-chip.on {
    border-color: rgba(87, 222, 244, .5);
    background: rgba(87, 222, 244, .1);
    color: #57def4;
}

.list-error {
    margin: 8px 13px 0;
    padding: 6px 8px;
    border: 1px solid rgba(255, 141, 150, .4);
    border-radius: 3px;
    color: #ff8d96;
    font-size: 9.5px;
    line-height: 1.5;
}

.table-wrap {
    flex: 1;
    min-height: 0;
    max-height: 330px;
    overflow: auto;
}

table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10px;
}

thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 7px 8px;
    background: #0d1724;
    color: #7c93ab;
    font: 600 9px/1.3 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .04em;
    text-align: left;
    white-space: nowrap;
    border-bottom: 1px solid #1e3149;
}

tbody td {
    padding: 6px 8px;
    border-bottom: 1px solid #16263a;
    color: #a9bed4;
    vertical-align: middle;
}

tbody tr {
    cursor: pointer;
}

tbody tr:hover td { background: rgba(87, 222, 244, .04); }

tbody tr.selected td {
    background: rgba(87, 222, 244, .08);
    box-shadow: inset 2px 0 0 #57def4;
}

.id-cell {
    color: #e8f0fa !important;
    font: 600 10px/1.3 Bahnschrift, Consolas, monospace;
    white-space: nowrap;
}

.mono {
    font-family: Bahnschrift, Consolas, monospace;
    white-space: nowrap;
}

.stage-cell {
    white-space: nowrap;
    font-size: 9px;
}

.retry-of {
    color: #f4c46b;
}

.action-cell { white-space: nowrap; }

.row-action {
    height: 20px;
    padding: 0 7px;
    border: 1px solid #304760;
    border-radius: 2px;
    background: transparent;
    color: #57def4;
    font-size: 9px;
    cursor: pointer;
}

.row-action:hover { border-color: #57def4; background: rgba(87, 222, 244, .08); }

.row-action.is-retry {
    border-color: rgba(244, 196, 107, .45);
    color: #f4c46b;
}

.table-empty {
    padding: 28px 10px !important;
    color: #55708c !important;
    text-align: center;
    font-size: 10px;
}

.table-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 13px;
    border-top: 1px solid #1e3149;
    color: #55708c;
    font-size: 8.5px;
}
</style>
