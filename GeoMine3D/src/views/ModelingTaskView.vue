<template>
    <main class="modeling-page" data-testid="modeling-page" :data-context-key="context.contextKey"
        :data-source="context.context.source">
        <div v-if="context.loading" class="context-progress" aria-hidden="true"></div>

        <header class="modeling-header">
            <button class="brand-button" type="button" @click="router.push(projectsLink())">
                <span class="brand-glyph">G</span><b>GEOMINE</b>
            </button>
            <div class="project-identity">
                <span>MODELING TASK · 建模任务</span>
                <strong>{{ projectName }}</strong>
            </div>
            <SourceBadge />
            <VersionSelector v-if="context.isJava && !context.isLocal && context.version" />
            <div class="header-spacer"></div>
            <div class="header-actions">
                <button type="button" class="ghost-button" @click="openOverview">返回总览</button>
                <button type="button" class="primary-button" @click="openWorkspace">进入工作台</button>
            </div>
        </header>

        <!-- 上下文解析：Java 项目/版本就绪前不渲染上传表单，避免把任务提交到旧项目 -->
        <section v-if="context.isJava && context.loading && !context.ready" class="state-wrap">
            <StatePanel kind="loading" title="正在解析项目与版本"
                :message="`正在读取 project ${context.projectId || '—'} 的版本信息…`" />
        </section>

        <!-- 401 / 403 / 404 / 网络：按错误类型给不同文案与下一步 -->
        <section v-else-if="context.error" class="state-wrap">
            <StatePanel :kind="stateKind" :title="context.error.title" :message="context.error.message"
                :detail="context.error.detail ?? ''" :trace-id="context.error.traceId ?? ''"
                :action-label="context.error.action || '同源重试'" @action="handleStateAction">
                <template #actions>
                    <button type="button" class="state-ghost" @click="router.push(projectsLink())">返回项目中心</button>
                </template>
            </StatePanel>
        </section>

        <!-- 建模入口只对 Java 数据源开放：Python/Fixture 保留首版建模弹窗，不混用两套任务 -->
        <section v-else-if="!context.isJava" class="state-wrap">
            <StatePanel kind="info" title="建模任务需要 Java 数据服务"
                message="当前为历史 Python 项目或夹具模式。二期建模任务走 Java M03 接口：请从项目中心的 Java 项目卡进入，或使用 ?source=java 打开。"
                action-label="返回项目中心" @action="router.push(projectsLink())" />
        </section>

        <section v-else class="modeling-body">
            <div class="body-head">
                <div class="head-copy">
                    <p class="eyebrow">PROJECT DATA · MODELING</p>
                    <h1>钻孔建模任务</h1>
                    <p class="lead">
                        上传位置表与层段表 → M01 逐行校验 → Python 引擎建模 → W2 导入 → READY 版本。
                        上传传输与后台任务进度分开显示；失败可用原输入重试。
                    </p>
                    <div class="head-chips">
                        <span>契约 <b>borehole-csv/v1</b></span>
                        <span>深度 <b>top_bottom</b></span>
                        <span>项目 <b>{{ context.projectId }}</b></span>
                        <span>CRS <b>{{ crsText }}</b></span>
                        <span v-if="context.emptyReason" class="warn-chip">项目暂无 READY 版本，可先建模</span>
                    </div>
                </div>
                <div class="context-card">
                    <span>当前上下文</span>
                    <b>{{ context.project?.name || projectName }}</b>
                    <small>{{ versionText }}</small>
                    <small class="mono">{{ context.contextKey }}</small>
                </div>
            </div>

            <div class="modeling-grid">
                <ModelingUploadForm ref="uploadRef" :project-id="context.projectId" :project-name="projectName"
                    :crs-key="crsText" :version-text="versionText" :disabled="!context.isJava"
                    :submitting="store.submitting" :upload-percent="store.uploadPercent"
                    :submit-error="store.submitError" :error-count="store.diagnostics.errorCount"
                    :locate="locate" :initial-parameters="store.lastParameters()" @submit="handleSubmit"
                    @clear-locate="locate = null" />

                <JobProgressCard :task="store.selectedTask" :stream-state="store.streamState"
                    :stream-note="store.streamNote" :retrying="!!store.retryingId"
                    :action-error="store.actionError" @retry="handleRetry" @refresh="store.refresh()"
                    @open-version="openVersion(store.selectedTask)" />
            </div>

            <div class="modeling-grid lower">
                <JobTable :tasks="store.tasks" :visible-tasks="store.visibleTasks" :meta="store.meta"
                    :filter="store.filter" :selected-id="store.selectedTask?.id ?? null"
                    :loading="store.listLoading" :list-error="store.listError"
                    @update:filter="setFilter" @select="handleSelect" @refresh="store.loadTasks(false)"
                    @retry="handleRetryById" @open-version="openVersion" />

                <DiagnosticsTable :task="store.submitError ? null : store.selectedTask" :bundle="store.diagnostics"
                    @locate="handleLocate" />
            </div>
        </section>
    </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SourceBadge from '@/components/common/SourceBadge.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import ModelingUploadForm from '@/components/modeling/ModelingUploadForm.vue'
