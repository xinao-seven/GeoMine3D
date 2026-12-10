<template>
    <span class="status-chip" :class="`is-${tone}`" :title="title">
        <i aria-hidden="true"></i>
        <b>{{ label }}</b>
    </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ModelingTaskStatus } from '@/types/modeling'
import { MODELING_STATUS_LABELS } from '@/types/modeling'

/**
 * 任务状态徽标（U01 设计稿 §3.3）。
 * SUCCESS/运行/失败都同时有颜色、圆点与文字，不只靠颜色区分；
 * 无任务时显示“未提交”的中性态。
 */
const props = withDefaults(defineProps<{
    status?: ModelingTaskStatus | 'IDLE'
    label?: string
    title?: string
}>(), {
    status: 'IDLE',
    label: '',
    title: '',
})

const tone = computed(() => {
    switch (props.status) {
        case 'SUCCEEDED': return 'ok'
        case 'FAILED': return 'err'
        case 'RUNNING': return 'run'
        case 'PENDING': return 'warn'
        default: return 'idle'
    }
})

const label = computed(() => {
    if (props.label) return props.label
    if (props.status === 'IDLE') return '未提交'
    return MODELING_STATUS_LABELS[props.status]
})
</script>

<style scoped>
.status-chip {
    --chip-color: #7c93ab;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 7px;
    border: 1px solid color-mix(in srgb, var(--chip-color) 50%, transparent);
    border-radius: 3px;
    color: var(--chip-color);
    background: color-mix(in srgb, var(--chip-color) 10%, transparent);
    font: 600 9px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .08em;
    white-space: nowrap;
}

.status-chip i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--chip-color);
}

.status-chip b {
    font-weight: 700;
}

.status-chip.is-ok { --chip-color: #60d5a2; }
.status-chip.is-err { --chip-color: #ff8d96; }
.status-chip.is-warn { --chip-color: #f4c46b; }

.status-chip.is-run {
    --chip-color: #57def4;
}

.status-chip.is-run i {
    animation: chip-pulse 2s ease-in-out infinite;
}

@keyframes chip-pulse {
    0%, 100% { opacity: 1; box-shadow: 0 0 6px rgba(87, 222, 244, .8); }
    50% { opacity: .45; box-shadow: 0 0 2px rgba(87, 222, 244, .2); }
}

@media (prefers-reduced-motion: reduce) {
    .status-chip.is-run i { animation: none; }
}
</style>
