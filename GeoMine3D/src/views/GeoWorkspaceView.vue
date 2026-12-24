<template>
    <main class="geo-workspace" :class="{ focused }" data-testid="workspace-page" :data-context-key="context.contextKey"
        :data-source="context.context.source">
        <div v-if="context.loading" class="context-progress" aria-hidden="true"></div>

        <!-- ==================== 顶栏：品牌 / 短项目选择 / 版本 / 设置 ==================== -->
        <header class="topbar">
            <template v-if="focused">
                <el-dropdown v-if="activeModule === 'analysis'" trigger="click" @command="selectTask">
                    <button class="tb-btn" title="切换分析任务">{{ currentTask?.label || '选择任务' }} ▾</button>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item v-for="task in TASKS" :key="task.id" :command="task.id">
                                {{ task.label }}
                            </el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
                <button class="tb-btn float-trigger" title="左栏 (Shift+L)" @click="toggleFloat('left')">{{ leftTitle }}</button>
                <button class="tb-btn float-trigger" title="右栏 (Shift+R)" @click="toggleFloat('right')">属性与参数</button>
            </template>
            <div v-show="!focused" class="project-tools">
                <div class="brand">
                    <span class="brand-glyph">G</span>
                    <span class="brand-name">GEOMINE</span>
                    <span class="brand-edition">V2</span>
                </div>
                <span class="tb-divider"></span>

                <el-dropdown v-if="javaProjects.length > 1" trigger="click" placement="bottom-start"
                    class="project-switch" @command="switchProject">
                    <button class="project-btn" type="button" title="切换项目">
                        <span class="eyebrow">ACTIVE PROJECT</span>
                        <strong>{{ projectName }}<el-icon><ArrowDown /></el-icon></strong>
                    </button>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item v-for="item in javaProjects" :key="item.id" :command="String(item.id)">
                                {{ item.name }}
                            </el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
                <div v-else class="project-identity">
                    <span class="eyebrow">ACTIVE PROJECT</span>
                    <strong>{{ projectName }}</strong>
                </div>

                <VersionSelector v-if="context.isJava && !context.isLocal" compact />
                <button v-if="context.isJava && !context.isLocal && canEdit" class="tb-btn import-btn" type="button"
                    title="手动导入模型包 ZIP" @click="importOpen = true">
                    <el-icon><Upload /></el-icon>
                    <span>导入模型</span>
                </button>

                <span class="tb-spacer"></span>
            </div>
            <div class="tb-actions">
                <button class="tb-btn" title="修改密码" @click="changing = true">{{ account?.username }}</button>
                <button class="tb-btn" @click="signOut">退出</button>
                <button v-if="showSweepControl" class="tb-btn"
                    @click="toggleSweep">
                    {{ animation.sweep.playing ? '暂停扫掠' : '播放扫掠' }}
                </button>
                <button class="tb-btn focus-btn" :title="focused ? '退出专注 (Shift+F)' : '专注 (Shift+F)'" @click="toggleFocus">
                    <el-icon><FullScreen /></el-icon>{{ focused ? '退出专注' : '专注' }}
                </button>
                <el-popover v-if="!focused" :visible="layoutOpen" placement="bottom-end" effect="dark" :width="266"
                    :teleported="false">
                    <template #reference>
                        <button class="tb-btn layout-trigger" title="布局" :aria-expanded="layoutOpen"
                            @click="layoutOpen = !layoutOpen">布局 ▾</button>
                    </template>
                    <div class="layout-menu">
                        <div v-for="side in sides" :key="side">
                            <span>{{ side === 'left' ? '左栏' : '右栏' }}</span>
                            <button v-for="(label, mode) in modes" :key="mode" :aria-pressed="panels[side] === mode"
                                @click="setPanel(side, mode)">{{ label }}</button>
                        </div>
                        <div v-if="activeModule !== 'stats'">
                            <span>结果区</span>
                            <button :aria-pressed="dockShown" @click="toggleDock">{{ dockShown ? '收起' : '展开' }}</button>
                        </div>
                        <button @click="resetLayout">恢复默认布局</button>
                    </div>
                </el-popover>
                <button class="tb-icon" type="button" :class="{ on: settingsOpen }" title="设置"
                    @click="settingsOpen = true">
                    <el-icon><Setting /></el-icon>
                </button>
                <button class="tb-icon" type="button" v-show="activeModule !== 'stats'" :class="{ on: dockShown }" title="结果区显隐"
                    @click="toggleDock">
                    <el-icon><DataAnalysis /></el-icon>
                </button>
            </div>
        </header>

        <!-- Java 上下文解析/失败：未就绪或有错误时先卸载三维，避免旧版本模型/资源残留 -->
        <section v-if="context.isJava && (!context.ready || context.error || context.emptyReason)" class="context-gate">
            <StatePanel v-if="context.error" :kind="contextStateKind" :title="context.error.title"
                :message="context.error.message" :detail="context.error.detail ?? ''"
                :trace-id="context.error.traceId ?? ''" :action-label="context.error.action || '同源重试'"
                @action="handleContextAction">
                <template #actions>
                    <button type="button" class="gate-ghost" @click="router.push('/')">返回工作台</button>
                </template>
            </StatePanel>
            <StatePanel v-else-if="context.emptyReason" kind="empty" title="暂无可分析的版本"
                :message="context.emptyReason" action-label="刷新版本" @action="context.retry" />
            <StatePanel v-else kind="loading" title="正在解析项目与版本"
                :message="`正在读取 project ${context.projectId || '—'} 的版本与资产…`" />
        </section>

        <!-- ==================== 单工作台：三模块共用同一个 SceneCanvas ==================== -->
        <section v-else class="workbench workspace-grid" :key="context.contextKey"
            :style="{ '--dock-h': `${dockHeight}px` }">
            <nav v-show="!focused && left !== 'hidden'" class="module-rail" :class="{ compact: left === 'collapsed' }" role="tablist" aria-label="模块导航" aria-orientation="vertical">
                <button v-for="(item, index) in MODULES" :key="item.id" type="button" role="tab"
                    :aria-selected="activeModule === item.id" :class="{ on: activeModule === item.id }"
                    :title="item.label" @click="clickModule(item.id)">
                    <span class="rail-index">{{ String(index + 1).padStart(2, '0') }}</span>
                    <el-icon class="rail-icon"><component :is="item.icon" /></el-icon>
                    <span class="rail-label">{{ item.label }}</span>
                </button>
                <span class="rail-spacer"></span>
                <div class="rail-version">{{ context.versionNoLabel }}</div>
            </nav>

            <!-- 左列：模型资源树 / 分析任务 / 统计能力 -->
            <aside v-show="(!focused && left === 'expanded') || floating === 'left'"
                class="left-panel" :class="{ floating: floating === 'left' }">
                <header class="panel-head">
                    <div>
                        <span class="eyebrow">{{ leftKicker }}</span>
                        <h2>{{ leftTitle }}</h2>
                    </div>
                    <span class="panel-meta">{{ leftMeta }}</span>
                    <button class="tb-icon" :title="panelAction('left')" :aria-label="panelAction('left')" @click="panelButton('left')">
                        <svg v-if="!focused && floating === 'left'" width="16" height="16" viewBox="0 0 24 24"
                            fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                            <path d="M7 3h10M9 3v7l-4 4v1h14v-1l-4-4V3m-3 12v7" />
                        </svg>
                        <el-icon v-else><component :is="focused ? 'Close' : 'DArrowLeft'" /></el-icon>
                    </button>
                </header>

                <ResourceExplorer v-if="activeModule === 'model'" v2 class="left-body" />

                <div v-else-if="activeModule === 'analysis'" class="left-body task-list" role="list">
                    <div v-for="task in TASKS" :key="task.id" role="listitem" tabindex="0"
                        class="task-item" :class="{ on: activeDock === task.id, pending: task.pending || taskBadge(task), enabled: isTaskEnabled(task.id) }"
                        :data-tool="task.id" :data-enabled="isTaskEnabled(task.id) ? '1' : '0'"
                        @click="selectTask(task.id)" @keydown.enter.prevent="selectTask(task.id)">
                        <span class="task-ico"><el-icon><component :is="task.icon" /></el-icon></span>
                        <span class="task-main">
                            <span class="task-name">{{ task.label }}</span>
                            <span class="task-sub">{{ task.sub }}</span>
                        </span>
                        <span v-if="taskBadge(task)" class="task-pending">{{ taskBadge(task) }}</span>
                        <span class="task-switch" @click.stop @pointerdown.stop @keydown.stop>
                            <el-switch :model-value="isTaskEnabled(task.id)" size="small"
                                :disabled="task.id === 'settlement' && !settlementStore.canEnable && !isTaskEnabled(task.id)"
                                :aria-label="`开启${task.label}`"
                                :data-testid="`tool-switch-${task.id}`"
                                @change="(value: string | number | boolean) => toggleTool(task.id, Boolean(value))" />
                        </span>
                        <el-icon class="task-arrow"><ArrowRight /></el-icon>
                    </div>
                    <p class="task-tip">五个分析工具默认关闭。打开开关后才初始化资源并发起分析请求；关闭即释放。勘探线剖面与三轴剖切互斥。进入本模块不会自动开启任何工具。</p>
                </div>

                <StatisticsNav v-else class="left-body" />
            </aside>

            <!-- 中央：三维场景 + 底部结果区；统计占据中央区时隐藏场景并暂停渲染/拾取 -->
            <section class="stage" :class="{ 'is-stats': activeModule === 'stats' }">
                <div v-show="activeModule !== 'stats'" class="scene" data-testid="scene-stage">
                    <SceneCanvas ref="sceneCanvasRef" />
                    <div class="scene-hud">
                        <span class="hud-kicker">SCENE / {{ context.versionSummary }}</span>
                        <strong class="hud-title">{{ projectName }}</strong>
                        <span class="hud-line">CRS {{ context.project?.crsKey || '—' }} · 竖向 {{ verticalScale }}×</span>
                    </div>
                    <div class="scene-badges">
                        <span class="scene-chip"><i class="dot green"></i>WEBGL</span>
                        <span class="scene-chip">{{ loadedStrataCount }} 层已载</span>
                    </div>
                    <div class="scene-hint">拖动旋转 · 滚轮缩放 · 点击对象可在右侧查看属性</div>
                    <!-- 浮动扫掠趋势卡片（P6d 方案 A）：锚定 3D 视口右上角，独立于底栏 -->
                    <SweepTrend />
                    <div v-if="notice" class="scene-notice" role="status" :title="notice">{{ notice }}</div>
                </div>

                <template v-if="activeModule !== 'stats'">
                    <div v-show="dockShown" class="splitter" role="separator" aria-orientation="horizontal"
                        tabindex="0" aria-label="拖动调整结果区高度" @pointerdown="startDockResize">
                        <span class="splitter-grip"></span>
                    </div>

                    <WorkbenchResultDock v-show="dockShown" :module="activeModule" class="results"
                        @select-task="selectTask" @collapse="toggleDock" @focus="toggleFocus" />
                </template>

                <StatisticsPanel v-else class="stats-central" />
            </section>

            <!-- 右列：按模块+任务切换 -->
            <button v-show="!focused && right === 'collapsed'" class="right-rail" title="属性与工具"
                aria-label="属性与工具" @click="toggleFloat('right')">
                <el-icon><Operation /></el-icon><span>属性与工具</span>
            </button>
            <aside v-show="(!focused && right === 'expanded') || floating === 'right'"
                class="right-panel" :class="{ floating: floating === 'right' }">
                <div class="right-actions">
                    <button class="tb-icon" :title="panelAction('right')" :aria-label="panelAction('right')" @click="panelButton('right')">
                        <svg v-if="!focused && floating === 'right'" width="16" height="16" viewBox="0 0 24 24"
                            fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                            <path d="M7 3h10M9 3v7l-4 4v1h14v-1l-4-4V3m-3 12v7" />
                        </svg>
                        <el-icon v-else><component :is="focused ? 'Close' : 'DArrowRight'" /></el-icon>
                    </button>
                    <button v-if="currentTask && !focused" class="tb-btn" title="专注此任务 (Shift+F)"
                        @click="toggleFocus">{{ currentTask.label }} · 专注此任务</button>
                </div>
                <WorkbenchToolPanel :module="activeModule" />
            </aside>
        </section>

        <!-- ==================== 状态栏 ==================== -->
        <footer class="statusbar">
            <span class="sb-item"><i class="live-dot"></i>ENGINE READY</span>
            <span class="sb-item">CRS {{ context.project?.crsKey || 'LOCAL' }}</span>
            <span class="sb-item version">{{ context.versionSummary }}</span>
            <span class="sb-spacer"></span>
            <span class="sb-item mono">{{ cursorText }}</span>
            <span class="sb-item">模块 {{ moduleLabel }}</span>
            <span class="sb-item">FPS {{ performance.fps }}</span>
            <span class="sb-item">TRI {{ compactNumber(performance.triangles) }}</span>
        </footer>

        <!-- 统一设置模态框：顶栏齿轮打开；按用户 + 版本保存到 Java -->
        <WorkspaceSettingsDialog v-model="settingsOpen" />

        <!-- 手动导入模型包：顶栏「导入模型」打开；成功后由弹窗刷新并切换版本 -->
        <PackageImportDialog v-model="importOpen" @imported="onPackageImported" />

        <!--
          兼容钩子：P1 验收脚本通过可见控件 `.mode-seg button` 进入剖面。
          V2 的可见入口是左侧「分析 → 勘探线剖面」与底部任务页签；
          这里保留同义按钮但不占布局，不改变任何页面行为。
        -->
        <div class="mode-seg" aria-hidden="true">
            <button v-for="item in WORK_MODES" :key="item.id" type="button"
                :aria-selected="activeMode === item.id" :class="{ on: activeMode === item.id }"
                @click="setMode(item.id)">{{ item.label }}</button>
        </div>
    </main>