import JobProgressCard from '@/components/modeling/JobProgressCard.vue'
import JobTable from '@/components/modeling/JobTable.vue'
import DiagnosticsTable from '@/components/modeling/DiagnosticsTable.vue'
import { useProjectContext } from '@/composables/useProjectContext'
import { useModelingStore, type ModelingTaskFilter } from '@/stores/modelingStore'
import type { ModelingTaskView, SubmitModelingInput } from '@/types/modeling'
import { overviewLink, projectsLink, workspaceLink } from '@/router/links'

/**
 * 建模任务页（二期 U04）。
 *
 * 数据流：
 * - 路由/版本上下文由 `useProjectContext` 统一解析；
 * - 任务、诊断、SSE 与降级轮询在 `modelingStore`；
 * - 上传表单只做文件与参数编辑，提交后把“上传进度”和“后台进度”分开呈现。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })
const store = useModelingStore()

const uploadRef = ref<InstanceType<typeof ModelingUploadForm> | null>(null)
const locate = ref<{ file: string; row: number | null } | null>(null)
let loadedKey = ''

const projectName = computed(() => {
    if (context.project?.name) return context.project.name
    const routeId = String(route.params.projectId ?? '')
    return routeId === 'local' ? '本地演示工作区' : `项目 ${routeId || '—'}`
})

const crsText = computed(() => context.project?.crsKey || '—')

const versionText = computed(() => {
    if (!context.isJava) return context.sourceText
    if (context.version) return context.versionSummary
    if (context.emptyReason) return '无 READY 版本'
    return '版本未解析'
})

const stateKind = computed(() => {
    switch (context.error?.kind) {
        case 'forbidden': return 'forbidden' as const
        case 'unauthorized': return 'unauthorized' as const
        case 'not-found': return 'notfound' as const
        default: return 'error' as const
    }
})

/**
 * 只加载“真实 Java 项目 + 上下文已就绪 + 没有 403/404”的组合；
 * 同一上下文的重复触发（URL 回写、版本变化）不重复拉任务列表。
 */
function syncProject() {
    const key = `${context.isJava}|${context.projectId}|${context.ready}|${!!context.error}`
    if (key === loadedKey) return
    loadedKey = key
    if (!context.isJava || !context.ready || context.error || !context.projectId) return
    uploadRef.value?.reset()
    locate.value = null
    void store.setProject(context.projectId)
}

watch(
    () => [context.isJava, context.projectId, context.ready, context.error] as const,
    syncProject,
    { immediate: true },
)

onBeforeUnmount(() => {
    // 离开页面必须断流，避免旧任务 SSE 回填到下一次进入
    store.stop()
})

