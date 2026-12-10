<template>
    <ol class="stage-timeline" :class="{ 'is-failed': task?.status === 'FAILED' }" data-testid="stage-timeline">
        <li v-for="(stage, index) in MODELING_STAGES" :key="stage.key" :class="stateOf(index)" :title="stage.hint">
            <span class="stage-dot">
                <b v-if="stateOf(index) === 'done'">✓</b>
                <b v-else>{{ index + 1 }}</b>
            </span>
            <span class="stage-copy">
                <b>{{ stage.label }}</b>
                <small>{{ stage.range }}</small>
            </span>
        </li>
    </ol>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ModelingTaskView } from '@/types/modeling'
import { MODELING_STAGES, toDisplayStage } from '@/types/modeling'

/**
 * 六阶段时间线：后端引擎子阶段归并到 MODELING 段，
 * 失败任务停在发生阶段，不把后续阶段伪装成已完成。
 */
const props = defineProps<{ task: ModelingTaskView | null }>()

const currentIndex = computed(() => {
    if (!props.task) return -1
    const display = toDisplayStage(props.task.stage, props.task.status)
    return MODELING_STAGES.findIndex(stage => stage.key === display)
})

function stateOf(index: number): 'done' | 'active' | 'pending' | 'failed' {
    if (!props.task) return 'pending'
    if (currentIndex.value < 0) return 'pending'
    if (index < currentIndex.value) return 'done'
    if (index > currentIndex.value) return 'pending'
    return props.task.status === 'FAILED' ? 'failed' : 'active'
}
</script>

<style scoped>
.stage-timeline {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
}

.stage-timeline li {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding: 8px 6px 7px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #0d1724;
    color: #55708c;
}

.stage-timeline li::after {
    content: '';
    position: absolute;
    top: 15px;
    right: -5px;
    width: 4px;
    height: 1px;
    background: #304760;
}

.stage-timeline li:last-child::after { display: none; }

.stage-dot {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border: 1px solid #304760;
    border-radius: 50%;
    font: 700 8px/1 Bahnschrift, sans-serif;
    color: #7c93ab;
}

.stage-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.stage-copy b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 9.5px;
    font-weight: 600;
    color: #7c93ab;
}

.stage-copy small {
    font: 500 8px/1.2 Bahnschrift, sans-serif;
    color: #55708c;
}

li.done {
    border-color: rgba(96, 213, 162, .28);
}

li.done .stage-dot {
    border-color: rgba(96, 213, 162, .55);
    color: #60d5a2;
    background: rgba(96, 213, 162, .08);
}

li.done .stage-copy b { color: #a9bed4; }

li.active {
    border-color: rgba(87, 222, 244, .5);
    background: rgba(87, 222, 244, .07);
}

li.active .stage-dot {
    border-color: #57def4;
    color: #04121a;
    background: #57def4;
    box-shadow: 0 0 10px rgba(87, 222, 244, .35);
}

li.active .stage-copy b { color: #e8f0fa; }

li.failed {
    border-color: rgba(255, 141, 150, .55);
    background: rgba(255, 141, 150, .07);
}

li.failed .stage-dot {
    border-color: #ff8d96;
    color: #2a0c10;
    background: #ff8d96;
}

li.failed .stage-copy b { color: #ff8d96; }

@media (max-width: 900px) {
    .stage-timeline { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .stage-timeline li:nth-child(3)::after { display: none; }
}
</style>