</template>

<script setup lang="ts">
import { account, canEdit, changing, signOut } from '@/api/javaClient'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import SceneCanvas from '@/components/three/SceneCanvas.vue'
import ResourceExplorer from '@/components/workspace/ResourceExplorer.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import WorkbenchToolPanel from '@/components/workspace/WorkbenchToolPanel.vue'
import WorkbenchResultDock from '@/components/workspace/WorkbenchResultDock.vue'
import SweepTrend from '@/components/workspace/SweepTrend.vue'
import WorkspaceSettingsDialog from '@/components/workspace/WorkspaceSettingsDialog.vue'
import PackageImportDialog from '@/components/workspace/PackageImportDialog.vue'
import StatisticsNav from '@/components/workspace/StatisticsNav.vue'
import StatisticsPanel from '@/components/workspace/StatisticsPanel.vue'
import { useSceneStore, useWorkspaceStore } from '@/stores'
import type { WorkspaceDock, WorkspaceModule } from '@/stores/workspaceStore'
import { useAnimationStore } from '@/stores/animationStore'
import { useAnalysisLinkStore } from '@/stores/analysisLinkStore'
import { useBookmarkStore } from '@/stores/bookmarkStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useSettlementStore } from '@/stores/settlementStore'
import { useAnalysisToolStore, type AnalysisToolId } from '@/stores/analysisToolStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import { useStatisticsStore, type StatisticsSource, type StatisticsViewId } from '@/stores/statisticsStore'
import { useProjectContext } from '@/composables/useProjectContext'
import { useResourceStore } from '@/stores/resourceStore'
import { workspaceLink } from '@/router/links'
import { listJavaProjects, type JavaProjectInfo } from '@/api/javaClient'

const route = useRoute()