async function handleSubmit(input: SubmitModelingInput) {
    locate.value = null
    const task = await store.submit(input)
    if (!task) {
        // 422 不创建任务行；把视线引导到右侧诊断表
        document.querySelector('[data-testid="modeling-diagnostics"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
}

function handleRetry() {
    const task = store.selectedTask
    if (task) void store.retry(task.id)
}

function handleRetryById(taskId: string) {
    void store.retry(taskId)
}

function handleSelect(taskId: string) {
    void store.selectTask(taskId)
}

function setFilter(filter: ModelingTaskFilter) {
    store.filter = filter
}

function handleLocate(target: { file: string; row: number | null }) {
    locate.value = target
    document.querySelector('[data-testid="modeling-upload-form"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function handleStateAction() {
    void context.retry()
}

function openVersion(task: ModelingTaskView | null) {
    const versionId = task?.versionId || context.versionId
    router.push(workspaceLink(context.projectId, versionId))
}

function openOverview() {
    router.push(overviewLink(context.projectId, context.isJava ? context.versionId : null))
}

function openWorkspace() {
    router.push(workspaceLink(context.projectId, context.isJava ? context.versionId : null))
}
</script>

<style scoped>
.modeling-page {
    width: 100vw;
    height: 100vh;
    display: grid;
    grid-template-rows: 64px minmax(0, 1fr);
    background: #070c15;
    color: #e8f0fa;
    font-family: Inter, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
    overflow: hidden;
}

.context-progress {
    position: fixed;
    inset: 0 0 auto;
    height: 2px;
    z-index: 20;
    background: linear-gradient(90deg, transparent, #57def4, transparent);
    animation: context-progress 1.2s ease-in-out infinite;
}

@keyframes context-progress {
    0% { transform: translateX(-40%); opacity: .4; }
    50% { opacity: 1; }
    100% { transform: translateX(40%); opacity: .4; }
}

.modeling-header {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 24px;
    border-bottom: 1px solid #1e3149;
    background: #0a111d;
}

.brand-button {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 10px;
    border: 0;
    border-right: 1px solid #1e3149;
    background: transparent;
    color: #e8f0fa;
    cursor: pointer;
    font: 700 12px Bahnschrift, sans-serif;
    letter-spacing: .12em;
}

.brand-glyph {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    background: #57def4;
    color: #071018;
    font-weight: 800;
}

.project-identity {
    display: flex;
    flex-direction: column;
    min-width: 190px;
    max-width: 300px;
    padding-right: 10px;
}

.project-identity span {
    color: #7c93ab;
    font: 600 9px/1.2 Bahnschrift, sans-serif;
    letter-spacing: .14em;
}

.project-identity strong {
    margin-top: 3px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 600;
}

.header-spacer { flex: 1; }
.header-actions { display: flex; gap: 8px; }

.ghost-button,
.primary-button {
    height: 32px;
    padding: 0 13px;
    border-radius: 3px;
    font-size: 12px;
    cursor: pointer;
}

.ghost-button {
    border: 1px solid #304760;
    background: transparent;
    color: #a9bed4;
}

.ghost-button:hover { border-color: #57def4; color: #e8f0fa; }

.primary-button {
    border: 1px solid #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
    font-weight: 600;
}

.state-wrap {
    display: grid;
    place-items: center;
    padding: 40px;
    overflow: auto;
}

.modeling-body {
    min-height: 0;
    padding: 16px 24px 22px;
    overflow: auto;
}

.body-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    margin-bottom: 12px;
}

.eyebrow {
    margin: 0 0 5px;
    color: #57def4;
    font: 600 10px/1.2 Bahnschrift, sans-serif;
    letter-spacing: .16em;
}

.body-head h1 {
    margin: 0;
    font-size: 23px;
    font-weight: 600;
}

.lead {
    max-width: 760px;
    margin: 6px 0 0;
    color: #a9bed4;
    font-size: 11.5px;
    line-height: 1.7;
}

.head-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 8px;
}

.head-chips span {
    padding: 2px 6px;
    border: 1px solid #1e3149;
    border-radius: 2px;
    background: #0d1724;
    color: #7c93ab;
    font-size: 9px;
}

.head-chips b {
    color: #a9bed4;
    font-family: Bahnschrift, Consolas, monospace;
    font-weight: 600;
}

.head-chips .warn-chip {
    border-color: rgba(244, 196, 107, .4);
    color: #f4c46b;
    background: rgba(244, 196, 107, .06);
}

.context-card {
    flex: none;
    min-width: 250px;
    max-width: 320px;
    padding: 10px 12px;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.context-card span { display: block; color: #7c93ab; font-size: 9px; }
.context-card b { display: block; margin-top: 3px; font-size: 12px; }
.context-card small { display: block; margin-top: 2px; color: #55708c; font-size: 9.5px; }
.context-card small.mono { font-family: Bahnschrift, Consolas, monospace; }

.modeling-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
    gap: 12px;
}

.modeling-grid.lower {
    margin-top: 12px;
    align-items: stretch;
}

.state-ghost {
    height: 28px;
    padding: 0 12px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    font-size: 12px;
    cursor: pointer;
}

@media (max-width: 1180px) {
    .modeling-grid { grid-template-columns: 1fr; }
    .body-head { flex-direction: column; }
    .context-card { min-width: 0; width: 100%; max-width: none; }
}

@media (max-width: 900px) {
    .modeling-page { height: auto; min-height: 100vh; overflow: auto; }
    .modeling-header { flex-wrap: wrap; height: auto; padding: 10px 16px; }
    .modeling-body { padding: 14px 16px 20px; }
}
</style>
