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
            <VersionSelector v-if="context.isJava && !context.isLocal" />
            <div class="header-spacer"></div>
            <div class="header-actions">
                <button type="button" class="ghost-button" @click="openOverview">返回总览</button>
                <button type="button" class="primary-button" @click="openWorkspace">进入工作台</button>
            </div>
        </header>

        <section v-if="context.isJava && context.loading && !context.ready" class="state-wrap">
            <StatePanel kind="loading" title="正在解析项目与版本"
                :message="`正在读取 project ${context.projectId || '—'} 的版本信息…`" />
        </section>

        <section v-else-if="context.error" class="state-wrap">
            <StatePanel :kind="stateKind" :title="context.error.title" :message="context.error.message"
                :detail="context.error.detail ?? ''" :trace-id="context.error.traceId ?? ''"
                action-label="同源重试" @action="context.retry">
                <template #actions>
                    <button type="button" class="state-ghost" @click="router.push(projectsLink())">返回项目中心</button>
                </template>
            </StatePanel>
        </section>

        <section v-else-if="context.emptyReason" class="state-wrap">
            <StatePanel kind="empty" title="暂无可用的建模版本" :message="context.emptyReason"
                action-label="刷新版本" @action="context.retry" />
        </section>

        <section v-else class="modeling-body">
            <div class="body-head">
                <div>
                    <p class="eyebrow">PROJECT DATA · MODELING</p>
                    <h1>钻孔双表 → 后台建模 → READY 版本</h1>
                    <p class="lead">
                        本页路由与版本上下文已就绪。上传、六阶段进度、逐行诊断、重试与成功直达版本
                        由 U04 按 M03 契约接入；U02 不伪造任务与诊断数据。
                    </p>
                </div>
                <div class="context-card">
                    <span>当前上下文</span>
                    <b>{{ context.isJava ? `project ${context.projectId} · ${context.versionSummary}` : context.sourceText }}</b>
                    <small>{{ context.isJava ? (context.project?.crsKey || 'CRS —') : '历史项目 / 夹具模式' }}</small>
                </div>
            </div>

            <div class="modeling-grid">
                <section class="panel upload-panel">
                    <header class="panel-head"><span>01 · 新建建模任务</span><small>U04</small></header>
                    <div class="dropzone-row">
                        <div class="dropzone">
                            <el-icon><UploadFilled /></el-icon>
                            <b>钻孔位置表</b>
                            <span>name / x / y / z</span>
                        </div>
                        <div class="dropzone">
                            <el-icon><UploadFilled /></el-icon>
                            <b>钻孔分层长表</b>
                            <span>钻孔名称 / 地层名称 / 深度 / 厚度</span>
                        </div>
                    </div>
                    <dl class="form-meta">
                        <div><dt>模板</dt><dd>borehole-xlsx/v1</dd></div>
                        <div><dt>depthConvention</dt><dd>top_bottom（模板决定，只读）</dd></div>
                        <div><dt>CRS</dt><dd>{{ context.project?.crsKey || '—' }}</dd></div>
                    </dl>
                    <button type="button" class="disabled-action" disabled title="U04 接入 M03 上传接口">
                        提交建模（U04 接入）
                    </button>
                </section>

                <section class="panel progress-panel">
                    <header class="panel-head"><span>02 · 当前任务</span><small>U04</small></header>
                    <div class="stage-timeline">
                        <div v-for="stage in stages" :key="stage.key" class="stage-item">
                            <i></i>
                            <b>{{ stage.label }}</b>
                            <span>{{ stage.range }}</span>
                        </div>
                    </div>
                    <p class="panel-note">
                        六阶段：QUEUED → VALIDATING_INPUT → MODELING → PREPARING_PACKAGE →
                        IMPORTING → SUCCESS；失败任务保留发生阶段与 traceId。
                    </p>
                </section>

                <section class="panel jobs-panel">
                    <header class="panel-head"><span>03 · 任务列表与诊断</span><small>U04</small></header>
                    <div class="empty-table" aria-hidden="true">
                        <i v-for="n in 4" :key="n"></i>
                    </div>
                    <p class="panel-note">任务号、状态、阶段、版本与逐行诊断将在 U04 读取建模任务接口后展示。</p>
                </section>
            </div>
        </section>
    </main>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SourceBadge from '@/components/common/SourceBadge.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import { useProjectContext } from '@/composables/useProjectContext'
