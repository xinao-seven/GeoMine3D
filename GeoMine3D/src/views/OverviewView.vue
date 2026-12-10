<template>
    <main class="overview-page" data-testid="overview-page" :data-context-key="context.contextKey"
        :data-source="context.context.source">
        <!-- 版本解析/切换时的 2px 顶部进度条（设计稿 §4.2） -->
        <div v-if="context.loading" class="context-progress" aria-hidden="true"></div>

        <header class="overview-header">
            <button class="brand-button" type="button" @click="router.push(projectsLink())">
                <span class="brand-glyph">G</span>
                <b>GEOMINE</b>
            </button>
            <div class="project-identity">
                <span>PROJECT OVERVIEW · 总览</span>
                <strong>{{ projectName }}</strong>
            </div>
            <SourceBadge />
            <VersionSelector v-if="context.isJava && !context.isLocal" />
            <div class="header-spacer"></div>
            <div class="header-actions">
                <button type="button" class="ghost-button" @click="openOverviewGuide">
                    总览说明
                </button>
                <button type="button" class="ghost-button" @click="openThesis">
                    论文出图
                </button>
                <button type="button" class="primary-button" @click="openWorkspace">
                    进入分析工作台
                </button>
            </div>
        </header>

        <!-- 加载中：骨架保持最终尺寸，避免页面跳动 -->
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

        <!-- 有效空：项目存在但没有 READY 版本 -->
        <section v-else-if="context.emptyReason" class="state-wrap">
            <StatePanel kind="empty" title="暂无可展示的版本" :message="context.emptyReason"
                action-label="刷新版本" @action="context.retry">
                <template #actions>
                    <button v-if="context.isJava" type="button" class="state-ghost" @click="openModeling">去建模任务</button>
                </template>
            </StatePanel>
        </section>

        <template v-else>
            <section class="overview-grid">
                <!-- 左栏：KPI + 版本卡 + 资产占位 -->
                <aside class="overview-left">
                    <div class="kpi-grid">
                        <div v-for="kpi in kpis" :key="kpi.label" class="kpi-card">
                            <span>{{ kpi.label }}</span>
                            <b>{{ kpi.value }}</b>
                            <small>{{ kpi.hint }}</small>
                        </div>
                    </div>

                    <section class="panel version-card">
                        <header class="panel-head">
                            <span>VERSION</span>
                            <SourceBadge :source="context.context.source" />
                        </header>
                        <dl>
                            <div><dt>项目</dt><dd>{{ projectName }}</dd></div>
                            <div><dt>数据源</dt><dd>{{ context.sourceText }}{{ context.isJava ? ` · project ${context.projectId}` : '' }}</dd></div>
                            <div><dt>版本</dt><dd>{{ context.isJava ? context.versionSummary : '无 Java 版本' }}</dd></div>
                            <div><dt>CRS</dt><dd>{{ crsText }}</dd></div>
                            <div><dt>竖向显示</dt><dd>{{ zScaleText }}</dd></div>
                            <div><dt>原点</dt><dd>{{ originText }}</dd></div>
                        </dl>
                        <button v-if="context.isJava" type="button" class="link-button" @click="openModeling">
                            建模任务 →
                        </button>
                    </section>

                    <section class="panel asset-panel">
                        <header class="panel-head"><span>ASSETS</span><small>U03 接入</small></header>
                        <div class="skeleton-list" aria-hidden="true">
                            <i v-for="n in 8" :key="n"></i>
                        </div>
                        <p class="panel-note">资产清单、层色与对象统计将在 U03 读取当前版本后展示。</p>
                    </section>
                </aside>

                <!-- 中栏：模型舞台（U03 接入 Three.js 渲染） -->
                <section class="panel model-stage">
                    <header class="panel-head">
                        <span>MODEL STAGE · 三维总览</span>
                        <small>{{ context.isJava ? `${context.versionNoLabel} · ${context.versionState}` : context.sourceText }}</small>
                    </header>
                    <div class="stage-placeholder" aria-label="三维模型舞台占位">
                        <div class="stage-rings" aria-hidden="true"><i></i><i></i><i></i></div>
                        <div class="stage-copy">
                            <b>总览模型舞台</b>
                            <span>同一版本的分层模型、B—B′ 剖面与视角预设将在 U03 接入。</span>
                            <small>路由与版本上下文已就绪：{{ context.contextKey }}</small>
                        </div>
                    </div>
                    <footer class="stage-foot">
                        <span>同源 3D + 2D</span>
                        <span>对象 / 环数 U03 统计</span>
                        <span>显示倍率 {{ zScaleText }}</span>
                    </footer>
                </section>

                <!-- 右栏：图表占位（U03） -->
                <aside class="overview-right">
                    <section class="panel chart-panel">
                        <header class="panel-head"><span>剖面环数</span><small>U03</small></header>
                        <div class="chart-placeholder" aria-hidden="true">
                            <i v-for="(height, index) in [42, 64, 88, 72, 56, 38, 26, 20]" :key="index"
                                :style="{ height: `${height}%` }"></i>
                        </div>
                        <p class="panel-note">各对象剖面环数按版本资产与剖面接口统计。</p>
                    </section>
                    <section class="panel chart-panel">
                        <header class="panel-head"><span>取样与层段</span><small>U03</small></header>
                        <div class="chart-line" aria-hidden="true"></div>
                        <p class="panel-note">剖面中点虚拟孔、邻近钻孔与 20 层厚度图。</p>
                    </section>
                    <section class="panel chart-panel">
                        <header class="panel-head"><span>剖面统计</span><small>U03</small></header>
                        <dl class="mini-stats">
                            <div><dt>剖面对象</dt><dd>—</dd></div>
                            <div><dt>剖面环</dt><dd>—</dd></div>
                            <div><dt>净面积</dt><dd>—</dd></div>
                        </dl>
                    </section>
                </aside>
            </section>

            <!-- 底部动态：U03 接版本发布/任务时间线 -->
            <footer class="activity-bar">
                <span class="activity-label">ACTIVITY</span>
                <div class="activity-item is-latest">
                    <b>{{ context.isJava ? '版本上下文已解析' : '本地/夹具上下文已就绪' }}</b>
                    <span>{{ context.isJava ? `${context.versionNoLabel} · ${context.versionState}` : context.sourceText }}</span>
                </div>
                <div class="activity-item">
                    <b>路由骨架</b>
                    <span>总览 / 工作台 / 建模任务 / 论文截图</span>
                </div>
                <span class="activity-note">版本发布与任务动态将在 U03/U04 接入接口。</span>
            </footer>
        </template>
    </main>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import SourceBadge from '@/components/common/SourceBadge.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import { useProjectContext } from '@/composables/useProjectContext'
