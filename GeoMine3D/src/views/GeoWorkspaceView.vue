<template>
    <main class="geo-workspace" data-testid="workspace-page" :data-context-key="context.contextKey"
        :data-source="context.context.source"
        @keydown.ctrl.k.prevent="workspace.commandPaletteVisible = true">
        <div v-if="context.loading" class="context-progress" aria-hidden="true"></div>
        <header class="workspace-header">
            <button class="brand-button" @click="router.push('/projects')"><span
                    class="brand-glyph">G</span><b>GEOMINE</b></button>
            <div v-if="javaProjects.length <= 1" class="project-identity"><span>ACTIVE PROJECT</span><strong>{{ projectName }}</strong></div>
            <el-dropdown v-else trigger="click" placement="bottom-start"
                class="project-switch" @command="switchProject">
                <button class="project-identity project-identity-btn" type="button" title="切换项目">
                    <span>ACTIVE PROJECT</span>
                    <strong>{{ projectName }} <el-icon><ArrowDown /></el-icon></strong>
                </button>
                <template #dropdown>
                    <el-dropdown-menu>
                        <el-dropdown-item v-for="item in javaProjects" :key="item.id" :command="String(item.id)">
                            {{ item.name }}
                        </el-dropdown-item>
                    </el-dropdown-menu>
                </template>
            </el-dropdown>
            <VersionSelector v-if="context.isJava && !context.isLocal" compact />
            <!-- 工作模式段控件：与底部页签/工具箱联动，?mode= 可直达（设计稿 §4.3） -->
            <div class="mode-seg" role="tablist" aria-label="工作模式">
                <button v-for="item in WORK_MODES" :key="item.id" type="button" role="tab"
                    :aria-selected="activeMode === item.id" :class="{ on: activeMode === item.id }"
                    @click="setMode(item.id)">{{ item.label }}</button>
            </div>
            <button class="command-trigger" @click="workspace.commandPaletteVisible = true"><el-icon>
                    <Search />
                </el-icon><span>搜索对象或执行命令</span><kbd>Ctrl K</kbd></button>
            <div class="header-tools">
                <button title="左侧面板" :class="{ active: leftVisible }" @click="workspace.toggleLeft"><el-icon>
                        <Tickets />
                    </el-icon></button>
                <button title="分析面板" :class="{ active: bottomVisible }" @click="workspace.toggleBottom"><el-icon>
                        <DataAnalysis />
                    </el-icon></button>
                <button title="属性面板" :class="{ active: rightVisible }" @click="workspace.toggleRight"><el-icon>
                        <Operation />
                    </el-icon></button>
                <span class="tool-divider"></span>
                <button class="export-button" title="打开大屏展示模式" @click="openOverviewMode"><el-icon>
                        <Monitor />
                    </el-icon> 大屏</button>
                <el-dropdown trigger="click" placement="bottom-end" @command="openThesis">
                    <button title="白底出图（论文/报告）" class="export-button"><el-icon>
                            <Picture />
                        </el-icon> 白底出图</button>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item v-for="item in visibleCapturePresets" :key="item.id" :command="item.id">
                                {{ item.shortLabel }} · {{ item.title }}
                            </el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
                <button class="export-button" @click="takeSnapshot"><el-icon>
                        <Camera />
                    </el-icon> 快照</button>
            </div>
        </header>

        <!-- Java 上下文解析/失败：未就绪或有错误时先卸载三维，避免旧版本模型/资源残留 -->
        <section v-if="context.isJava && (!context.ready || context.error || context.emptyReason)" class="context-gate">
            <StatePanel v-if="context.error" :kind="contextStateKind" :title="context.error.title"
                :message="context.error.message" :detail="context.error.detail ?? ''"
                :trace-id="context.error.traceId ?? ''" :action-label="context.error.action || '同源重试'"
                @action="handleContextAction">
                <template #actions>
                    <button type="button" class="gate-ghost" @click="router.push('/projects')">返回工作台</button>
                </template>
            </StatePanel>
            <StatePanel v-else-if="context.emptyReason" kind="empty" title="暂无可分析的版本"
                :message="context.emptyReason" action-label="刷新版本" @action="context.retry" />
            <StatePanel v-else kind="loading" title="正在解析项目与版本"
                :message="`正在读取 project ${context.projectId || '—'} 的版本与资产…`" />
        </section>

        <!-- contextKey 变化时整块重挂：SceneCanvas / ECharts 统一走各自 onUnmounted 的释放链路 -->
        <section v-else class="workspace-grid"
            :key="context.contextKey"
            :style="{ '--dock-h': `${dockHeight}px` }"
            :class="{ 'no-left': !leftVisible, 'no-right': !rightVisible, 'no-bottom': !bottomVisible, 'virtual-dock': workspace.activeDock === 'virtual' }">
            <ResourceExplorer v-if="leftVisible" class="left-dock" />
            <div class="viewport-shell">
                <div class="viewport-ruler top-ruler"></div>
                <div class="viewport-ruler left-ruler"></div>
                <SceneCanvas ref="sceneCanvasRef" />
                <div class="viewport-badge"><i></i> WEBGL / PERSPECTIVE</div>
            </div>
            <InspectorPanel v-if="rightVisible" class="right-dock" />
            <div v-if="bottomVisible" class="bottom-dock">
                <!-- 底部分析区可拖高：200px ~ 60% 视口；虚拟钻孔默认 384px 保证邻孔与柱状图完整 -->
                <div class="dock-resizer" role="separator" aria-orientation="horizontal"
                    aria-label="调整底部分析区高度" title="拖动调整底部分析区高度"
                    @pointerdown="startDockResize"></div>
                <AnalysisDock class="dock-inner" />
            </div>
        </section>

        <footer class="status-bar">
            <span><i class="online"></i> ENGINE READY</span>
            <span>CRS {{ project?.coordinate_system || context.project?.crsKey || 'LOCAL' }}</span>
            <span v-if="context.isJava" class="status-context">{{ context.versionSummary }}</span>
            <span class="cursor-coords">{{ cursorText }}</span><span class="status-spacer"></span><span>FPS {{ performance.fps
                }}</span><span>CALLS {{ performance.calls }}</span><span>TRI {{ compactNumber(performance.triangles)
                }}</span>
        </footer>

        <el-dialog v-if="legacyBackendEnabled" v-model="sceneDialogVisible" title="场景管理" width="500px" class="scene-dialog" append-to-body>
            <div class="scene-save-row">
                <el-input v-model="sceneName" placeholder="场景名称，例如：3号勘探线视角" maxlength="60"
                    @keyup.enter="saveScene" />
                <el-button type="primary" :loading="sceneSaving" :disabled="sceneStorageUnavailable" @click="saveScene">保存当前视角</el-button>
            </div>
            <p v-if="sceneStorageUnavailable" class="scene-hint">本地演示或 Java 项目暂不连接首版场景接口，无法保存场景；视角仍可在会话内切换。</p>
            <div class="scene-list">
                <div v-for="item in scenes" :key="item.id" class="scene-item">
                    <div class="scene-item-info">
                        <strong>{{ item.name }}</strong>
                        <small>{{ formatSceneTime(item.updated_at) }}</small>
                    </div>
                    <div class="scene-item-actions">
                        <el-button size="small" @click="applyScene(item)">载入</el-button>
                        <el-button size="small" type="danger" plain @click="removeScene(item)">删除</el-button>
                    </div>
                </div>
                <div v-if="!scenes.length" class="scene-hint">暂无已保存场景</div>
            </div>
        </el-dialog>

        <el-dialog v-model="workspace.sectionDialogVisible" title="勘探线剖面图（分层模型剖面 + 沿线钻孔投影）"
            width="min(1100px, 94vw)" append-to-body class="section-dialog" @opened="renderSectionChart"
            @closed="disposeSectionChart">
            <div class="section-toolbar">
                <span class="section-meta">{{ sectionMetaText }}</span>
                <el-button size="small" :disabled="!sectionHasContent" @click="exportSectionChart">导出 PNG</el-button>
            </div>
            <div v-loading="sectionProfileLoading" ref="sectionChartRef" class="section-chart"></div>
            <p v-if="!sectionHasContent" class="section-empty">
                暂无可绘制内容——剖面线走廊（±300m）内没有已加载分层数据的钻孔，或项目缺少分层模型。
            </p>
        </el-dialog>

        <el-dialog v-model="workspace.commandPaletteVisible" width="560px" :show-close="false" class="command-dialog">
            <el-input v-model="command" size="large" placeholder="输入命令，例如“启用剖切”" @keyup.enter="executeCommand"><template
                    #prefix><el-icon>
                        <Search />
                    </el-icon></template></el-input>
            <div class="command-list">
                <button v-for="item in filteredCommands" :key="item.name" @click="runCommand(item)"><el-icon>
                        <component :is="item.icon" />
                    </el-icon><span>{{ item.name }}</span><kbd>{{ item.shortcut }}</kbd></button>
            </div>
        </el-dialog>
    </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import SceneCanvas from '@/components/three/SceneCanvas.vue'
