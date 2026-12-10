<template>
    <section class="state-panel" :class="`is-${kind}`" role="status" :aria-live="kind === 'loading' ? 'polite' : 'assertive'">
        <div class="state-icon" aria-hidden="true">
            <el-icon v-if="kind === 'loading'" class="is-loading"><Loading /></el-icon>
            <el-icon v-else-if="kind === 'forbidden'"><Lock /></el-icon>
            <el-icon v-else-if="kind === 'unauthorized'"><Key /></el-icon>
            <el-icon v-else-if="kind === 'notfound'"><CircleClose /></el-icon>
            <el-icon v-else-if="kind === 'error'"><Warning /></el-icon>
            <el-icon v-else-if="kind === 'empty'"><Box /></el-icon>
            <el-icon v-else><InfoFilled /></el-icon>
        </div>
        <div class="state-copy">
            <h3>{{ title }}</h3>
            <p v-if="message">{{ message }}</p>
            <p v-if="detail && detail !== message" class="state-detail">{{ detail }}</p>
            <p v-if="traceId" class="state-trace">traceId <code>{{ traceId }}</code></p>
            <div v-if="actionLabel || $slots.actions" class="state-actions">
                <button v-if="actionLabel" type="button" class="state-action" @click="$emit('action')">
                    {{ actionLabel }}
                </button>
                <slot name="actions"></slot>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 统一状态面板（U01 设计稿 §3.3 六态的收敛实现）。
 * 加载 / 有效空 / 无权限 / 未找到 / 读取失败 / 信息 共用一套结构与图标，
 * 保证“成功/告警/失败”不只靠颜色区分。
 */
withDefaults(defineProps<{
    kind?: 'loading' | 'empty' | 'error' | 'forbidden' | 'unauthorized' | 'notfound' | 'info'
    title: string
    message?: string
    detail?: string
    traceId?: string
    actionLabel?: string
}>(), {
    kind: 'info',
    message: '',
    detail: '',
    traceId: '',
    actionLabel: '',
})

defineEmits<{ action: [] }>()
</script>

<style scoped>
.state-panel {
    --state-color: #57def4;
    display: flex;
    gap: 14px;
    align-items: flex-start;
    padding: 18px 20px;
    border: 1px solid #304760;
    border-left: 3px solid var(--state-color);
    border-radius: 4px;
    background: #111d2e;
    color: #e8f0fa;
    text-align: left;
}

.state-panel.is-forbidden,
.state-panel.is-unauthorized {
    --state-color: #f4c46b;
}

.state-panel.is-error {
    --state-color: #ff8d96;
}

.state-panel.is-notfound {
    --state-color: #9b8cff;
}

.state-panel.is-empty {
    --state-color: #7c93ab;
}

.state-icon {
    flex: none;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 1px solid color-mix(in srgb, var(--state-color) 45%, transparent);
    border-radius: 50%;
    color: var(--state-color);
    background: color-mix(in srgb, var(--state-color) 10%, transparent);
    font-size: 15px;
}

.state-copy {
    min-width: 0;
}

.state-copy h3 {
    margin: 0;
    font: 600 15px/1.35 'Noto Sans SC', 'Microsoft YaHei', sans-serif;
    color: #e8f0fa;
}

.state-copy p {
    margin: 5px 0 0;
    color: #a9bed4;
    font-size: 12px;
    line-height: 1.7;
}

.state-copy .state-detail {
    color: #7c93ab;
    word-break: break-word;
}

.state-copy .state-trace {
    color: #7c93ab;
    font-size: 11px;
}

.state-copy .state-trace code {
    color: var(--state-color);
    font-family: 'JetBrains Mono', Consolas, monospace;
}

.state-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
}

.state-action {
    height: 28px;
    padding: 0 12px;
    border: 1px solid color-mix(in srgb, var(--state-color) 55%, transparent);
    border-radius: 3px;
    background: color-mix(in srgb, var(--state-color) 12%, transparent);
    color: var(--state-color);
    font-size: 12px;
    cursor: pointer;
}

.state-action:hover {
    background: color-mix(in srgb, var(--state-color) 20%, transparent);
}
</style>