import { modelingLink, projectsLink, thesisLink, workspaceLink } from '@/router/links'

/**
 * 总览大屏（二期 U02 路由/上下文骨架）。
 *
 * U02 负责：路由、版本上下文、来源徽标、版本切换、401/403/404 状态与页面骨架。
 * 指标、模型舞台、ECharts 图表与版本动态按拆解属于 U03；本页用占位块明确标注，
 * 不伪造真实数值。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })

const projectName = computed(() => {
    if (context.project?.name) return context.project.name
    const routeId = String(route.params.projectId ?? '')
    if (routeId === 'local') return '本地演示工作区'
    return `项目 ${routeId || '—'}`
})

const crsText = computed(() => context.project?.crsKey
    || context.version?.crsKey
    || (context.isJava ? '—' : '冻结夹具（B—B′ 论文口径）'))

const zScaleText = computed(() => {
    const scale = context.version?.displayZScale ?? 20
    return `${scale}×`
})

const originText = computed(() => {
    const origin = context.version?.originM
    if (!origin) return '—'
    return `${origin.x.toFixed(3)}, ${origin.y.toFixed(3)}, ${origin.z.toFixed(3)} m`
})

const kpis = computed(() => [
    // U02 只搭骨架：不写死 12-04 包的 8/27/12/268，避免其它版本显示假数字
    { label: '地质对象', value: '—', hint: 'U03 按当前版本统计' },
    { label: '剖面环', value: '—', hint: 'U03 读取剖面接口' },
    { label: '实测孔', value: '—', hint: 'U03 读取钻孔快照' },
    { label: '层段', value: '—', hint: 'U03 读取钻孔快照' },
])

/** 把结构化错误映射到状态面板的图标/颜色 */
const stateKind = computed(() => {
    switch (context.error?.kind) {
        case 'forbidden': return 'forbidden' as const
        case 'unauthorized': return 'unauthorized' as const
        case 'not-found': return 'notfound' as const
        default: return 'error' as const
    }
})