import ResourceExplorer from '@/components/workspace/ResourceExplorer.vue'
import InspectorPanel from '@/components/workspace/InspectorPanel.vue'
import AnalysisDock from '@/components/workspace/AnalysisDock.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import { workspaceApi, type ProjectRecord, type SceneRecord, type SectionProfileResponse } from '@/api/workspace'
import { useSceneStore, useWorkspaceStore, useBoreholeStore } from '@/stores'
import { useBookmarkStore } from '@/stores/bookmarkStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useVirtualBoreholeStore } from '@/stores/virtualBoreholeStore'
import { useSettlementStore } from '@/stores/settlementStore'
import { useProjectContext } from '@/composables/useProjectContext'
import { CAPTURE_PRESETS, type FigureId } from '@/capture/presets'
import { overviewLink, thesisLink, workspaceLink } from '@/router/links'
import { LEGACY_BACKEND_ENABLED, SETTLEMENT_ENABLED } from '@/config/features'
import { listJavaProjects, type JavaProjectInfo } from '@/api/javaClient'
import type { SceneSnapshot } from '@/stores/sceneStore'
import { boreholeLayerColor } from '@/constants/strataColors'
import type { BoreholeLayer } from '@/types'

const route = useRoute(); const router = useRouter(); const workspace = useWorkspaceStore(); const sceneStore = useSceneStore(); const boreholeStore = useBoreholeStore()
const bookmarkStore = useBookmarkStore()
const sectionStore = useSectionStore()
const virtualBoreholeStore = useVirtualBoreholeStore()
const settlementStore = useSettlementStore()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })
const { leftVisible, rightVisible, bottomVisible, performance, cursorCoordinate } = storeToRefs(workspace); const project = ref<ProjectRecord | null>(null); const command = ref('')
const projectName = computed(() =>
    context.project?.name
    || project.value?.name
    || (String(route.params.projectId) === 'local' ? '本地演示工作区' : '三维地质项目'))
const isLocal = computed(() => String(route.params.projectId) === 'local')
// 首版场景管理（Python FastAPI）默认不暴露；沉陷图 5-8 入口随沉陷开关隐藏。
const legacyBackendEnabled = LEGACY_BACKEND_ENABLED
const visibleCapturePresets = computed(() =>
    CAPTURE_PRESETS.filter(item => SETTLEMENT_ENABLED || item.id !== 'fig5-8'))

// 顶栏轻量项目切换：只有多项目时才显示下拉；版本切换继续由 VersionSelector 负责。
const javaProjects = ref<JavaProjectInfo[]>([])
async function loadProjectSwitcher() {
    try {
        javaProjects.value = await listJavaProjects()
    } catch {
        // 数据服务不可用时保持单项目显示，不影响工作台
    }
}
function switchProject(projectId: string) {
    router.push(workspaceLink(projectId, null))
}
// 场景管理仍走首版 FastAPI 接口：Java 项目与 local 演示都没有该接口，统一禁用并说明
const sceneStorageUnavailable = computed(() => isLocal.value || context.isJava)
const commands = [
    { name: '启用三轴剖切', icon: 'Crop', shortcut: 'C', run: () => sceneStore.activateTool('clip') },
    { name: '开始距离测量', icon: 'ScaleToOriginal', shortcut: 'M', run: () => sceneStore.activateTool('measure') },
    { name: '创建空间标注', icon: 'Location', shortcut: 'A', run: () => sceneStore.activateTool('annotation') },
    { name: '退出当前工具', icon: 'Close', shortcut: 'Esc', run: () => sceneStore.activateTool(null) },
    { name: '打开性能面板', icon: 'Odometer', shortcut: '', run: () => workspace.openDock('performance') },
]