function queryText(value: unknown): string {
    if (Array.isArray(value)) return String(value[0] ?? '').trim()
    return String(value ?? '').trim()
}
const router = useRouter()
const workspace = useWorkspaceStore()
const sceneStore = useSceneStore()
const bookmarkStore = useBookmarkStore()
const sectionStore = useSectionStore()
const virtualBoreholeStore = useVirtualBoreholeStore()
const settlementStore = useSettlementStore()
const analysisTools = useAnalysisToolStore()
const visualPreferences = useVisualPreferencesStore()
const statistics = useStatisticsStore()
const resources = useResourceStore()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })
const { dockShown, focusDock, performance, cursorCoordinate, activeDock, activeModule } = storeToRefs(workspace)
const { verticalScale } = storeToRefs(sceneStore)

const sceneCanvasRef = ref<InstanceType<typeof SceneCanvas> | null>(null)
const javaProjects = ref<JavaProjectInfo[]>([])

// ==================== 模块与任务 ====================

interface ModuleDef { id: WorkspaceModule; label: string; icon: string }
const MODULES: ModuleDef[] = [
    { id: 'model', label: '模型', icon: 'Grid' },
    { id: 'analysis', label: '分析', icon: 'DataAnalysis' },
    { id: 'stats', label: '统计', icon: 'TrendCharts' },
]

interface TaskDef { id: WorkspaceDock; label: string; sub: string; icon: string; pending?: string }
const TASKS: TaskDef[] = [
    { id: 'section', label: '勘探线剖面', sub: 'B—B′ · 8 对象 / 27 环 · 走廊钻孔', icon: 'DataLine' },
    { id: 'virtual', label: '虚拟钻孔', sub: 'IDW 8 邻孔 · 煤3-1 顶底厚', icon: 'Coin' },
    { id: 'clip', label: '实时三轴剖切', sub: 'X / Y / Z 单活动平面 · 封口', icon: 'Scissor' },
    { id: 'records', label: '测距', sub: '两点拾取 · 工程距离 · 记录', icon: 'List' },
    { id: 'settlement', label: '沉陷对比', sub: '0 / 3 / 6 / 12 月 · 竖向位移', icon: 'TrendCharts' },
]

/** 兼容 P1 脚本的旧模式名（仅绑定到 V2 模块/任务，不再有旧模式段外观）。 */
type LegacyMode = 'browse' | 'section' | 'virtual' | 'measure'
const WORK_MODES: Array<{ id: LegacyMode; label: string }> = [
    { id: 'browse', label: '浏览' },
    { id: 'section', label: '剖面' },
    { id: 'virtual', label: '虚拟孔' },
    { id: 'measure', label: '测量' },
]

const activeMode = computed<LegacyMode>(() => {
    if (activeModule.value !== 'analysis') return 'browse'
    if (activeDock.value === 'virtual') return 'virtual'
    if (activeDock.value === 'records') return 'measure'
    if (activeDock.value === 'section') return 'section'
    return 'browse'
})

const moduleLabel = computed(() => MODULES.find(item => item.id === activeModule.value)?.label ?? '模型')
const leftKicker = computed(() => `WORKBENCH / ${moduleLabel.value}`)
const loadedStrataCount = computed(() => sceneStore.stratumLayers.length)
const enabledToolCount = computed(() => TASKS.filter(item => isTaskEnabled(item.id)).length)
const STAT_VIEWS: StatisticsViewId[] = ['mine', 'holes', 'strata', 'engineering']
const STAT_VIEW_LABELS: Record<StatisticsViewId, string> = {
    mine: '矿区概况', holes: '钻孔与层段', strata: '地层模型', engineering: '工程与沉陷',
}
function normalizeStatQuery(value: unknown): StatisticsViewId {
    const text = queryText(value)
    return STAT_VIEWS.includes(text as StatisticsViewId) ? text as StatisticsViewId : 'mine'
}
function normalizeScopeQuery(value: unknown): StatisticsSource {
    return queryText(value).toUpperCase() === 'SNAPSHOT' ? 'SNAPSHOT' : 'RESOURCE'
}
const rememberedStats = new Map<string, StatisticsViewId>()
let statsRouteSyncing = false
function beginRouteStatsSync() {
    statsRouteSyncing = true
    void nextTick(() => { statsRouteSyncing = false })
}
function statsMemoryKey() {
    return `${context.projectId || ''}|${context.versionId || ''}`
}
function rememberedStatView(): StatisticsViewId {
    return rememberedStats.get(statsMemoryKey()) ?? 'mine'
}

const leftTitle = computed(() => {
    if (activeModule.value === 'analysis') return '分析任务'
    if (activeModule.value === 'stats') return STAT_VIEW_LABELS[statistics.activeView]
    return '资源与图层'
})
const leftMeta = computed(() => {
    if (activeModule.value === 'analysis') return `5 项 · ${enabledToolCount.value} 项开启`
    if (activeModule.value === 'stats') {
        if (statistics.activeView === 'holes') return `${statistics.kpis.boreholes ?? '—'} 孔 / ${statistics.kpis.segments ?? '—'} 段`
        if (statistics.activeView === 'strata') return `${statistics.kpis.strataObjects ?? '—'} 对象 / ${statistics.kpis.strataLayers ?? '—'} 层`
        if (statistics.activeView === 'engineering') return `${statistics.kpis.roadways ?? '—'} 巷道 · ${statistics.kpis.workingFaces ?? '—'} 工作面`
        return `${statistics.sourceLabel} · 版本 ${statistics.version?.id || '—'}`
    }
    return `${loadedStrataCount.value} / 8 已载`
})
const corridorSummary = computed(() => sectionStore.corridor
    ? `${sectionStore.corridor.holeCount} 孔 / ${sectionStore.corridor.segmentCount} 段`
    : '尚未计算')

const projectName = computed(() =>
    context.project?.name
    || (context.projectId ? `project ${context.projectId}` : '三维地质项目'))

