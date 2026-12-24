<template>
    <div class="version-selector" :class="{ 'is-compact': compact }">
        <el-dropdown ref="dropdownRef" trigger="click" placement="bottom-end"
            :disabled="!context.isJava || !context.hasVersionSelection" @command="onCommand">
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
                        <div class="vs-item-row">
                            <div class="vs-item-body">
                                <span class="vs-item-main">
                                    <b>v{{ item.versionNo ?? item.id }}</b>
                                    <em v-if="isActive(item.id)" class="vs-active-tag">活动</em>
                                    <em v-else class="vs-history-tag">历史版本</em>
                                </span>
                                <small class="vs-item-sub">
                                    {{ item.label || '未命名版本' }} · {{ item.state }}
                                    <template v-if="item.sealedAt"> · {{ formatTime(item.sealedAt) }}</template>
                                </small>
                            </div>
                            <span v-if="isAdmin" class="vs-item-actions" @click.stop @pointerdown.stop>
                                <template v-if="!isActive(item.id)">
                                    <el-button link size="small" class="vs-action-btn"
                                        :loading="busyVersionId === String(item.id) && busyAction === 'activate'"
                                        :disabled="Boolean(busyVersionId) && busyVersionId !== String(item.id)"
                                        title="设为项目活动版本"
                                        @click.stop="onActivate(item)">设为活动</el-button>
                                    <el-button link size="small" type="danger"
                                        class="vs-action-btn vs-delete-btn"
                                        :loading="busyVersionId === String(item.id) && busyAction === 'delete'"
                                        :disabled="Boolean(busyVersionId) && busyVersionId !== String(item.id)"
                                        title="删除该历史版本"
                                        @click.stop="onDelete(item)">删除</el-button>
                                </template>
                                <span v-else class="vs-active-hint"
                                    title="活动版本不能删除，请先设为其他版本/切换活动版本">活动版本不可删</span>
                            </span>
                        </div>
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
import { isAdmin } from '@/api/javaClient'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useWorkContextStore } from '@/stores/workContextStore'
import type { JavaVersionInfo } from '@/api/javaClient'

/**
 * 版本选择器（U01 设计稿 §2.3 / §4）。
 *
 * 显示规则：`v7 · READY · 活动` 三段信息同时可见；历史版本明确标注，
 * 并提供“回到活动版本”“设为活动”“删除”。切换后把 ?version= 写回 URL，
 * 保证刷新/分享可复现。`/workspace/local` 的旧 Java 演示不回写 URL。
 */
defineProps<{ compact?: boolean }>()

const context = useWorkContextStore()
const route = useRoute()
const router = useRouter()
const dropdownRef = ref<{ handleClose?: () => void } | null>(null)
const busyVersionId = ref<string | null>(null)
const busyAction = ref<'activate' | 'delete' | ''>('')

const triggerText = computed(() => {
    if (!context.isJava) return context.sourceText
    if (context.loading && !context.version) return '解析版本…'
    if (!context.version) return context.emptyReason ? '无可用版本' : '版本未解析'
    return context.versionSummary
})