// ==================== 工作模式与底部分析区高度（U03） ====================

type WorkMode = 'browse' | 'section' | 'virtual' | 'measure'
const WORK_MODES: Array<{ id: WorkMode; label: string }> = [
    { id: 'browse', label: '浏览' },
    { id: 'section', label: '剖面' },
    { id: 'virtual', label: '虚拟孔' },
    { id: 'measure', label: '测量' },
]

/** 当前模式由页签/工具状态推导，避免维护第二份权威状态 */
const activeMode = computed<WorkMode>(() => {
    if (workspace.activeDock === 'virtual') return 'virtual'
    if (workspace.activeDock === 'records' || sceneStore.toolState.measureEnabled) return 'measure'
    if (workspace.activeDock === 'section' || sectionStore.enabled) return 'section'
    return 'browse'
})

/**
 * 模式直达：
 * - 剖面：打开剖面填充页签并启用三维填充面（结果同源到二维图）；
 * - 虚拟孔：打开虚拟钻孔页签（面板挂载后自动取剖面中点）；
 * - 测量：打开测量与标注页签并激活测距工具；
 * - 浏览：只收起工具，不破坏现有图层/结果。
 */
function setMode(mode: WorkMode) {
    if (mode === 'section') {
        workspace.openDock('section')
        sectionStore.setEnabled(true)
        void sectionStore.ensureLoaded()
    } else if (mode === 'virtual') {
        workspace.openDock('virtual')
        void sectionStore.ensureLoaded()
    } else if (mode === 'measure') {
        workspace.openDock('records')
        sceneStore.activateTool('measure')
    } else {
        sceneStore.activateTool(null)
    }
    const query = { ...route.query, mode }
    void router.replace({ query })
}

// 底部高度：默认 296px；虚拟孔需要 384px；拖动范围 200 ~ 60% 视口
const dockHeight = ref(296)
let dockDragStartY = 0
let dockDragStartHeight = 0

function clampDockHeight(value: number) {
    const max = Math.max(260, Math.round(window.innerHeight * 0.6))
    return Math.min(max, Math.max(200, Math.round(value)))
}

function startDockResize(event: PointerEvent) {
    event.preventDefault()
    dockDragStartY = event.clientY
    dockDragStartHeight = dockHeight.value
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

// 切到虚拟孔页签时保证默认高度足够（图 5-7 的邻孔 + 柱状图需要 ≥360px）
watch(() => workspace.activeDock, (dock) => {
    if (dock === 'virtual' && dockHeight.value < 384) dockHeight.value = 384
})
const filteredCommands = computed(() => commands.filter(item => item.name.includes(command.value.trim())))
function runCommand(item: typeof commands[number]) { item.run(); workspace.commandPaletteVisible = false; command.value = '' }
function executeCommand() { if (filteredCommands.value[0]) runCommand(filteredCommands.value[0]) }
function compactNumber(value: number) { return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value) }

// ==================== 快照与场景管理 ====================

const sceneCanvasRef = ref<InstanceType<typeof SceneCanvas> | null>(null)
const sceneDialogVisible = ref(false)
const sceneName = ref('')
const sceneSaving = ref(false)
const scenes = ref<SceneRecord[]>([])

const cursorText = computed(() => {
    const c = cursorCoordinate.value
    if (!c) return 'X —   Y —   高程 —'
    const zText = c.z === null ? '—' : c.z.toFixed(2)
    return `X ${c.x.toFixed(2)}   Y ${c.y.toFixed(2)}   高程 ${zText}`
})

function takeSnapshot() {
    const dataUrl = sceneCanvasRef.value?.captureImage()
    if (!dataUrl) {
        ElMessage.warning('场景尚未就绪，无法截图')
        return
    }
    const link = document.createElement('a')
    link.href = dataUrl
    link.download = `geomine-snapshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`
    link.click()
    ElMessage.success('快照已导出为 PNG')
}

async function openSceneManager() {
    sceneDialogVisible.value = true
    if (sceneStorageUnavailable.value) return
    try {
        scenes.value = await workspaceApi.listScenes(String(route.params.projectId))
    } catch { /* 列表加载失败时保留空态 */ }
}

function buildScenePayload(name: string) {
    const state = sceneCanvasRef.value?.getSceneState()
    return {
        name,
        camera_json: state?.camera ?? {},
        layers_json: state?.layers ?? [],
        clipping_json: state?.clip ?? {},
        explode_json: state?.explode ?? {},
        render_settings_json: {
            verticalScale: state?.verticalScale,
            showEdges: state?.showEdges,
            sceneBackground: state?.sceneBackground,
        },
    }
}

async function saveScene() {
    const name = sceneName.value.trim()
    if (!name) {
        ElMessage.warning('请输入场景名称')
        return
    }
    if (sceneStorageUnavailable.value || !sceneCanvasRef.value) return
    sceneSaving.value = true
    try {
        const existing = scenes.value.find(item => item.name === name)
        if (existing) {
            const updated = await workspaceApi.updateScene(existing.id, buildScenePayload(name))
            const index = scenes.value.findIndex(item => item.id === existing.id)
            if (index >= 0 && updated) scenes.value[index] = updated
            ElMessage.success(`场景「${name}」已更新`)
        } else {
            const created = await workspaceApi.createScene(String(route.params.projectId), buildScenePayload(name))
            if (created) scenes.value.unshift(created)
            ElMessage.success(`场景「${name}」已保存`)
        }
        sceneName.value = ''
    } catch {
        ElMessage.error('场景保存失败')
    } finally {
        sceneSaving.value = false
    }
}

