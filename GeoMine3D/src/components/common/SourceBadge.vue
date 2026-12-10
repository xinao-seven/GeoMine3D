<template>
    <span class="source-badge" :class="`is-${resolvedSource}`"
        :title="`数据源：${resolvedSource.toUpperCase()}。Java 走正式项目/版本接口，Fixture/Python 走冻结夹具。`">
        <i aria-hidden="true"></i>
        <b>{{ resolvedSource.toUpperCase() }}</b>
        <em v-if="showVersion && versionText">{{ versionText }}</em>
    </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useWorkContextStore } from '@/stores/workContextStore'
import type { WorkSource } from '@/api/workContext'

/**
 * 数据源徽标（U01 设计稿 §4.1）。
 * JAVA 青色描边、FIXTURE 灰蓝、PYTHON 中性；悬停解释接口与版本来源。
 * 不传 source 时读取当前工作上下文，页面不需要重复传参。
 */
const props = defineProps<{
    source?: WorkSource
    showVersion?: boolean
}>()

const context = useWorkContextStore()
const resolvedSource = computed<WorkSource>(() => props.source ?? context.context.source)
const versionText = computed(() => {
    if (!context.isJava) return ''
    return context.version ? `project ${context.projectId} / ${context.versionNoLabel}` : `project ${context.projectId || '—'}`
})
</script>

<style scoped>
.source-badge {
    --badge-color: #57def4;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 6px;
    border: 1px solid color-mix(in srgb, var(--badge-color) 55%, transparent);
    border-radius: 2px;
    color: var(--badge-color);
    background: color-mix(in srgb, var(--badge-color) 10%, transparent);
    font: 600 9px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .12em;
    white-space: nowrap;
}

.source-badge i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--badge-color);
}

.source-badge b {
    font-weight: 700;
}

.source-badge em {
    color: #a9bed4;
    font-style: normal;
    letter-spacing: .04em;
}

.source-badge.is-fixture {
    --badge-color: #8aa4bd;
}

.source-badge.is-python {
    --badge-color: #9aa39a;
}
</style>