function handleStateAction() {
    if (context.error?.kind === 'forbidden' || context.error?.kind === 'not-found') {
        router.push(projectsLink())
        return
    }
    void context.retry()
}

function openWorkspace() {
    router.push(workspaceLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function openModeling() {
    router.push(modelingLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function openThesis() {
    router.push(thesisLink(String(route.params.projectId ?? ''), 'fig5-4', context.isJava ? context.versionId : null))
}

function openOverviewGuide() {
    ElMessage.info('U02 已交付总览路由与版本上下文；指标、模型舞台与图表由 U03 接入真实版本数据。')
}
</script>

<style scoped>
.overview-page {
    width: 100vw;
    height: 100vh;
    display: grid;
    grid-template-rows: 64px minmax(0, 1fr) auto;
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

.overview-header {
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

.header-spacer {
    flex: 1;
}

.header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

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

.ghost-button:hover {
    border-color: #57def4;
    color: #e8f0fa;
}

.primary-button {
    border: 1px solid #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
    font-weight: 600;
}

.primary-button:hover {
    background: rgba(87, 222, 244, .24);
}

.state-wrap {
    display: grid;
    place-items: center;
    padding: 40px;
    overflow: auto;
}

.overview-grid {
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(240px, 3fr) minmax(0, 6fr) minmax(260px, 3fr);
    gap: 16px;
    padding: 16px 24px;
    overflow: auto;
}

.overview-left,
.overview-right {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
}

.panel {
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.panel-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-bottom: 1px solid #1e3149;
    color: #a9bed4;
    font: 600 10px/1.2 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .14em;
}

.panel-head small {
    color: #55708c;
    letter-spacing: .04em;
    font-weight: 500;
}

.kpi-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.kpi-card {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 11px 12px;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.kpi-card span {
    color: #7c93ab;
    font-size: 10px;
}

.kpi-card b {
    color: #e8f0fa;
    font: 500 26px/1.1 'JetBrains Mono', Consolas, monospace;
    font-variant-numeric: tabular-nums;
}

.kpi-card small {
    color: #55708c;
    font-size: 9px;
}

.version-card dl,
.mini-stats {
    margin: 0;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
}

.version-card dl div,
.mini-stats div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 11px;
}

.version-card dt,
.mini-stats dt {
    color: #7c93ab;
    flex: none;
}

.version-card dd,
.mini-stats dd {
    margin: 0;
    color: #d7e6f5;
    text-align: right;
    word-break: break-all;
}

.link-button {
    margin: 0 12px 12px;
    padding: 0;
    border: 0;
    background: transparent;
    color: #57def4;
    font-size: 11px;
    cursor: pointer;
}

.skeleton-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 10px 12px;
}

.skeleton-list i {
    height: 16px;
    border-radius: 2px;
    background: linear-gradient(90deg, #16263a, #1c3048, #16263a);
    opacity: .75;
}

.panel-note {
    margin: 0;
    padding: 0 12px 12px;
    color: #55708c;
    font-size: 10px;
    line-height: 1.6;
}

.model-stage {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
}

.stage-placeholder {
    position: relative;
    flex: 1;
    display: grid;
    place-items: center;
    min-height: 260px;
    background:
        radial-gradient(circle at 50% 42%, rgba(87, 222, 244, .08), transparent 55%),
        linear-gradient(rgba(48, 71, 96, .16) 1px, transparent 1px),
        linear-gradient(90deg, rgba(48, 71, 96, .16) 1px, transparent 1px);
    background-size: auto, 40px 40px, 40px 40px;
}

.stage-rings i {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 190px;
    height: 190px;
    border: 1px solid rgba(87, 222, 244, .24);
    border-radius: 50%;
    transform: translate(-50%, -50%) rotateX(68deg);
}

.stage-rings i:nth-child(2) {
    width: 300px;
    height: 300px;
    opacity: .55;
}

.stage-rings i:nth-child(3) {
    width: 420px;
    height: 420px;
    opacity: .3;
}

.stage-copy {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    max-width: 460px;
    padding: 20px;
    text-align: center;
}

.stage-copy b {
    font-size: 18px;
    font-weight: 600;
}

.stage-copy span {
    color: #a9bed4;
    font-size: 12px;
    line-height: 1.7;
}

.stage-copy small {
    color: #55708c;
    font-family: 'JetBrains Mono', Consolas, monospace;
    font-size: 9px;
    word-break: break-all;
}

.stage-foot {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px;
    border-top: 1px solid #1e3149;
    color: #55708c;
    font-size: 10px;
}

.chart-panel {
    min-height: 0;
}

.chart-placeholder {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    height: 110px;
    padding: 12px 14px 0;
}

.chart-placeholder i {
    flex: 1;
    border-radius: 1px 1px 0 0;
    background: linear-gradient(180deg, rgba(87, 222, 244, .7), rgba(87, 222, 244, .12));
}

.chart-line {
    height: 64px;
    margin: 12px 14px 0;
    background:
        linear-gradient(120deg, transparent 0 18%, rgba(155, 140, 255, .4) 18.5% 19%, transparent 19.5% 38%, rgba(87, 222, 244, .45) 38.5% 39%, transparent 39.5% 100%);
    border-bottom: 1px solid #304760;
}

.activity-bar {
    display: flex;
    align-items: center;
    gap: 16px;
    min-height: 60px;
    padding: 8px 24px;
    border-top: 1px solid #1e3149;
    background: #0a111d;
}

.activity-label {
    color: #57def4;
    font: 600 9px Bahnschrift, sans-serif;
    letter-spacing: .14em;
}

.activity-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 12px;
    border-left: 1px solid #304760;
    font-size: 11px;
}

.activity-item b {
    color: #d7e6f5;
    font-weight: 500;
}

.activity-item span {
    color: #7c93ab;
    font-size: 10px;
}

.activity-item.is-latest b {
    color: #57def4;
}

.activity-note {
    margin-left: auto;
    color: #55708c;
    font-size: 10px;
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

@media (max-width: 1280px) {
    .overview-grid {
        grid-template-columns: minmax(220px, 1fr) minmax(0, 1.6fr);
        grid-template-areas: "left stage" "right right";
    }

    .overview-left { grid-area: left; }
    .model-stage { grid-area: stage; }
    .overview-right { grid-area: right; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 900px) {
    .overview-page { overflow: auto; height: auto; min-height: 100vh; }
    .overview-header { flex-wrap: wrap; height: auto; padding: 10px 16px; }
    .overview-grid { grid-template-columns: 1fr; grid-template-areas: "left" "stage" "right"; padding: 12px 16px; }
    .overview-right { grid-template-columns: 1fr; }
    .activity-bar { flex-wrap: wrap; }
    .activity-note { margin-left: 0; }
}
</style>