function sceneToSnapshot(record: SceneRecord): SceneSnapshot {
    return {
        camera: (record.camera_json || {}) as SceneSnapshot['camera'],
        layers: (record.layers_json || []) as SceneSnapshot['layers'],
        showEdges: record.render_settings_json?.showEdges,
        verticalScale: record.render_settings_json?.verticalScale,
        sceneBackground: record.render_settings_json?.sceneBackground,
        clip: (record.clipping_json || {}) as SceneSnapshot['clip'],
        explode: (record.explode_json || {}) as SceneSnapshot['explode'],
    }
}

function applyScene(item: SceneRecord) {
    sceneCanvasRef.value?.applySceneState(sceneToSnapshot(item))
    sceneDialogVisible.value = false
    ElMessage.success(`已载入场景「${item.name}」`)
}

async function removeScene(item: SceneRecord) {
    try {
        await workspaceApi.deleteScene(item.id)
        scenes.value = scenes.value.filter(s => s.id !== item.id)
    } catch {
        ElMessage.error('场景删除失败')
    }
}

function formatSceneTime(value: string) {
    return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

// ==================== 勘探线剖面图 ====================

const SECTION_CORRIDOR_M = 300

interface SectionHole {
    name: string
    s: number
    t: number
    collarElevation: number
    layers: BoreholeLayer[]
}

interface SectionPolygon {
    name: string
    color: string
    points: number[][]
}

const sectionChartRef = ref<HTMLDivElement>()
let sectionChart: import('echarts').ECharts | null = null
const boreholesInSection = ref<SectionHole[]>([])
const sectionProfile = ref<SectionProfileResponse | null>(null)
const sectionProfileLoading = ref(false)
const sectionProfileError = ref('')

const sectionHasContent = computed(() =>
    Boolean(boreholesInSection.value.length || sectionProfile.value?.layers.length))

const sectionMetaText = computed(() => {
    const a = sceneStore.sectionState.pointA
    const b = sceneStore.sectionState.pointB
    if (!a || !b) return '剖面线未定义'
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const bearing = (Math.atan2(b.x - a.x, b.y - a.y) * 180 / Math.PI + 360) % 360
    const parts = [
        `方位角 ${bearing.toFixed(1)}°`,
        `长度 ${length.toFixed(0)} m`,
        `沿线钻孔 ${boreholesInSection.value.length} 个（走廊 ±${SECTION_CORRIDOR_M}m）`,
    ]
    if (sectionProfile.value) {
        parts.push(`模型剖面 ${sectionProfile.value.layer_count} 层`)
    } else if (sectionProfileError.value) {
        parts.push('模型剖面不可用（仅钻孔投影）')
    } else if (sectionProfileLoading.value) {
        parts.push('模型剖面计算中…')
    }
    return parts.join(' · ')
})

/** 把剖面线走廊内的钻孔投影到剖面线坐标系（s=沿线距离, t=偏距），并换算孔口标高 */
function computeSectionHoles(): SectionHole[] {
    const a = sceneStore.sectionState.pointA
    const b = sceneStore.sectionState.pointB
    if (!a || !b) return []
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (length < 1) return []
    const ux = dx / length
    const uy = dy / length
    const holes: SectionHole[] = []
    for (const item of boreholeStore.list) {
        if (!item.location || !item.layers?.length) continue
        const vx = item.location.x - a.x
        const vy = item.location.y - a.y
        const s = vx * ux + vy * uy
        if (s < -50 || s > length + 50) continue
        const t = Math.abs(vx * uy - vy * ux)
        if (t > SECTION_CORRIDOR_M) continue
        holes.push({ name: item.name, s, t, collarElevation: item.location.z, layers: item.layers })
    }
    holes.sort((x, y) => x.s - y.s)
    return holes
}

/** 拉取后端分层模型剖面（剖线 × 分层 GLB 闭合壳求交） */
async function loadSectionProfile() {
    const projectId = String(route.params.projectId)
    const a = sceneStore.sectionState.pointA
    const b = sceneStore.sectionState.pointB
    sectionProfile.value = null
    sectionProfileError.value = ''
    // Java 版剖面走底部「剖面填充」页签（W4-01 环数据），这里不请求首版 FastAPI 接口
    if (context.isJava || projectId === 'local' || !a || !b) {
        if (context.isJava) sectionProfileError.value = 'unavailable'
        return
    }
    sectionProfileLoading.value = true
    try {
        sectionProfile.value = await workspaceApi.getSectionProfile(projectId, {
            ax: a.x, ay: a.y, bx: b.x, by: b.y,
        })
    } catch {
        sectionProfileError.value = 'unavailable'
    } finally {
        sectionProfileLoading.value = false
    }
}

function buildSectionOption(holes: SectionHole[], profile: SectionProfileResponse | null) {
    // 剖面多边形：(s, 标高) 闭环，绘制顺序自下而上，后画的层覆盖在上面
    const polygons: SectionPolygon[] = (profile?.layers ?? [])
        .flatMap(layer => layer.loops.map(points => ({ name: layer.name, color: layer.color, points })))

    const elevations: number[] = []
    for (const poly of polygons) {
        for (const [, z] of poly.points) elevations.push(z)
    }
    for (const hole of holes) {
        elevations.push(hole.collarElevation)
        for (const layer of hole.layers) elevations.push(hole.collarElevation - layer.bottomDepth)
    }
    const length = profile?.length_m
        ?? Math.ceil(Math.max(1, holes.length ? holes[holes.length - 1].s : 1))
    const zMin = elevations.length ? Math.min(...elevations) : 0
    const zMax = elevations.length ? Math.max(...elevations) : 100
    const zPad = Math.max(10, (zMax - zMin) * 0.06)

    // 柱宽取相邻孔距中位数的 45%，夹在 8~40
    const gaps: number[] = []
    for (let i = 1; i < holes.length; i += 1) gaps.push(holes[i].s - holes[i - 1].s)
    gaps.sort((x, y) => x - y)
    const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 120
    const barWidth = Math.min(40, Math.max(8, medianGap * 0.45))

    const barData = holes.flatMap(hole =>
        hole.layers.map((layer, layerIndex) => ({
            value: [hole.s, hole.collarElevation - layer.topDepth],
            holeIndex: holes.indexOf(hole),
            layerIndex,
            layer,
        })))

    const series: Record<string, any>[] = [
        {
            name: '地层剖面',
            type: 'custom',
            renderItem: (params: any, api: any) => {
                const poly = polygons[params.dataIndex]
                if (!poly || poly.points.length < 3) return null
                const shape = {
                    points: poly.points.map(([s, z]) => {
                        const c = api.coord([s, z])
                        return { x: c[0], y: c[1] }
                    }),
                }
                return {
                    type: 'polygon',
                    shape,
                    style: {
                        fill: poly.color,
                        opacity: 0.92,
                        stroke: 'rgba(0,0,0,0.4)',
                        lineWidth: 0.6,
                    },
                }
            },
            data: polygons.map((_, index) => index),
            encode: { x: 0, y: 1 },
            clip: true,
            z: 2,
            tooltip: {
                formatter: (params: any) => {
                    const poly = polygons[params.dataIndex]
                    if (!poly) return ''
                    return `<b>${poly.name}</b>`
                },
            },
        },
        {
            name: '钻孔柱状',
            type: 'custom',
            renderItem: (params: any, api: any) => {
                const bar = barData[params.dataIndex]
                const hole = holes[bar.holeIndex]
                const layer = bar.layer
                const topElev = hole.collarElevation - layer.topDepth
                const bottomElev = hole.collarElevation - layer.bottomDepth
                const x0 = api.coord([hole.s - barWidth / 2, topElev])
                const x1 = api.coord([hole.s + barWidth / 2, topElev])
                const y1 = api.coord([hole.s, bottomElev])
                return {
                    type: 'rect',
                    shape: {
                        x: x0[0],
                        y: x0[1],
                        width: Math.max(2, x1[0] - x0[0]),
                        height: Math.max(1, y1[1] - x0[1]),
                    },
                    style: {
                        fill: boreholeLayerColor(layer.color, bar.holeIndex),
                        opacity: 0.95,
                        stroke: 'rgba(255,255,255,0.25)',
                        lineWidth: 0.5,
                    },
                }
            },
            data: barData,
            encode: { x: 0, y: 1 },
            clip: true,
            z: 3,
            tooltip: {
                formatter: (params: any) => {
                    const bar = barData[params.dataIndex]
                    if (!bar) return ''
                    const hole = holes[bar.holeIndex]
                    const layer = bar.layer
                    return `<b>${hole.name}</b><br/>${layer.layerName}<br/>顶深 ${layer.topDepth} m · 底深 ${layer.bottomDepth} m<br/>偏距 ${hole.t.toFixed(0)} m`
                },
            },
        },
        {
            name: '孔口标注',
            type: 'custom',
            renderItem: (params: any, api: any) => {
                const hole = holes[params.dataIndex]
                if (!hole) return null
                const point = api.coord([hole.s, hole.collarElevation])
                return {
                    type: 'text',
                    style: {
                        text: hole.name,
                        x: point[0],
                        y: point[1] - 4,
                        fill: '#9aa39a',
                        fontSize: 9,
                        align: 'center',
                    },
                }
            },
            data: holes.map((_, index) => index),
            z: 4,
            silent: true,
        },
    ]

    return {
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item' },
        grid: { left: 56, right: 24, top: 30, bottom: 34 },
        xAxis: {
            type: 'value',
            name: '沿线距离 m',
            nameTextStyle: { color: '#77807a', fontSize: 10 },
            min: 0,
            max: length,
            axisLabel: { color: '#8b948c', fontSize: 10 },
            splitLine: { lineStyle: { color: '#1f251f' } },
        },
        yAxis: {
            type: 'value',
            name: '标高 m',
            nameTextStyle: { color: '#77807a', fontSize: 10 },
            min: Math.floor(zMin - zPad),
            max: Math.ceil(zMax + zPad),
            axisLabel: { color: '#8b948c', fontSize: 10 },
            splitLine: { lineStyle: { color: '#1f251f' } },
        },
        series,
    }
}

async function renderSectionChart() {
    boreholesInSection.value = computeSectionHoles()
    if (!sectionProfile.value && !sectionProfileError.value) {
        await loadSectionProfile()
    }
    if (!sectionChartRef.value) return
    const echarts = await import('echarts')
    if (!sectionChartRef.value) return
    if (!sectionChart) sectionChart = echarts.init(sectionChartRef.value)
    if (!sectionHasContent.value) {
        sectionChart.clear()
        return
    }
    sectionChart.setOption(buildSectionOption(boreholesInSection.value, sectionProfile.value), true)
}

function disposeSectionChart() {
    sectionChart?.dispose()
    sectionChart = null
}

function exportSectionChart() {
    if (!sectionChart) return
    const url = sectionChart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#101411' })
    const link = document.createElement('a')
    link.href = url
    link.download = `section-${Date.now()}.png`
    link.click()
}

// 剖面线第二点落定后自动打开剖面图
watch(() => sceneStore.sectionState.pointB, (pointB) => {
    if (pointB) {
        sectionProfile.value = null
        sectionProfileError.value = ''
        workspace.openSectionDialog()
    }
})
watch(() => workspace.sectionDialogVisible, (visible) => {
    if (visible) void renderSectionChart()
})
// ==================== 工作上下文与资源释放（U02） ====================

/** 上下文错误 → 状态面板图标/颜色 */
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
        router.push('/projects')
        return
    }
    void context.retry()
}