const cursorText = computed(() => {
    const c = cursorCoordinate.value
    if (!c) return 'X —  Y —  Z —'
    const zText = c.z === null ? '—' : c.z.toFixed(2)
    return `X ${c.x.toFixed(2)}  Y ${c.y.toFixed(2)}  Z ${zText}`
})
function compactNumber(value: number) {
    return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

/**
 * 分析任务的能力徽标：沉陷入口由 Java 场清单与设备 GPU 能力决定。
 * - 未登记 → “未登记”（仍可打开面板看说明）；
 * - 读取失败/设备不支持 → “不可用”；
 * - 就绪 → 不显示徽标。
 */
function taskBadge(task: TaskDef): string {
    if (task.pending) return task.pending
    if (task.id !== 'settlement') return ''
    switch (settlementStore.capability) {
        case 'loading': return '检测中'
        case 'missing': return '未登记'
        case 'error': return '不可用'
        default: return settlementStore.gpuState === 'unsupported' ? 'GPU 不足' : ''
    }
}

const settingsOpen = ref(false)
const importOpen = ref(false)

/** 导入完成：版本与 URL 已由导入弹窗切换；这里同步刷新顶栏项目列表 */
function onPackageImported(_versionId: string) {
    void loadProjectSwitcher()
}

function taskTool(id: WorkspaceDock): AnalysisToolId {
    return (id === 'records' ? 'records' : id) as AnalysisToolId
}

function isToolTask(id: WorkspaceDock): id is AnalysisToolId {
    return ['section', 'virtual', 'clip', 'records', 'settlement'].includes(id)
}

function isTaskEnabled(id: WorkspaceDock) {
    return isToolTask(id) && analysisTools.isEnabled(id)
}

/** 工具开关（左列显式开关）：开启后才初始化并请求分析数据，关闭即释放。 */
async function toggleTool(id: WorkspaceDock, enabled: boolean) {
    if (!isToolTask(id)) return
    if (enabled) {
        // 打开工具同时把右列/底栏切到该任务，符合“开关即入口”的预期。
        activeModule.value = 'analysis'
        workspace.openDock(id)
        await analysisTools.enable(id)
        syncModeQuery()
    } else {
        analysisTools.disable(id)
        syncModeQuery()
    }
}

function openSectionMode() {
    activeModule.value = 'analysis'
    workspace.openDock('section')
    void analysisTools.enable('section')
    syncModeQuery()
}

/**
 * 选择分析任务：把右列/底栏切到该任务。
 *
 * - 虚拟孔/剖切/测距：点击任务即视为显式开启（与业主“点工具就打开”的预期一致）；
 * - 沉陷对比：只打开面板与能力状态，必须再用开关/面板按钮显式启用 GPU 场，
 *   避免“点一下任务就把模拟位移场贴上模型”；
 * - 进入分析模块本身不会走到这里，因此不会自动开启任何工具。
 */
function selectTask(id: WorkspaceDock, sync = true) {
    if (!isToolTask(id)) return
    activeModule.value = 'analysis'
    virtualBoreholeStore.cancelScenePick()
    workspace.openDock(id)
    if (id !== 'settlement' && !analysisTools.isEnabled(id)) void analysisTools.enable(id)
    if (sync) syncModeQuery()
}

function setModule(module: WorkspaceModule, sync = true) {
    const leavingAnalysis = activeModule.value === 'analysis' && module !== 'analysis'
    if (activeModule.value === 'stats' && module !== 'stats') {
        rememberedStats.set(statsMemoryKey(), statistics.activeView)
    }
    activeModule.value = module
    if (module === 'stats') {
        // 统计模块：显式链接优先，其次同版本记住的最近视图；缺省/非法归一 mine/RESOURCE。
        beginRouteStatsSync()
        const rawStat = queryText(route.query.stat)
        const explicitStat = STAT_VIEWS.includes(rawStat as StatisticsViewId)
            ? rawStat as StatisticsViewId
            : null
        statistics.setActiveView(explicitStat ?? rememberedStatView())
        const targetScope = normalizeScopeQuery(route.query.scope)
        if (statistics.source !== targetScope) void statistics.setSource(targetScope)
    } else if (leavingAnalysis) {
        // 离开分析模块：释放全部分析资源，模型/统计模块不携带任何分析结果。
        analysisTools.resetSession()
        workspace.openDock('none')
        virtualBoreholeStore.cancelScenePick()
        sectionStore.cancelPicking()
    }
    if (sync) syncModeQuery()
    if (module === 'stats') void statistics.loadForContext()
}

/** 兼容入口：P1 脚本点击隐藏的 `.mode-seg` 按钮。 */
function setMode(mode: LegacyMode) {
    if (mode === 'browse') {
        setModule('model')
        return
    }
    activeModule.value = 'analysis'
    selectTask(mode === 'section' ? 'section' : mode === 'virtual' ? 'virtual' : 'records')
}

/** 任务/模块 → URL：统计写 mode=statistics&stat=&scope=；离开统计清理 stat/scope。 */
function syncModeQuery() {
    const query: Record<string, any> = { ...route.query }
    delete query.module
    if (activeModule.value === 'stats') {
        query.mode = 'statistics'
        query.stat = statistics.activeView
        query.scope = statistics.source
    } else {
        delete query.stat
        delete query.scope
        if (activeModule.value === 'model') delete query.mode
        else if (!isToolTask(activeDock.value)) delete query.mode
        else query.mode = activeDock.value === 'records' ? 'measure' : activeDock.value
    }
    lastAppliedMode = String(query.mode ?? '')
    void router.replace({ query })
}

/** 从地址还原统计视图与来源；缺省/非法归一为 mine / RESOURCE 并规范化 URL。 */
function applyStatsQueryFromRoute() {
    beginRouteStatsSync()
    const rawStat = queryText(route.query.stat)
    const rawScope = queryText(route.query.scope)
    const stat = normalizeStatQuery(rawStat)
    const scope = normalizeScopeQuery(rawScope)
    statistics.setActiveView(stat)
    if (statistics.source !== scope) void statistics.setSource(scope)
    if (rawStat !== stat || rawScope !== scope || queryText(route.query.mode) !== 'statistics') {
        const query: Record<string, any> = { ...route.query, mode: 'statistics', stat, scope }
        delete query.module
        lastAppliedMode = 'statistics'
        void router.replace({ query })
    }
}

/**
 * `?mode=` / `?module=` / `?stat=` / `?scope=` 深链归一化：
 * - statistics → 统计模块（stat=mine|holes|strata|engineering，scope=RESOURCE|SNAPSHOT）；
 * - section/virtual/clip/measure/settlement → 分析任务；
 * - model → 模型模块。
 */
let lastAppliedMode = ''
function applyModeQuery() {
    const rawMode = String(Array.isArray(route.query.mode) ? route.query.mode[0] : route.query.mode ?? '').trim()
    const rawModule = String(Array.isArray(route.query.module) ? route.query.module[0] : route.query.module ?? '').trim()
    if (rawMode === 'statistics' || rawModule === 'statistics') {
        if (activeModule.value !== 'stats') setModule('stats', false)
        lastAppliedMode = 'statistics'
        applyStatsQueryFromRoute()
        if (context.ready && !statistics.loaded && !statistics.loading) void statistics.loadForContext()
        return
    }
    if (rawMode === lastAppliedMode) return
    lastAppliedMode = rawMode

    // 非统计模式：清理定位于统计视图的专用查询参数（离开统计清理）。
    if (queryText(route.query.stat) || queryText(route.query.scope)) {
        const cleaned: Record<string, any> = { ...route.query }
        delete cleaned.stat
        delete cleaned.scope
        void router.replace({ query: cleaned })
    }

    if (rawMode === 'model' || rawModule === 'model') {
        setModule('model', false)
        return
    }
    const taskMap: Record<string, WorkspaceDock> = {
        section: 'section',
        bookmarks: 'section',
        virtual: 'virtual',
        clip: 'clip',
        measure: 'records',
        records: 'records',
        settlement: 'settlement',
    }
    const target = taskMap[rawMode]
    if (target) {
        activeModule.value = 'analysis'
        selectTask(target, false)
        return
    }
    if (rawModule === 'analysis') {
        // 只切模块，不自动开启任何工具（P5-1 业主反馈）。
        setModule('analysis', false)
    }
}

// 统计视图/来源写回地址：视图切换 push（支持前进后退恢复），来源切换 replace。
watch(() => statistics.activeView, (view) => {
    if (!context.ready || activeModule.value !== 'stats' || statsRouteSyncing) return
    if (queryText(route.query.mode) === 'statistics'
        && queryText(route.query.stat) === view
        && queryText(route.query.scope) === statistics.source) return
    const query: Record<string, any> = {
        ...route.query, mode: 'statistics', stat: view, scope: statistics.source,
    }
    delete query.module
    lastAppliedMode = 'statistics'
    void router.push({ query })
})
watch(() => statistics.source, (src) => {
    if (!context.ready || activeModule.value !== 'stats' || statsRouteSyncing) return
    if (queryText(route.query.mode) === 'statistics' && queryText(route.query.scope) === src) return
    const query: Record<string, any> = {
        ...route.query, mode: 'statistics', stat: statistics.activeView, scope: src,
    }
    delete query.module
    lastAppliedMode = 'statistics'
    void router.replace({ query })
})

// ==================== 顶栏项目 ====================

async function loadProjectSwitcher() {
    try {
        javaProjects.value = await listJavaProjects()
    } catch {
        // 数据服务不可用时保持单项目显示，不影响工作台
    }
}

function switchProject(projectId: string) {
    if (String(projectId) === String(route.params.projectId ?? '')) return
    void router.push(workspaceLink(String(projectId), null))
}

/** 旧 fig5-8 / 非法图号 / 缺版本或非法参数深链提示（P6f）：回工作台并说明原因。 */
function applyFigureNotice() {
    const invalid = queryText(route.query.invalidFigure)
    if (invalid) ElMessage.warning(`无效的图号「${invalid}」，已返回工作台`)
    else if (route.query.figureFallback) ElMessage.info('旧图 5-8 预设已移除，已转到同版本沉陷对比')
    else {
        const captureError = queryText(route.query.captureError)
        if (captureError === 'missing-version') {
            ElMessage.error('白底出图缺少版本参数 version，未自动取活动版本；请使用规范地址 /thesis/{项目}/{图号}?version={版本}')
        } else if (captureError === 'missing-figure') {
            ElMessage.error('白底出图缺少图号参数 fig；请使用规范地址 /thesis/{项目}/{图号}?version={版本}')
        } else if (captureError) {
            ElMessage.error('白底出图参数不合法，已返回工作台')
        }
    }
}

/** P7a：已清项目回演示首页、已清版本回活动版本的提示。 */
function applyContextFallbackNotice() {
    if (queryText(route.query.contextFallback) === 'missing-project') {
        ElMessage.info('项目已不可用，已回到演示工作台')
        const query: Record<string, any> = { ...route.query }
        delete query.contextFallback
        void router.replace({ query })
    }
}

watch(
    () => [route.query.contextFallback, context.notice] as const,
    ([fallback, notice]) => {
        if (fallback) applyContextFallbackNotice()
        if (notice) ElMessage.warning(notice)
    },
    { immediate: true },
)

// ==================== 结果区高度 ====================
// 方案 A：底栏只保留 2D 剖面 + 薄厚度条，默认高度 1920 约 256 px / 1280 约 216 px。
const preferredSectionDockHeight = () => (window.innerWidth >= 1600 ? 256 : 216)
const dockHeight = ref(preferredSectionDockHeight())
let dockDragStartY = 0
let dockDragStartHeight = 0
let dockUserResized = false

function clampDockHeight(value: number) {
    const max = Math.max(220, Math.round(window.innerHeight * 0.62))
    return Math.min(max, Math.max(190, Math.round(value)))
}

function startDockResize(event: PointerEvent) {
    event.preventDefault()
    dockDragStartY = event.clientY
    dockDragStartHeight = dockHeight.value
    dockUserResized = true
    const onMove = (moveEvent: PointerEvent) => {
        dockHeight.value = clampDockHeight(dockDragStartHeight + (dockDragStartY - moveEvent.clientY))
    }
    const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
}

// 虚拟孔需要更高的底部结果区（邻孔 + 柱状图），切任务时自动加高。
// 勘探线剖面（方案 A）：1920 约 256 px、1280 约 216 px（用户拖过隔板则尊重手动高度）。
watch(activeDock, (dock) => {
    if (dock === 'virtual' && dockHeight.value < 384) dockHeight.value = 384
    if (dock === 'section' && !dockUserResized) {
        dockHeight.value = clampDockHeight(preferredSectionDockHeight())
    }
})
watch(activeModule, (module, previous) => {
    if (previous === 'stats' && module !== 'stats') {
        rememberedStats.set(statsMemoryKey(), statistics.activeView)
    }
    if (module === 'stats') void statistics.loadForContext()
})

// ==================== 工作上下文与资源释放 ====================

const contextStateKind = computed(() => {
    switch (context.error?.kind) {
        case 'forbidden': return 'forbidden' as const
        case 'unauthorized': return 'unauthorized' as const
        case 'not-found': return 'notfound' as const
        default: return 'error' as const
    }
})

function handleContextAction() {
    if (context.error?.kind === 'forbidden' || context.error?.kind === 'not-found') {
        void router.push('/')
        return
    }
    void context.retry()
}

function teardownAnalysisSession() {
    analysisTools.resetSession()
    settingsOpen.value = false
    resources.reset()
    visualPreferences.resetSession()
    sectionStore.resetSession()
    statistics.resetSession()
    virtualBoreholeStore.resetSession()
    settlementStore.resetSession()
    bookmarkStore.resetSession()
    sceneStore.resetSceneSession()
    sceneStore.setCoordinateOrigin(null)
    activeModule.value = 'model'
    workspace.openDock('none')
}

/**
 * 按新上下文初始化工作台：
 * - 真实 Java 项目（非 local）用版本 originM / displayZScale 作为工程基准；
 * - /workspace/local 的旧演示保持 origin=null，让剖面/测距使用响应 provenance；
 * - 工程原点就绪后再初始化书签（相机换算需要同一基准）。
 */
async function initWorkspaceContext() {
    const token = ++initSeq
    const routeProjectId = String(route.params.projectId ?? '')
    if (context.isJava && routeProjectId !== 'local') {
        const origin = context.version?.originM
        sceneStore.setCoordinateOrigin(origin
            ? {
                x: origin.x,
                y: origin.y,
                z: origin.z,
                verticalScale: context.version?.displayZScale ?? 20,
            }
            : null)
    } else {
        sceneStore.setCoordinateOrigin(null)
    }

    if (token !== initSeq) return
    await bookmarkStore.initForProject(routeProjectId)
    if (token !== initSeq) return
    // 统一设置：按“账号 + 版本”读取个人视觉参数并应用到场景（非 Java 上下文用默认值）。
    await visualPreferences.loadForContext()
    if (token !== initSeq) return
    // 沉陷入口能力：Java 场清单（缺场时不显示模拟数值，也不回退静态目录）。
    void settlementStore.refreshCapability()
    applyModeQuery()
    if (activeModule.value === 'stats') void statistics.loadForContext()
    // 首屏默认 8 地层：等 SceneCanvas 挂载后按当前上下文串行加载一次。
    await nextTick()
    if (token !== initSeq) return
    if (context.isJava && !context.isLocal && activeModule.value !== 'stats') void resources.group('stratum')
}

let initializedContextKey = ''
let cleanedContextKey = ''
let initSeq = 0

watch(
    () => [context.contextKey, context.ready] as const,
    async ([key, ready]) => {
        if (!ready) {
            if (key !== cleanedContextKey) {
                teardownAnalysisSession()
                cleanedContextKey = key
            }
            return
        }
        if (context.error || context.emptyReason) {
            if (key !== cleanedContextKey) {
                teardownAnalysisSession()
                cleanedContextKey = key
            }
            return
        }
        if (key === initializedContextKey) return
        if (key !== cleanedContextKey) {
            teardownAnalysisSession()
            cleanedContextKey = key
        }
        initializedContextKey = key
        lastAppliedMode = ''
        await initWorkspaceContext()
    },
    { immediate: true },
)

watch(() => [route.query.mode, route.query.module, route.query.stat, route.query.scope] as const, () => {
    if (context.ready) applyModeQuery()
})

// 侧栏的可见性沿用 workspace，折叠和浮出只在当前页面生效。
const sides = ['left', 'right'] as const
const modes = { expanded: '展开', collapsed: '折叠', hidden: '隐藏' }
type Side = typeof sides[number]
type PanelMode = keyof typeof modes
const collapsed = ref({ left: false, right: false })
const floating = ref<Side | null>(null)
const layoutOpen = ref(false)
const focused = computed(() => focusDock.value !== null)
const left = computed(() => !workspace.leftVisible ? 'hidden' : collapsed.value.left ? 'collapsed' : 'expanded')
const right = computed(() => !workspace.rightVisible ? 'hidden' : collapsed.value.right ? 'collapsed' : 'expanded')
const panels = computed(() => ({ left: left.value, right: right.value }))
const animation = useAnimationStore()
const link = useAnalysisLinkStore()
const showSweepControl = computed(() => animation.sweep.target &&
    (focused.value || right.value !== 'expanded' || !dockShown.value || activeDock.value !== animation.sweep.target))
const currentTask = computed(() => activeModule.value === 'analysis'
    ? TASKS.find(t => t.id === activeDock.value) : undefined)
const notice = computed(() => {
    const picking = virtualBoreholeStore.scenePicking ? '虚拟孔取点' : sectionStore.picking ? '剖面选点' : ''
    const warnings = [picking && picking + ' · Esc 取消']
    if (!picking && sceneStore.toolState.measureEnabled && (focused.value || right.value !== 'expanded')) {
        warnings.push('测距取点中 · Esc 取消未完成的测线')
    }
    if (focused.value || right.value !== 'expanded' || left.value !== 'expanded') {
        warnings.push(Object.values(resources.errors).find(Boolean) || '',
            Object.values(sceneStore.modelLoadStatus).find(s => s.error)?.error || '',
            settlementStore.loadError || '', virtualBoreholeStore.error || '')
    }
    if (!dockShown.value || activeDock.value !== 'section') {
        warnings.push(sectionStore.stale ? '剖面已过期' : '', sectionStore.ringError || '', sectionStore.corridorError || '')
    }
    return warnings.filter(Boolean).join(' · ')
})

function setPanel(side: Side, mode: PanelMode) {
    floating.value = null
    collapsed.value[side] = mode === 'collapsed'
    if (side === 'left') workspace.leftVisible = mode !== 'hidden'
    else workspace.rightVisible = mode !== 'hidden'
}

function toggleFloat(side: Side) {
    floating.value = floating.value === side ? null : side
}

function clickModule(module: WorkspaceModule) {
    const same = activeModule.value === module
    if (!same) setModule(module)
    if (left.value === 'collapsed') floating.value = same && floating.value === 'left' ? null : 'left'
}

function panelAction(side: Side) {
    const name = side === 'left' ? '左栏' : '右栏'
    return (focused.value ? '关闭' : floating.value === side ? '固定' : '折叠') + name
}

function panelButton(side: Side) {
    if (focused.value) toggleFloat(side)
    else setPanel(side, floating.value === side ? 'expanded' : 'collapsed')
}

function toggleSweep() {
    if (animation.sweep.target === 'section') {
        if (animation.sweep.playing) void link.pause('ui')
        else link.play('ui')
    } else if (sceneStore.toolState.clipEnabled) {
        animation.setPlaying(!animation.sweep.playing)
    }
}

function toggleDock() {
    if (activeModule.value === 'stats') return
    if (focusDock.value === null) workspace.toggleBottom()
    else {
        focusDock.value = !focusDock.value
        // 仅用户主动收起时沿用原有暂停逻辑。
        if (!focusDock.value && link.tool === 'section') link.pauseForUser('dock-collapsed')
    }
}

let savedLayout: { height: number; resized: boolean; legend: boolean } | null = null
function toggleFocus() {
    layoutOpen.value = false
    floating.value = null
    workspace.objectsOpen = false
    const canvas = sceneCanvasRef.value
    if (savedLayout) {
        dockHeight.value = savedLayout.height
        dockUserResized = savedLayout.resized
        if (canvas) canvas.legendCollapsed = savedLayout.legend
        savedLayout = null
        focusDock.value = null
    } else {
        savedLayout = { height: dockHeight.value, resized: dockUserResized, legend: canvas?.legendCollapsed ?? false }
        if (canvas) canvas.legendCollapsed = true
        focusDock.value = activeModule.value === 'analysis' && ['section', 'virtual', 'settlement'].includes(activeDock.value)
    }
}

function resetLayout() {
    layoutOpen.value = false
    for (const side of sides) setPanel(side, 'expanded')
    workspace.bottomVisible = true
    dockHeight.value = activeDock.value === 'virtual' ? 384 : preferredSectionDockHeight()
    dockUserResized = false
    if (sceneCanvasRef.value) sceneCanvasRef.value.legendCollapsed = false
}

watch(dockShown, shown => {
    if (!shown) {
        workspace.objectsOpen = false
        workspace.sectionFullscreen = false
    }
})

function outsidePanel(event: PointerEvent) {
    const target = event.target
    if (!(target instanceof Element) || target.closest('.el-popper, .el-overlay')) return
    if (!target.closest('.layout-trigger, .layout-menu')) layoutOpen.value = false
    if (!target.closest('.left-panel.floating, .right-panel.floating, .module-rail, .right-rail, .float-trigger')) {
        floating.value = null
    }
    if (!target.closest('.object-list, [title="对象与书签"]')) workspace.objectsOpen = false
}

function onGlobalKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
    if (event.key !== 'Escape' && !event.shiftKey) return
    if (layoutOpen.value && event.key === 'Escape') {
        layoutOpen.value = false
        return
    }
    if (settingsOpen.value || importOpen.value ||
        [...document.querySelectorAll('.el-overlay, .el-select__popper, .el-dropdown__popper, .el-popover')].some(el =>
            el.getClientRects().length && !el.matches('[class*="leave-active"]'))) return
    const target = event.target
    const editing = target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="combobox"], .el-select'))
    if (event.key === 'Escape') {
        if (workspace.sectionFullscreen) workspace.sectionFullscreen = false
        else if (virtualBoreholeStore.scenePicking) virtualBoreholeStore.cancelScenePick()
        else if (sectionStore.picking) sectionStore.cancelPicking()
        else if (sceneStore.toolState.measureEnabled && sceneCanvasRef.value?.cancelMeasurePending()) return
        else if (editing) return
        else if (workspace.objectsOpen) workspace.objectsOpen = false
        else if (floating.value) floating.value = null
        else if (focused.value) toggleFocus()
        return
    }
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || workspace.sectionFullscreen) return
    if (editing) return
    const key = event.key.toLowerCase()
    if (key === 'f') toggleFocus()
    else if (key === 'b') toggleDock()
    else if (key === 'l' || key === 'r') {
        const side = key === 'l' ? 'left' : 'right'
        if (focused.value) toggleFloat(side)
        else setPanel(side, panels.value[side] === 'expanded' ? 'collapsed' : 'expanded')
    } else return
    event.preventDefault()
}