import { overviewLink, projectsLink, workspaceLink } from '@/router/links'

/**
 * 建模任务页（二期 U02 路由/上下文骨架）。
 * U04 负责双表上传、SSE/轮询、诊断与重试；这里只保留布局骨架和上下文入口，
 * 所有演示任务号、百分比、诊断行都不写死。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })

const projectName = computed(() => {
    if (context.project?.name) return context.project.name
    const routeId = String(route.params.projectId ?? '')
    return routeId === 'local' ? '本地演示工作区' : `项目 ${routeId || '—'}`
})

const stateKind = computed(() => {
    switch (context.error?.kind) {
        case 'forbidden': return 'forbidden' as const
        case 'unauthorized': return 'unauthorized' as const
        case 'not-found': return 'notfound' as const
        default: return 'error' as const
    }
})

const stages = [
    { key: 'QUEUED', label: '排队', range: '0%' },
    { key: 'VALIDATING_INPUT', label: '校验输入', range: '1–9%' },
    { key: 'MODELING', label: '建模', range: '10–79%' },
    { key: 'PREPARING_PACKAGE', label: '打包', range: '80–89%' },
    { key: 'IMPORTING', label: '导入', range: '90–99%' },
    { key: 'SUCCESS', label: '完成', range: '100%' },
]

function openOverview() {
    router.push(overviewLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function openWorkspace() {
    router.push(workspaceLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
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
    padding: 22px 24px;
    overflow: auto;
}

.body-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    margin-bottom: 18px;
}

.eyebrow {
    margin: 0 0 6px;
    color: #57def4;
    font: 600 10px/1.2 Bahnschrift, sans-serif;
    letter-spacing: .16em;
}

.body-head h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
}

.lead {
    max-width: 720px;
    margin: 8px 0 0;
    color: #a9bed4;
    font-size: 12px;
    line-height: 1.8;
}

.context-card {
    flex: none;
    min-width: 260px;
    padding: 12px 14px;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.context-card span { display: block; color: #7c93ab; font-size: 10px; }
.context-card b { display: block; margin-top: 4px; font-size: 13px; }
.context-card small { display: block; margin-top: 3px; color: #55708c; font-size: 10px; }

.modeling-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    gap: 14px;
}

.panel {
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.jobs-panel { grid-column: 1 / -1; }

.panel-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid #1e3149;
    color: #a9bed4;
    font: 600 10px/1.2 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .14em;
}

.panel-head small { color: #55708c; letter-spacing: .04em; }

.dropzone-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    padding: 14px;
}

.dropzone {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 22px 12px;
    border: 1px dashed #304760;
    border-radius: 3px;
    color: #7c93ab;
    text-align: center;
}

.dropzone .el-icon { font-size: 24px; color: #57def4; opacity: .7; }
.dropzone b { color: #d7e6f5; font-size: 12px; font-weight: 500; }
.dropzone span { font-size: 10px; }

.form-meta {
    margin: 0;
    padding: 0 14px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.form-meta div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 11px;
}

.form-meta dt { color: #7c93ab; }
.form-meta dd { margin: 0; color: #d7e6f5; text-align: right; }

.disabled-action {
    margin: 0 14px 14px;
    width: calc(100% - 28px);
    height: 32px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: #16263a;
    color: #55708c;
    font-size: 12px;
    cursor: not-allowed;
}

.stage-timeline {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 14px;
}

.stage-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 74px;
    padding: 7px 8px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #0d1724;
}

.stage-item i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #57def4;
    opacity: .65;
}

.stage-item b { font-size: 10px; font-weight: 500; color: #d7e6f5; }
.stage-item span { color: #55708c; font-size: 9px; }

.panel-note {
    margin: 0;
    padding: 0 14px 14px;
    color: #55708c;
    font-size: 10px;
    line-height: 1.7;
}

.empty-table {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 14px;
}

.empty-table i {
    height: 22px;
    border-radius: 2px;
    background: linear-gradient(90deg, #16263a, #1c3048, #16263a);
    opacity: .7;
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

@media (max-width: 1000px) {
    .modeling-page { height: auto; min-height: 100vh; overflow: auto; }
    .modeling-header { flex-wrap: wrap; height: auto; padding: 10px 16px; }
    .modeling-grid { grid-template-columns: 1fr; }
    .body-head { flex-direction: column; }
    .context-card { min-width: 0; width: 100%; }
}
</style>
