<template>
    <div class="version-selector" :class="{ 'is-compact': compact }">
        <el-dropdown trigger="click" placement="bottom-end" :disabled="!context.isJava || !context.hasVersionSelection"
            @command="onCommand">
            <button class="vs-trigger" type="button" :title="triggerTitle"
                :aria-label="`版本选择器：${context.versionSummary}`">
                <span class="vs-dot" :class="context.isActiveVersion ? 'is-active' : 'is-history'"></span>
                <span class="vs-main">{{ triggerText }}</span>
                <el-icon class="vs-caret"><ArrowDown /></el-icon>
            </button>
            <template #dropdown>
                <el-dropdown-menu class="vs-menu">
                    <div class="vs-menu-head">
                        <span>项目版本</span>
                        <small>project {{ context.projectId || '—' }}</small>
                    </div>
                    <el-dropdown-item v-for="item in context.readyVersions" :key="item.id"
                        :command="String(item.id)" :class="{ 'is-current': isCurrent(item.id) }">
                        <span class="vs-item-main">
                            <b>v{{ item.versionNo ?? item.id }}</b>
                            <em v-if="isActive(item.id)" class="vs-active-tag">活动</em>
                            <em v-else class="vs-history-tag">历史版本</em>
                        </span>
                        <small class="vs-item-sub">
                            {{ item.label || '未命名版本' }} · {{ item.state }}
                            <template v-if="item.sealedAt"> · {{ formatTime(item.sealedAt) }}</template>
                        </small>
                    </el-dropdown-item>
                    <el-dropdown-item v-if="!context.readyVersions.length" disabled>
                        <span class="vs-empty">暂无 READY 版本</span>
                    </el-dropdown-item>
                    <el-dropdown-item divided command="__active__" :disabled="!context.activeVersionId">
                        回到活动版本
                    </el-dropdown-item>
                </el-dropdown-menu>
            </template>
        </el-dropdown>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkContextStore } from '@/stores/workContextStore'
import type { JavaVersionInfo } from '@/api/javaClient'

/**
 * 版本选择器（U01 设计稿 §2.3 / §4）。
 *
 * 显示规则：`v7 · READY · 活动` 三段信息同时可见；历史版本明确标注，
 * 并提供“回到活动版本”。切换后把 ?version= 写回 URL，保证刷新/分享可复现。
 * `/workspace/local` 的旧 Java 演示不回写 URL（与首版脚本保持一致）。
 */
defineProps<{ compact?: boolean }>()

const context = useWorkContextStore()
const route = useRoute()
const router = useRouter()

const triggerText = computed(() => {
    if (!context.isJava) return context.sourceText
    if (context.loading && !context.version) return '解析版本…'
    if (!context.version) return context.emptyReason ? '无可用版本' : '版本未解析'
    return context.versionSummary
})

const triggerTitle = computed(() => {
    if (!context.isJava) return '当前数据源没有 Java 版本'
    const project = context.project
    return [
        project ? `${project.name}（project ${project.id}）` : `project ${context.projectId || '—'}`,
        context.version ? `${context.versionNoLabel} · ${context.versionState}` : '',
        context.isActiveVersion ? '当前为活动版本' : (context.isHistoricalVersion ? '当前为历史版本' : ''),
        project?.crsKey ? `CRS ${project.crsKey}` : '',
    ].filter(Boolean).join(' · ')
})

function isActive(id: string) {
    return Boolean(context.activeVersionId) && String(context.activeVersionId) === String(id)
}

function isCurrent(id: string) {
    return String(context.versionId ?? '') === String(id)
}

function formatTime(value: string) {
    try {
        return new Date(value).toLocaleString('zh-CN', { hour12: false })
    } catch {
        return value
    }
}

/** 切换版本后回写 URL；数组 query 原样保留（例如 toolbox/remote） */
async function syncVersionQuery() {
    if (context.routeProjectId === 'local') return
    const versionId = context.versionId
    if (!versionId) return
    const current = Array.isArray(route.query.version) ? route.query.version[0] : route.query.version
    if (String(current ?? '') === String(versionId)) return
    await router.replace({ query: { ...route.query, version: String(versionId) } })
}

async function onCommand(command: string | number | Record<string, unknown>) {
    const value = String(command)
    if (value === '__active__') await context.selectActiveVersion()
    else await context.selectVersion(value)
    await syncVersionQuery()
}

/** 面板/取证用：返回当前版本对象的摘要（保留导出，避免模板重复拼字段） */
function summarizeVersion(item: JavaVersionInfo) {
    return { id: item.id, versionNo: item.versionNo, state: item.state, active: isActive(item.id) }
}
// 供模板/远程脚本识别选择器状态
defineExpose({ summarizeVersion })
</script>

<style scoped>
.version-selector {
    display: inline-flex;
    min-width: 0;
}

.vs-trigger {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    max-width: 260px;
    padding: 0 9px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: #111d2e;
    color: #e8f0fa;
    cursor: pointer;
    font: 500 11px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .04em;
}

.vs-trigger:hover,
.vs-trigger:focus-visible {
    border-color: #57def4;
    outline: none;
}

.vs-trigger:disabled {
    opacity: .55;
    cursor: default;
}

.vs-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
}

.vs-dot.is-active {
    background: #60d5a2;
    box-shadow: 0 0 8px rgba(96, 213, 162, .7);
}

.vs-dot.is-history {
    background: #f4c46b;
}

.vs-main {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.vs-caret {
    font-size: 11px;
    color: #7c93ab;
    flex: none;
}

.is-compact .vs-trigger {
    height: 26px;
    font-size: 10px;
}

.vs-menu-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 18px;
    padding: 4px 12px 6px;
    color: #7c93ab;
    font: 600 10px/1.2 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .12em;
    text-transform: uppercase;
}

.vs-menu-head small {
    color: #55708c;
    letter-spacing: .04em;
    text-transform: none;
}

.vs-item-main {
    display: flex;
    align-items: center;
    gap: 7px;
}

.vs-item-main b {
    font-weight: 600;
    color: #e8f0fa;
}

.vs-active-tag,
.vs-history-tag {
    font-style: normal;
    font-size: 9px;
    padding: 1px 4px;
    border-radius: 2px;
}

.vs-active-tag {
    color: #60d5a2;
    border: 1px solid rgba(96, 213, 162, .5);
}

.vs-history-tag {
    color: #f4c46b;
    border: 1px solid rgba(244, 196, 107, .45);
}

.vs-item-sub {
    display: block;
    color: #7c93ab;
    font-size: 10px;
    line-height: 1.5;
}

.vs-empty {
    color: #7c93ab;
    font-size: 11px;
}

:deep(.el-dropdown-menu__item.is-current) {
    background: rgba(87, 222, 244, .1);
}
</style>