/** 大屏展示：保持同一项目/版本上下文 */
function openOverviewMode() {
    router.push(overviewLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

/** 论文出图：把当前项目/版本带到截图路由，保证同一上下文 */
function openThesis(command: string | number | Record<string, unknown>) {
    const figureId = String(command) as FigureId
    router.push(thesisLink(String(route.params.projectId ?? ''), figureId, context.isJava ? context.versionId : null))
}

/**
 * 上下文切换/离开工作台时统一清理分析会话：
 * - 剖面、虚拟孔、沉陷、书签 store 的 AbortController 会在 resetSession 里 abort；
 * - 三维/图表实例随 workspace-grid 的 key 重挂而卸载，各自 onUnmounted 释放；
 * - 这里再关掉剖面图对话框并 dispose 它的 ECharts，避免遗留 canvas。
 */
function teardownAnalysisSession() {
    workspace.sectionDialogVisible = false
    disposeSectionChart()
    sectionStore.resetSession()
    virtualBoreholeStore.resetSession()
    settlementStore.resetSession()
    bookmarkStore.resetSession()
    sceneStore.resetSceneSession()
    sceneStore.setCoordinateOrigin(null)
    project.value = null
}

/**
 * 按新上下文初始化工作台：
 * - 历史 Python 项目沿用首版 FastAPI 项目原点；
 * - 真实 Java 项目（非 local）用版本 originM / displayZScale 作为工程基准；
 * - /workspace/local 的 Java 旧演示保持 coordinateOrigin=null，
 *   让剖面/测距继续使用版本 provenance（W6/图 5-5 脚本按 basisSource=java 断言）。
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
    } else if (!context.isJava && routeProjectId !== 'local') {
        try {
            const loaded = await workspaceApi.getProject(routeProjectId)
            if (token !== initSeq) return
            project.value = loaded
            sceneStore.setCoordinateOrigin({
                x: loaded.origin_x,
                y: loaded.origin_y,
                z: loaded.origin_z,
                verticalScale: loaded.vertical_scale,
            })
        } catch {
            // 夹具验证项目（如 f3-autotest）没有 Python 项目记录：保持无原点
        }
    } else {
        sceneStore.setCoordinateOrigin(null)
    }

    if (token !== initSeq) return
    // 书签初始化放在工程原点就绪之后，保证自动恢复的相机换算基准正确。
    // 自动恢复只恢复当前版本的书签；跨版本会在面板给出提示。
    await bookmarkStore.initForProject(routeProjectId)
    if (token !== initSeq) return
    applyModeQuery()
}

/** 路由 ?mode= 直达：section / virtual / measure / bookmarks */
function applyModeQuery() {
    const raw = Array.isArray(route.query.mode) ? route.query.mode[0] : route.query.mode
    const mode = String(raw ?? '').trim()
    if (!mode) return
    if (mode === 'section' || mode === 'bookmarks') {
        workspace.openDock('section')
        sectionStore.setEnabled(true)
        void sectionStore.ensureLoaded()
    } else if (mode === 'virtual') {
        workspace.openDock('virtual')
        void sectionStore.ensureLoaded()
    } else if (mode === 'measure') {
        workspace.openDock('records')
        sceneStore.activateTool('measure')
    }
}

let initializedContextKey = ''
let cleanedContextKey = ''
// 初始化令牌：快速连续切项目时，旧的项目/书签异步结果不能覆盖新上下文
let initSeq = 0

/**
 * 上下文变化的两阶段处理：
 * 1. ready=false（切版本/切项目开始）→ 先清理旧分析会话；
 * 2. ready=true（新版本元数据就绪）→ 初始化原点与书签，再让 grid 以新 key 挂载。
 * 首次 Java 解析会经历同样的 1→2，但此时 grid 尚未挂载，清理是空操作。
 */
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
        // 403/404/无 READY 版本：只保留状态面板，不初始化三维/书签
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
        await initWorkspaceContext()
    },
    { immediate: true },
)