onMounted(() => {
    window.addEventListener('pointerdown', outsidePanel, true)
    window.addEventListener('keydown', onGlobalKeydown)
    void loadProjectSwitcher()
    const unavailable = String(route.query.unavailable ?? '')
    if (unavailable === 'modeling') ElMessage.info('建模功能暂未开放')
    applyFigureNotice()
    applyContextFallbackNotice()
})

onUnmounted(() => {
    window.removeEventListener('pointerdown', outsidePanel, true)
    window.removeEventListener('keydown', onGlobalKeydown)
    focusDock.value = null
    teardownAnalysisSession()
})
</script>

<style scoped>
/* ==================== 外壳：深色科技风 ==================== */
.geo-workspace {
    width: 100vw;
    height: 100vh;
    display: grid;
    grid-template-rows: 52px minmax(0, 1fr) 26px;
    background: #070c15;
    color: #e8f0fa;
    --studio-border: #1e3149;
    --studio-copper: #57def4;
    --panel-bg: #0d1726;
    --panel-bg-2: #111d2e;
    --line-2: #304760;
    --text-2: #a9bed4;
    --color-bg-primary: #070c15;
    --color-bg-secondary: #0a111d;
    --color-bg-panel: #0d1726;
    --color-bg-card: #111d2e;
    --color-border: #1e3149;
    --color-text-primary: #e8f0fa;
    --color-text-secondary: #a9bed4;
    --color-accent: #57def4;
    --color-accent-hover: #7ee6f7;
    overflow: hidden;
}