const triggerTitle = computed(() => {
    if (!context.isJava) return '当前数据源没有可用版本'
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

/** 后端错误（含 code/traceId）转为单行提示；优先展示服务端 message */
function actionErrorText(error: unknown): string {
    const value = (error && typeof error === 'object' ? error : {}) as {
        detail?: string | null
        message?: string
        code?: string | null
        traceId?: string | null
    }
    const parts = [value.detail || value.message || '操作失败']
    if (value.code) parts.push(`（${value.code}）`)
    if (value.traceId) parts.push(`traceId ${value.traceId}`)
    return parts.join(' ')
}

function closeDropdown() {
    dropdownRef.value?.handleClose?.()
}

/**
 * 切换/回退版本后回写 URL；数组 query 原样保留（例如 toolbox/remote）。
 * 显式传入 nextVersionId 时以其为准（删除当前版本回退到活动版本时使用）；
 * null 表示清掉 version 参数。
 */
async function syncVersionQuery(nextVersionId?: string | null) {
    if (context.routeProjectId === 'local') return
    const versionId = nextVersionId === undefined ? context.versionId : nextVersionId
    if (!versionId) {
        if (route.query.version === undefined) return
        const query = { ...route.query }
        delete query.version
        await router.replace({ query })
        return
    }
    const current = Array.isArray(route.query.version) ? route.query.version[0] : route.query.version
    if (String(current ?? '') === String(versionId)) return
    await router.replace({ query: { ...route.query, version: String(versionId) } })
}

async function onCommand(command: string | number | Record<string, unknown>) {
    if (busyVersionId.value) return
    const value = String(command)
    if (value === '__active__') await context.selectActiveVersion()
    else await context.selectVersion(value)
    await syncVersionQuery()
}

/** 设为活动版本：调用发布接口并刷新项目/版本列表；当前查看的版本保持不变 */
async function onActivate(item: JavaVersionInfo) {
    if (busyVersionId.value) return
    busyVersionId.value = String(item.id)
    busyAction.value = 'activate'
    try {
        await context.activateVersion(String(item.id))
        ElMessage.success(`已将 v${item.versionNo ?? item.id} 设为活动版本`)
        closeDropdown()
    } catch (error) {
        ElMessage.error(actionErrorText(error))
    } finally {
        busyVersionId.value = null
        busyAction.value = ''
    }
}

/** 删除历史版本：先确认，成功后刷新列表；若当前查看被删版本则回到活动版本并更新 URL */
async function onDelete(item: JavaVersionInfo) {
    if (busyVersionId.value) return
    try {
        await ElMessageBox.confirm(
            `删除后该版本（v${item.versionNo ?? item.id} · ${item.label || '未命名版本'}）及其资源、书签、设置等将无法恢复。`,
            '删除历史版本',
            {
                confirmButtonText: '删除',
                cancelButtonText: '取消',
                type: 'warning',
                customClass: 'vs-confirm-box',
                confirmButtonClass: 'vs-confirm-danger',
            },
        )
    } catch {
        return // 用户取消
    }
    busyVersionId.value = String(item.id)
    busyAction.value = 'delete'
    try {
        const result = await context.deleteVersion(String(item.id))
        if (result.deletedCurrent) {
            await syncVersionQuery(result.nextVersionId)
        }
        ElMessage.success(`已删除版本 v${item.versionNo ?? item.id}`)
        closeDropdown()
    } catch (error) {
        ElMessage.error(actionErrorText(error))
    } finally {
        busyVersionId.value = null
        busyAction.value = ''
    }
}

/** 面板/取证用：返回当前版本对象的摘要（保留导出，避免模板重复拼字段） */
function summarizeVersion(item: JavaVersionInfo) {
    return { id: item.id, versionNo: item.versionNo, state: item.state, active: isActive(item.id) }
}
// 供模板/远程脚本识别选择器状态
defineExpose({ summarizeVersion })
</script>

<style>
/* 确认框传送到 body，使用与工作台一致的深色样式 */
.el-message-box.vs-confirm-box {
    background: #0d1726;
    border: 1px solid #23405c;
    --el-messagebox-title-color: #e8f0fa;
    --el-messagebox-content-color: #b7cbe2;
}
.vs-confirm-box .el-message-box__title { color: #e8f0fa; }
.vs-confirm-box .el-message-box__content { color: #b7cbe2; }
.vs-confirm-box .el-message-box__btns .el-button.vs-confirm-danger {
    --el-button-bg-color: #8f2f2f;
    --el-button-border-color: #b24a4a;
    --el-button-text-color: #fff;
    --el-button-hover-bg-color: #a83a3a;
    --el-button-hover-border-color: #c85a5a;
    --el-button-active-bg-color: #7d2727;
    --el-button-active-border-color: #9e3c3c;
}
.el-dropdown__popper .el-dropdown-menu.vs-menu {
    min-width: 320px;
    max-width: min(440px, calc(100vw - 24px));
}
</style>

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

.vs-item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    width: 100%;
    min-width: 0;
}

.vs-item-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.vs-item-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
    white-space: nowrap;
}

.vs-action-btn {
    height: 20px;
    padding: 0 4px !important;
    font-size: 10px !important;
}

.vs-item-actions :deep(.el-button + .el-button) {
    margin-left: 0;
}

.vs-delete-btn {
    color: #ff7b7b !important;
}

.vs-delete-btn:hover {
    color: #ffa0a0 !important;
}

.vs-active-hint {
    color: #60d5a2;
    font-size: 9px;
    white-space: nowrap;
}

.vs-empty {
    color: #7c93ab;
    font-size: 11px;
}

:deep(.el-dropdown-menu__item.is-current) {
    background: rgba(87, 222, 244, .1);
}
</style>