// 同版本内切换 ?mode= 直接联动页签/工具
watch(() => route.query.mode, () => {
    if (context.ready) applyModeQuery()
})

function onGlobalKeydown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        workspace.commandPaletteVisible = true
    }
    if (event.key === 'Escape') workspace.commandPaletteVisible = false
}
onMounted(() => {
    window.addEventListener('keydown', onGlobalKeydown)
    void loadProjectSwitcher()
    const unavailable = String(route.query.unavailable ?? '')
    if (unavailable === 'modeling') ElMessage.info('该功能暂未开放')
})
onUnmounted(() => {
    window.removeEventListener('keydown', onGlobalKeydown)
    // 离开工作台：终止所有分析请求并释放 ECharts；Three.js 由 SceneCanvas 自行 dispose
    teardownAnalysisSession()
})
</script>

<style scoped>
.geo-workspace {
    /* 二期 U03：工作台外壳统一为深蓝黑 + 青色，内部引擎/选择器/验收类名保持不变 */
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
    /* 子组件（PropertyPanel 等）仍读首版全局变量，这里覆盖为二期主题 */
    --color-bg-primary: #070c15;
    --color-bg-secondary: #0a111d;
    --color-bg-panel: #0d1726;
    --color-bg-card: #111d2e;
    --color-border: #1e3149;
    --color-text-primary: #e8f0fa;
    --color-text-secondary: #a9bed4;
    --color-accent: #57def4;
    --color-accent-hover: #7ee6f7;
}

/* 版本解析/切换中的 2px 顶部进度条（设计稿 §5.6） */
.context-progress {
    position: fixed;
    inset: 0 0 auto;
    height: 2px;
    z-index: 30;
    background: linear-gradient(90deg, transparent, #57def4, transparent);
    animation: context-progress 1.2s ease-in-out infinite;
}

@keyframes context-progress {
    0% { transform: translateX(-40%); opacity: .4; }
    50% { opacity: 1; }
    100% { transform: translateX(40%); opacity: .4; }
}

/* Java 上下文未就绪时的统一状态面板：不挂载三维，避免旧资源残留 */
.context-gate {
    display: grid;
    place-items: center;
    min-height: 0;
    padding: 32px;
    overflow: auto;
}

.gate-ghost {
    height: 28px;
    padding: 0 12px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    font-size: 12px;
    cursor: pointer;
}

.gate-ghost:hover {
    border-color: #57def4;
    color: #e8f0fa;
}

.workspace-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border-bottom: 1px solid var(--studio-border);
    background: linear-gradient(180deg, rgba(15, 26, 42, .98), rgba(10, 17, 29, .94));
    z-index: 5
}

.brand-button {
    height: 34px;
    width: 142px;
    border: 0;
    border-right: 1px solid var(--studio-border);
    background: transparent;
    color: #e8f0fa;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    cursor: pointer;
    font: 12px Bahnschrift;
    letter-spacing: .12em
}

.brand-glyph {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    border: 1px solid rgba(87, 222, 244, .5);
    border-radius: 4px;
    background: linear-gradient(145deg, rgba(87, 222, 244, .15), transparent);
    color: #57def4;
    font-weight: 800
}