.context-progress {
    position: fixed; inset: 0 0 auto; height: 2px; z-index: 30;
    background: linear-gradient(90deg, transparent, #57def4, transparent);
    animation: context-progress 1.2s ease-in-out infinite;
}
@keyframes context-progress {
    0% { transform: translateX(-40%); opacity: .4; }
    50% { opacity: 1; }
    100% { transform: translateX(40%); opacity: .4; }
}

.context-gate { display: grid; place-items: center; min-height: 0; padding: 32px; overflow: auto; }
.gate-ghost { height: 28px; padding: 0 12px; border: 1px solid #304760; border-radius: 3px; background: transparent; color: #a9bed4; font-size: 12px; cursor: pointer; }
.gate-ghost:hover { border-color: #57def4; color: #e8f0fa; }

/* ==================== 顶栏 ==================== */
.topbar {
    display: flex; align-items: center; gap: 8px; padding: 0 10px;
    border-bottom: 1px solid var(--studio-border);
    background: linear-gradient(180deg, rgba(15, 26, 42, .98), rgba(10, 17, 29, .94));
    min-width: 0;
}
.brand { display: flex; align-items: center; gap: 9px; padding: 0 12px 0 4px; height: 34px; border-right: 1px solid var(--studio-border); flex: none; }
.brand-glyph { width: 24px; height: 24px; display: grid; place-items: center; border: 1px solid rgba(87, 222, 244, .5); border-radius: 4px; background: linear-gradient(145deg, rgba(87, 222, 244, .15), transparent); color: #57def4; font-weight: 800; }
.brand-name { font: 12px Bahnschrift, sans-serif; letter-spacing: .14em; }
.brand-edition { font: 9px Bahnschrift, sans-serif; color: #57def4; border: 1px solid rgba(87, 222, 244, .4); padding: 1px 4px; border-radius: 2px; }
.tb-divider { width: 1px; height: 22px; background: #1e3149; flex: none; }
.project-identity, .project-btn { display: flex; flex-direction: column; gap: 2px; min-width: 130px; padding: 4px 6px; border: 0; background: transparent; color: inherit; text-align: left; }
.project-btn { cursor: pointer; }
.project-btn:hover strong { color: #57def4; }
.project-identity strong, .project-btn strong { font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 300px; }
.eyebrow { font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; color: #7c93ab; }
.tb-spacer { flex: 1; }
.tb-actions { display: flex; align-items: center; gap: 5px; flex: none; }
.tb-btn, .tb-icon { height: 30px; border: 1px solid transparent; background: transparent; color: #8fa6bd; display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; font-size: 11px; cursor: pointer; }
.tb-icon { width: 30px; padding: 0; justify-content: center; }
.tb-btn:hover, .tb-icon:hover, .tb-icon.on { color: #e8f0fa; background: #16263a; border-color: #304760; }
.import-btn { border-color: #304760; flex: none; white-space: nowrap; }
.import-btn:hover { color: #57def4; border-color: #57def4; }

/* ==================== 工作台四列 ==================== */
.workbench {
    min-height: 0; min-width: 0;
    --rail: 58px; --left: 272px; --right: 320px; --gap: 8px;
    position: relative; display: flex; gap: var(--gap); padding: 8px;
}
.module-rail {
    display: flex; flex-direction: column; align-items: stretch; gap: 4px;
    border: 1px solid #1e3149; border-radius: 4px; background: #0a111d; padding: 6px 4px; min-height: 0;
}
.module-rail button {
    position: relative; min-height: 62px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
    border: 1px solid transparent; border-radius: 3px; background: transparent; color: #7c93ab; cursor: pointer;
}
.module-rail button:hover { color: #cfe0ef; background: #111d2e; }
.module-rail button.on { color: #57def4; background: rgba(87, 222, 244, .1); border-color: rgba(87, 222, 244, .35); }
.rail-icon { font-size: 18px; }
.rail-label { font-size: 10px; }
.rail-index { position: absolute; top: 4px; right: 5px; font: 7px Bahnschrift, sans-serif; color: #55708c; }
.rail-spacer { flex: 1; }
.rail-version { text-align: center; color: #55708c; font: 8px Bahnschrift, sans-serif; padding-bottom: 4px; }

.left-panel, .right-panel { min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; overflow: hidden; }
.panel-head { height: 54px; flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid #1e3149; background: #0a111d; }
.panel-head h2 { margin-top: 2px; font-size: 14px; font-weight: 600; }
.panel-meta { color: #6f8aa6; font: 9px Bahnschrift, sans-serif; white-space: nowrap; }
.left-body { flex: 1; min-height: 0; overflow: hidden; }

/* 分析任务列表 */
.task-list { padding: 9px; overflow: auto; }
.task-item {
    width: 100%; display: grid; grid-template-columns: 30px minmax(0, 1fr) auto 34px 14px; align-items: center; gap: 8px;
    padding: 9px 8px; margin-bottom: 6px; border: 1px solid #1e3149; border-radius: 3px;
    background: #111d2e; color: #a9bed4; text-align: left; cursor: pointer; user-select: none;
}
.task-item:hover { border-color: #304760; color: #e8f0fa; }
.task-item.on { border-color: rgba(87, 222, 244, .62); background: rgba(87, 222, 244, .1); color: #e8f0fa; box-shadow: inset 2px 0 0 #57def4; }
.task-item.enabled { border-left-color: #60d5a2; }
.task-item.pending { opacity: .78; }
.task-ico { width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid #304760; border-radius: 3px; color: #57def4; }
.task-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.task-name { font-size: 11.5px; font-weight: 500; }
.task-sub { font-size: 9px; color: #6f8aa6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-pending { font-size: 8px; color: #f4c46b; border: 1px solid #6b5a38; border-radius: 8px; padding: 1px 4px; }
.task-switch { display: flex; align-items: center; justify-content: center; grid-column: 4; }
.task-arrow { color: #55708c; grid-column: 5; }
.task-tip { margin-top: 12px; padding: 9px 10px; border-left: 2px solid #304760; color: #6f8aa6; font-size: 9.5px; line-height: 1.6; }

/* 统计能力状态 */
.stats-status { padding: 12px; overflow: auto; }
.cap-state { display: flex; align-items: center; gap: 8px; padding: 10px; border: 1px solid #304760; background: #111d2e; }
.cap-state .dot { width: 7px; height: 7px; border-radius: 50%; background: #f4c46b; box-shadow: 0 0 8px rgba(244, 196, 107, .6); }
.cap-state b { font-size: 11.5px; }
.cap-state small { margin-left: auto; color: #f4c46b; font-size: 9px; }
.cap-desc { margin: 10px 0; color: #8fa6bd; font-size: 10px; line-height: 1.65; }
.kv-list { border-top: 1px solid #1e3149; }
.kv-row { display: flex; justify-content: space-between; gap: 10px; padding: 7px 1px; border-bottom: 1px dashed #1e3149; font-size: 10px; }
.kv-row span { color: #7c93ab; }
.kv-row b { color: #cfe0ef; font-weight: 500; text-align: right; }

/* 中央舞台 */
.stage { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 0; }
.scene {
    position: relative; flex: 1; min-height: 0; border: 1px solid #1e3149; border-radius: 4px; overflow: hidden; background: #070c15;
}
.scene::after { content: ""; position: absolute; inset: 0; pointer-events: none; box-shadow: inset 0 0 80px rgba(0, 0, 0, .35); }
.scene-hud { position: absolute; z-index: 4; left: 14px; top: 12px; display: flex; flex-direction: column; gap: 3px; pointer-events: none; }
.hud-kicker { font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; color: #57def4; }
.hud-title { font-size: 14px; font-weight: 600; color: #e8f0fa; }
.hud-line { font-size: 9px; color: #7c93ab; }
.scene-badges { position: absolute; z-index: 4; right: 12px; top: 12px; display: flex; gap: 6px; pointer-events: none; }
.scene-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px; border: 1px solid #1e3149; border-radius: 2px; background: rgba(10, 17, 29, .8); color: #8fa6bd; font: 9px Bahnschrift, sans-serif; }
.scene-chip .dot { width: 5px; height: 5px; border-radius: 50%; }
.scene-chip .dot.green { background: #60d5a2; }
.scene-hint { position: absolute; z-index: 4; left: 14px; bottom: 11px; color: #55708c; font-size: 9px; pointer-events: none; }

.splitter { height: 8px; flex: none; display: grid; place-items: center; cursor: ns-resize; }
.splitter-grip { width: 46px; height: 2px; border-radius: 1px; background: #304760; transition: background .15s ease; }
.splitter:hover .splitter-grip { background: #57def4; }
.results { flex: 0 0 var(--dock-h, 300px); min-height: 0; overflow: hidden; border: 1px solid #1e3149; border-radius: 4px; }
.stage.is-stats .stats-central { flex: 1; min-height: 0; }

/* 状态栏 */
.statusbar { display: flex; align-items: center; gap: 20px; padding: 0 12px; background: #0a111d; border-top: 1px solid #1e3149; color: #7c93ab; font: 8px Bahnschrift, sans-serif; letter-spacing: .08em; overflow: hidden; white-space: nowrap; }
.sb-item { display: inline-flex; align-items: center; gap: 5px; }
.sb-item.version { color: #57def4; }
.sb-item.mono { color: #9aa39a; font-family: Consolas, monospace; letter-spacing: .02em; }
.sb-spacer { flex: 1; }
.live-dot { width: 5px; height: 5px; border-radius: 50%; background: #60d5a2; }

/* P1 兼容：隐藏的模式按钮 */
.mode-seg { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* ==================== 子组件主题对齐 ==================== */
.geo-workspace :deep(.resource-explorer) { background: #0d1726; border-right: 0; height: 100%; }
/* V2 的剖切/测距/虚拟孔统一在分析模块；旧视口工具箱不再作为第二套入口。 */
.geo-workspace :deep(.toolbox) { display: none; }
.geo-workspace :deep(.resource-explorer > .panel-heading) { display: none; }
.geo-workspace :deep(.panel-tabs) { border-bottom-color: #1e3149; }
.geo-workspace :deep(.panel-tabs button) { color: #7c93ab; }
.geo-workspace :deep(.panel-tabs button.active) { color: #e8f0fa; }
.geo-workspace :deep(.panel-tabs button.active::after) { background: #57def4; }
.geo-workspace :deep(.panel-body) { padding: 10px; }
.geo-workspace :deep(.tree-root), .geo-workspace :deep(.tree-group), .geo-workspace :deep(.tree-layer),
.geo-workspace :deep(.resource-row), .geo-workspace :deep(.group-title), .geo-workspace :deep(.scene-options) { border-color: #1e3149; }
.geo-workspace :deep(.tree-root), .geo-workspace :deep(.group-title), .geo-workspace :deep(.resource-name strong) { color: #e8f0fa; }
.geo-workspace :deep(.group-title), .geo-workspace :deep(.layer-select), .geo-workspace :deep(.scene-options label) { color: #a9bed4; }
.geo-workspace :deep(.resource-group), .geo-workspace :deep(.layer-editor), .geo-workspace :deep(.source-note) { background: #111d2e; border-color: #1e3149; }
.geo-workspace :deep(.resource-row:hover) { background: #16263a; color: #e8f0fa; }
.geo-workspace :deep(.group-caret), .geo-workspace :deep(.panel-kicker), .geo-workspace :deep(.source-note b) { color: #57def4; }
.geo-workspace :deep(.resource-name small), .geo-workspace :deep(.empty-copy) { color: #6f8aa6; }

.geo-workspace :deep(.inspector-panel) { background: #0d1726; border-left: 0; height: 100%; }
.geo-workspace :deep(.panel-heading) { border-bottom-color: #1e3149; }
.geo-workspace :deep(.panel-heading span), .geo-workspace :deep(.section-title) { color: #57def4; }
.geo-workspace :deep(.panel-heading h2), .geo-workspace :deep(.selection-summary h3) { color: #e8f0fa; }
.geo-workspace :deep(.selection-summary), .geo-workspace :deep(.empty-selection) { border-color: #1e3149; }
.geo-workspace :deep(.empty-selection) { color: #6f8aa6; }
.geo-workspace :deep(.inspector-section) { border-top-color: #1e3149; }
.geo-workspace :deep(.analysis-params .param-row) { border-bottom-color: #1e3149; color: #7c93ab; }
.geo-workspace :deep(.analysis-params .param-row b) { color: #a9bed4; }
.geo-workspace :deep(.el-slider__bar) { background-color: #57def4; }
.geo-workspace :deep(.el-switch.is-checked .el-switch__core) { background-color: #2ec9e6; border-color: #2ec9e6; }

/* 剖面图/虚拟孔在原深色基础上补足圆角与边框 */
.geo-workspace :deep(.section-profile),
.geo-workspace :deep(.virtual-borehole) { background: #0d1726; }
.geo-workspace :deep(.vb-source strong), .geo-workspace :deep(.neighbor-code) { color: #e8f0fa; }
.geo-workspace :deep(.vb-brief) { background: #111d2e; }
.geo-workspace :deep(.vb-neighbors), .geo-workspace :deep(.vb-chart-wrap) { background: #0d1726; border-color: #1e3149; }

.project-tools { display: contents; }
.focus-btn { color: #57def4; border-color: #304760; }
.layout-menu, .layout-menu > div, .right-actions { display: flex; align-items: center; gap: 6px; }
.layout-menu { flex-direction: column; align-items: stretch; gap: 10px; font-size: 12px; }
.layout-menu span { width: 52px; }
.layout-menu button, .right-rail {
    border: 1px solid #304760; background: #111d2e; color: #a9bed4; padding: 5px 9px;
    border-radius: 4px; cursor: pointer;
}
.layout-menu button[aria-pressed=true], .layout-menu button:hover, .right-rail:hover {
    color: #57def4; border-color: #57def4;
}
.stage { flex: 1; }
.module-rail { flex: none; width: var(--rail); }
.module-rail.compact { width: 48px; }
.left-panel { flex: none; width: var(--left); }
.right-panel { flex: none; width: var(--right); }
.right-actions { flex: none; background: #0a111d; border-bottom: 1px solid #1e3149; }
.right-rail {
    flex: none; width: 32px; padding: 12px 0; display: flex; flex-direction: column;
    gap: 10px; align-items: center; font-size: 14px;
}
.right-rail span { writing-mode: vertical-rl; letter-spacing: 3px; font-size: 11px; }
.floating {
    position: absolute; top: 8px; bottom: 8px; z-index: 500; box-shadow: 0 10px 32px #0009;
    animation: panel-in .18s ease-out;
}
.left-panel.floating { left: calc(56px + var(--gap)); width: max(272px, var(--left)); }
.right-panel.floating { right: calc(40px + var(--gap)); width: max(320px, var(--right)); }
@keyframes panel-in { from { opacity: 0; transform: translateY(5px); } }
@media (prefers-reduced-motion: reduce) { .floating { animation: none; } }
.focused { grid-template-rows: minmax(0, 1fr); }
.focused .workbench { padding: 0; }
.focused .statusbar, .focused .scene-hud, .focused .scene-badges, .focused .scene-hint { display: none; }
.focused .topbar {
    position: fixed; top: 8px; left: 50%; transform: translateX(-50%); z-index: 600;
    border: 1px solid #304760; border-radius: 6px; box-shadow: 0 4px 18px #0006;
    padding: 4px; gap: 2px; white-space: nowrap; max-width: 100vw;
}
.focused .left-panel.floating { left: 8px; top: 56px; }
.focused .right-panel.floating { right: 8px; top: 56px; }
.scene-notice {
    position: absolute; top: 64px; left: 50%; transform: translateX(-50%); z-index: 40;
    max-width: 65%; background: #101a2bef; color: #ffcb78; padding: 5px 10px;
    font-size: 11px; pointer-events: none; overflow-wrap: anywhere;
}

/* ==================== 1280 / 窄屏 ==================== */
@media (max-width: 1440px) {
    /* 1280×800：压窄左栏/右栏（右栏参数可滚动），保证底栏主图≥440 / 趋势≥220 */
    .workbench { --rail: 52px; --left: 206px; --right: 268px; --gap: 6px; }
    .panel-head h2 { font-size: 13px; }
    .project-identity strong, .project-btn strong { max-width: 176px; }
    .brand { gap: 5px; padding-right: 6px; }
    .topbar { gap: 4px; }
    .hud-title { font-size: 13px; }
}
@media (max-width: 1180px) {
    .workbench { --left: 220px; --right: 286px; padding: 6px; }
    .brand-name { display: none; }
    .import-btn span { display: none; }
    .import-btn { padding: 0 8px; }
}
</style>