.project-identity {
    height: 100%;
    min-width: 220px;
    padding: 9px 18px;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--studio-border)
}

.project-identity span {
    font: 8px Bahnschrift;
    letter-spacing: .16em;
    color: #7c93ab
}

.project-identity strong {
    font-size: 12px;
    margin-top: 2px
}

/* 顶栏轻量项目切换：外观与项目身份块一致，仅多一个下拉箭头 */
.project-switch {
    height: 100%;
}

.project-identity-btn {
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
}

.project-identity-btn strong {
    display: flex;
    align-items: center;
    gap: 4px;
}

.command-trigger {
    width: min(260px, 20vw);
    min-width: 120px;
    flex: 0 1 auto;
    height: 30px;
    margin-left: 2px;
    padding: 0 10px;
    border: 1px solid #304760;
    background: #0d1726;
    color: #7c93ab;
    display: flex;
    align-items: center;
    gap: 9px;
    cursor: pointer;
    text-align: left
}

.command-trigger span {
    flex: 1;
    font-size: 11px
}

.command-trigger kbd,
.command-list kbd {
    font: 9px Bahnschrift;
    color: #596159;
    border: 1px solid #313832;
    padding: 2px 5px
}

.header-tools {
    margin-left: auto;
    height: 100%;
    display: flex;
    align-items: center;
    padding-right: 8px
}

.header-tools button {
    height: 32px;
    min-width: 34px;
    margin: 0 2px;
    border: 1px solid transparent;
    background: transparent;
    color: #788178;
    cursor: pointer
}

.header-tools button:hover,
.header-tools button.active {
    color: #e8f0fa;
    background: #16263a;
    border-color: #304760
}

.header-tools .export-button {
    padding: 0 11px;
    display: flex;
    align-items: center;
    gap: 6px;
    border-color: rgba(87, 222, 244, .5);
    color: #57def4
}

.tool-divider {
    height: 22px;
    width: 1px;
    background: #1e3149;
    margin: 0 5px
}

/* 工作模式段控件（设计稿 §4.3） */
.mode-seg {
    display: flex;
    height: 28px;
    margin-left: 4px;
    border: 1px solid #304760;
    border-radius: 4px;
    overflow: hidden;
    background: rgba(10, 17, 29, .6);
}

.mode-seg button {
    padding: 0 11px;
    border: 0;
    border-right: 1px solid #1e3149;
    background: transparent;
    color: #7c93ab;
    font-size: 11.5px;
    cursor: pointer;
}

.mode-seg button:last-child { border-right: 0; }
.mode-seg button:hover { color: #e8f0fa; }
.mode-seg button.on {
    color: #57def4;
    background: rgba(87, 222, 244, .12);
    box-shadow: inset 0 -2px 0 #57def4;
}

.workspace-grid {
    min-height: 0;
    display: grid;
    grid-template-columns: 264px minmax(0, 1fr) 304px;
    /* 底部可拖高：--dock-h 由脚本维护，默认 296；虚拟孔切到 384 */
    grid-template-rows: minmax(0, 1fr) var(--dock-h, 296px);
    grid-template-areas: "left viewport right" "left bottom right";
    gap: 8px;
    padding: 8px;
}

.workspace-grid.no-left {
    grid-template-columns: minmax(0, 1fr) 304px;
    grid-template-areas: "viewport right" "bottom right"
}

.workspace-grid.no-right {
    grid-template-columns: 264px minmax(0, 1fr);
    grid-template-areas: "left viewport" "left bottom"
}

.workspace-grid.no-left.no-right {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: "viewport" "bottom"
}

.workspace-grid.no-bottom {
    grid-template-rows: minmax(0, 1fr);
    grid-template-areas: "left viewport right"
}

.workspace-grid.no-left.no-bottom {
    grid-template-areas: "viewport right"
}

.workspace-grid.no-right.no-bottom {
    grid-template-areas: "left viewport"
}

.workspace-grid.no-left.no-right.no-bottom {
    grid-template-areas: "viewport"
}

.left-dock {
    grid-area: left;
    border: 1px solid #1e3149;
    border-radius: 4px;
    overflow: hidden;
}

.right-dock {
    grid-area: right;
    border: 1px solid #1e3149;
    border-radius: 4px;
    overflow: hidden;
}

.bottom-dock {
    position: relative;
    grid-area: bottom;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid #1e3149;
    border-radius: 4px;
    overflow: hidden;
    background: #0d1726;
}

.dock-inner {
    flex: 1;
    min-height: 0;
}

/* 底部分析区拖高手柄：6px 热区 + 2px 可视线 */
.dock-resizer {
    position: absolute;
    left: 0;
    right: 0;
    top: -3px;
    z-index: 6;
    height: 7px;
    cursor: ns-resize;
}

.dock-resizer::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 2px;
    width: 46px;
    height: 2px;
    border-radius: 1px;
    transform: translateX(-50%);
    background: #304760;
    transition: background .15s ease;
}

.dock-resizer:hover::after {
    background: #57def4;
}

.viewport-shell {
    grid-area: viewport;
    position: relative;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: #070c15
}

.viewport-shell::after {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    box-shadow: inset 0 0 80px rgba(0, 0, 0, .35)
}

.viewport-ruler {
    position: absolute;
    z-index: 3;
    pointer-events: none;
    opacity: .45
}

.top-ruler {
    left: 25px;
    right: 0;
    top: 0;
    height: 7px;
    background: repeating-linear-gradient(90deg, #687068 0 1px, transparent 1px 25px)
}

.left-ruler {
    top: 25px;
    bottom: 0;
    left: 0;
    width: 7px;
    background: repeating-linear-gradient(#687068 0 1px, transparent 1px 25px)
}

.viewport-badge {
    position: absolute;
    z-index: 4;
    left: 15px;
    bottom: 14px;
    font: 8px Bahnschrift;
    letter-spacing: .14em;
    color: #778078;
    background: rgba(12, 16, 13, .78);
    padding: 6px 8px
}

.viewport-badge i {
    display: inline-block;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6d9873;
    margin-right: 6px
}

.status-bar {
    display: flex;
    align-items: center;
    gap: 22px;
    padding: 0 12px;
    background: #0a111d;
    border-top: 1px solid #1e3149;
    color: #7c93ab;
    font: 8px Bahnschrift;
    letter-spacing: .1em
}

.status-bar i {
    display: inline-block;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    margin-right: 5px
}

.status-bar i.online {
    background: #60d5a2
}

.cursor-coords {
    color: #9aa39a;
    font-family: Consolas, monospace;
    letter-spacing: .02em
}

.status-context {
    color: #57def4;
    letter-spacing: .04em
}

.scene-save-row {
    display: flex;
    gap: 10px
}

.scene-hint {
    margin: 10px 0 0;
    color: #8a938a;
    font-size: 12px
}

.scene-list {
    margin-top: 14px;
    max-height: 320px;
    overflow: auto;
    border-top: 1px solid #ebeef5
}

.scene-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 2px;
    border-bottom: 1px solid #f0f2f5
}

.scene-item-info strong {
    display: block;
    font-size: 13px;
    color: #303133
}

.scene-item-info small {
    color: #909399;
    font-size: 11px
}

.scene-item-actions {
    display: flex;
    gap: 6px
}

.section-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 8px
}

.section-meta {
    flex: 1;
    color: #606266;
    font-size: 12px
}

.section-chart {
    width: 100%;
    height: 460px;
    background: #101411
}

.section-empty {
    margin: 6px 0 0;
    color: #909399;
    font-size: 12px
}

.status-spacer {
    flex: 1
}

.command-list {
    display: flex;
    flex-direction: column;
    margin-top: 10px
}

.command-list button {
    height: 42px;
    border: 0;
    border-bottom: 1px solid #2a302b;
    background: transparent;
    color: #adb4ad;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 10px;
    text-align: left;
    cursor: pointer
}

.command-list button:hover {
    background: #1b211c;
    color: #e5e1d6
}

.command-list button span {
    flex: 1
}

@media(max-width:1000px) {
    .workspace-grid {
        grid-template-columns: 220px minmax(0, 1fr);
        grid-template-areas: "left viewport" "left bottom"
    }

    .right-dock {
        display: none
    }

    .project-identity {
        min-width: 160px
    }

    .command-trigger {
        display: none
    }

    .mode-seg {
        display: none
    }
}

/* ==================== 子组件主题对齐（保留原 DOM 结构与类名） ==================== */

.geo-workspace :deep(.resource-explorer),
.geo-workspace :deep(.inspector-panel),
.geo-workspace :deep(.analysis-dock) {
    background: #0d1726;
    border-color: #1e3149;
}

.geo-workspace :deep(.analysis-dock) {
    border-top: 0;
}

.geo-workspace :deep(.panel-heading),
.geo-workspace :deep(.panel-tabs),
.geo-workspace :deep(.tree-root),
.geo-workspace :deep(.tree-group),
.geo-workspace :deep(.tree-layer),
.geo-workspace :deep(.inspector-section),
.geo-workspace :deep(.selection-summary),
.geo-workspace :deep(.empty-selection) {
    border-color: #1e3149;
}

.geo-workspace :deep(.panel-kicker),
.geo-workspace :deep(.panel-heading > span),
.geo-workspace :deep(.source-note b),
.geo-workspace :deep(.tree-caret),
.geo-workspace :deep(.group-caret) {
    color: #57def4;
}

.geo-workspace :deep(.panel-heading h2),
.geo-workspace :deep(.selection-summary h3),
.geo-workspace :deep(.tree-root),
.geo-workspace :deep(.resource-name strong) {
    color: #e8f0fa;
}

.geo-workspace :deep(.panel-tabs button),
.geo-workspace :deep(.group-title),
.geo-workspace :deep(.tree-layer),
.geo-workspace :deep(.load-state),
.geo-workspace :deep(.section-title),
.geo-workspace :deep(.inspector-section label span) {
    color: #a9bed4;
}

.geo-workspace :deep(.panel-tabs button.active) {
    color: #e8f0fa;
}

.geo-workspace :deep(.panel-tabs button.active::after) {
    background: #57def4;
}

.geo-workspace :deep(.resource-group),
.geo-workspace :deep(.source-note),
.geo-workspace :deep(.local-note),
.geo-workspace :deep(.layer-editor) {
    background: #111d2e;
    border-color: #1e3149;
}

.geo-workspace :deep(.group-title) {
    background: transparent;
    border-bottom-color: #1e3149;
}

.geo-workspace :deep(.resource-row) {
    border-top-color: #16263a;
}

.geo-workspace :deep(.resource-row:hover) {
    background: #16263a;
    color: #e8f0fa;
}

.geo-workspace :deep(.resource-row.selected),
.geo-workspace :deep(.strata-row.active) {
    background: rgba(87, 222, 244, .08);
}

.geo-workspace :deep(.dock-tabs) {
    border-bottom-color: #1e3149;
    background: #0a111d;
}

.geo-workspace :deep(.dock-tabs button) {
    border-right-color: #16263a;
    color: #7c93ab;
}

.geo-workspace :deep(.dock-tabs button.active) {
    color: #57def4;
    background: rgba(87, 222, 244, .07);
    box-shadow: inset 0 2px #57def4;
}

.geo-workspace :deep(.dock-content) {
    background: #0d1726;
}

.geo-workspace :deep(.metric),
.geo-workspace :deep(.analysis-summary),
.geo-workspace :deep(.records-column),
.geo-workspace :deep(.borehole-brief) {
    background: #111d2e;
    border-left-color: #57def4;
}

.geo-workspace :deep(.metric span),
.geo-workspace :deep(.metric small),
.geo-workspace :deep(.summary-cell small) {
    color: #7c93ab;
}

.geo-workspace :deep(.metric strong),
.geo-workspace :deep(.summary-cell b) {
    color: #e8f0fa;
}

.geo-workspace :deep(.records-head),
.geo-workspace :deep(.record-row),
.geo-workspace :deep(.borehole-brief > div) {
    border-color: #1e3149;
}

.geo-workspace :deep(.el-slider__bar) {
    background-color: #57def4;
}

.geo-workspace :deep(.el-switch.is-checked .el-switch__core) {
    background-color: #2ec9e6;
    border-color: #2ec9e6;
}
</style>
