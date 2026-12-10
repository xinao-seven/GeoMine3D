<template>
    <main class="overview-page" data-testid="overview-page" :data-context-key="context.contextKey"
        :data-source="context.context.source" :data-ready="stageReady ? '1' : '0'">
        <!-- 版本解析/切换时的 2px 顶部进度条（设计稿 §4.2） -->
        <div v-if="context.loading || dataLoading" class="context-progress" aria-hidden="true"></div>

        <header class="overview-header">
            <button class="brand-button" type="button" @click="router.push(projectsLink())" title="返回项目中心">
                <span class="brand-glyph">G</span>
                <span class="brand-copy"><b>GEOMINE</b><small>PHASE II · OVERVIEW</small></span>
            </button>

            <div class="project-identity">
                <span>ACTIVE PROJECT</span>
                <div class="project-line">
                    <strong>{{ projectName }}</strong>
                    <SourceBadge />
                </div>
            </div>

            <!-- 项目切换：同一 Java 后端下的其它项目；版本由右侧 VersionSelector 切换 -->
            <label v-if="projects.length > 1" class="project-switch" title="切换项目（保持当前页面）">
                <span>项目</span>
                <select :value="String(context.projectId || '')" @change="onProjectChange">
                    <option v-for="item in projects" :key="item.id" :value="String(item.id)">
                        {{ item.name }}（project {{ item.id }}）
                    </option>
                </select>
            </label>

            <VersionSelector v-if="context.isJava && !context.isLocal" />

            <div class="header-spacer"></div>
            <div class="header-actions">
                <button type="button" class="ghost-button" :class="{ 'is-on': isFullscreen }"
                    :title="isFullscreen ? '退出全屏' : '全屏演示'" @click="toggleFullscreen">
                    {{ isFullscreen ? '退出全屏' : '全屏' }}
                </button>
                <button type="button" class="ghost-button" :disabled="!context.isJava" title="按 fig5-4 ~ fig5-8 预设出图"
                    @click="openThesis">
                    论文出图
                </button>
                <button type="button" class="primary-button" @click="openWorkspace()">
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

        <!-- 非 Java：总览需要版本资产/钻孔快照，明确说明而不是伪造数字 -->
        <section v-else-if="!context.isJava" class="state-wrap">
            <StatePanel kind="empty" title="总览需要 Java 项目与 READY 版本"
                message="当前为夹具/历史项目上下文：可以进入分析工作台查看冻结 B—B′ 剖面，但指标、资产与版本动态需要 Java 正式接口。">
                <template #actions>
                    <button type="button" class="state-ghost" @click="openWorkspace()">进入分析工作台</button>
                    <button type="button" class="state-ghost" @click="router.push(projectsLink())">返回项目中心</button>
                </template>
            </StatePanel>
        </section>

        <template v-else>
            <section class="overview-grid">
                <!-- ==================== 左栏：KPI + 版本卡 + 资产清单 ==================== -->
                <aside class="overview-left">
                    <div class="kpi-grid">
                        <button v-for="kpi in kpis" :key="kpi.label" type="button" class="kpi-card"
                            :class="{ accent: kpi.accent }" :title="kpi.title" @click="kpi.action?.()">
                            <span>{{ kpi.label }}</span>
                            <b>{{ kpi.value }}<small v-if="kpi.unit">{{ kpi.unit }}</small></b>
                            <small>{{ kpi.hint }}</small>
                        </button>
                    </div>

                    <section class="panel version-card">
                        <header class="panel-head">
                            <span>VERSION CONTEXT</span>
                            <SourceBadge :source="context.context.source" />
                        </header>
                        <div class="v-head">
                            <div>
                                <b>{{ context.versionNoLabel }}</b>
                                <small>project {{ context.projectId }} · version {{ context.versionId }}</small>
                            </div>
                            <span class="v-state" :class="stateClass">{{ versionStateText }}</span>
                        </div>
                        <dl>
                            <div><dt>发布指针</dt><dd>{{ context.isActiveVersion ? 'ACTIVE · 活动版本' : '历史版本 · 只读' }}</dd></div>
                            <div><dt>坐标系</dt><dd>{{ crsText }}</dd></div>
                            <div><dt>竖向显示</dt><dd>{{ zScaleText }}（只影响显示）</dd></div>
                            <div><dt>版本总数</dt><dd>{{ versionCountText }}</dd></div>
                            <div><dt>最近发布</dt><dd>{{ latestPublishText }}</dd></div>
                            <div><dt>包清单</dt><dd class="mono">{{ shortHash(snapshot?.version.packageManifestSha256) }}</dd></div>
                            <div><dt>钻孔快照</dt><dd class="mono">{{ shortHash(snapshot?.version.boreholeSnapshotSha256) }}</dd></div>
                            <div><dt>原点</dt><dd class="mono small">{{ originText }}</dd></div>
                        </dl>
                        <button type="button" class="link-button" @click="openModeling">建模任务 →</button>
                    </section>

                    <section class="panel asset-panel">
                        <header class="panel-head">
                            <span>ASSETS / LAYERS</span>
                            <small>{{ assets.length }} 个对象</small>
                        </header>
                        <div class="asset-list">
                            <button v-for="asset in assets" :key="asset.id" type="button" class="asset-row"
                                :class="{ selected: selectedCode === asset.code }" @click="selectAsset(asset.code)">
                                <i class="swatch" :style="{ background: asset.colorHex || '#8b99a8' }"></i>
                                <span class="asset-name">{{ asset.name }}</span>
                                <span class="asset-code">{{ asset.code }}</span>
                                <span v-if="asset.sharedGeometry" class="shared-tag" title="与其他对象共享几何">SHARED</span>
                            </button>
                            <p v-if="!assets.length" class="panel-note">当前版本没有登记资产。</p>
                        </div>
                        <footer class="asset-foot">
                            <span class="ok-dot"></span>
                            <span>{{ loadedAssetCount }} / {{ assets.length }} 已渲染</span>
                            <span class="mono">{{ totalTrianglesText }}</span>
                        </footer>
                    </section>
                </aside>

                <!-- ==================== 中栏：三维模型舞台 ==================== -->
                <section class="panel model-panel">
                    <header class="panel-head">
                        <span>MODEL STAGE · 三维总览</span>
                        <small>{{ stageStatusText }}</small>
                    </header>
                    <div class="stage-shell">
                        <ModelStage ref="stageRef" :assets="assets" :version="snapshot?.version ?? context.version"
                            theme="dark" :show-grid="false" :show-edges="false" @ready="onStageReady"
                            @progress="onStageProgress" @error="onStageError" @select="selectAsset" />

                        <div class="stage-tools">
                            <button type="button" class="chip" :class="{ on: activeView === 'iso' }"
                                @click="setView('iso')"><span class="k">VIEW</span> 等轴</button>
                            <button type="button" class="chip" :class="{ on: activeView === 'front' }"
                                @click="setView('front')"><span class="k">VIEW</span> 正视</button>
                            <button type="button" class="chip" :class="{ on: activeView === 'top' }"
                                @click="setView('top')"><span class="k">VIEW</span> 俯视</button>
                            <span class="chip static"><span class="k">Z</span> {{ zScaleText }} 显示</span>
                        </div>

                        <div class="stage-tag">SCENE / PERSPECTIVE<b>{{ assets.length }} OBJECTS</b></div>

                        <!-- 层位图例：颜色与资产清单共用 catalog colorHex -->
                        <div v-if="assets.length" class="stage-legend">
                            <h4>STRATA LEGEND · {{ assets.length }}</h4>
                            <div class="legend-grid">
                                <button v-for="asset in assets" :key="asset.id" type="button" class="legend-item"
                                    :class="{ selected: selectedCode === asset.code }"
                                    @click="selectAsset(asset.code)">
                                    <i :style="{ background: asset.colorHex || '#8b99a8' }"></i>
                                    <span>{{ asset.name }}</span>
                                </button>
                            </div>
                        </div>

                        <div class="stage-foot">
                            <span>SOURCE <b>{{ context.isJava ? `JAVA · ${context.versionNoLabel}` : context.sourceText }}</b></span>
                            <span class="sep"></span>
                            <span>ASSETS <b>{{ assets.length }}/{{ assets.length }}</b></span>
                            <span class="sep"></span>
                            <span>HOLES <b>{{ boreholes.length }}</b></span>
                            <span class="sep"></span>
                            <span style="margin-left:auto">UPDATED <b>{{ sealedText }}</b></span>
                        </div>
                    </div>
                </section>

                <!-- ==================== 右栏：图表与统计 ==================== -->
                <aside class="overview-right">
                    <section class="panel chart-panel">
                        <header class="panel-head">
                            <span>BOREHOLE SEGMENTS</span>
                            <small>{{ segmentCount }} 段</small>
                        </header>
                        <div ref="thicknessChartRef" class="chart-box" data-testid="overview-thickness-chart"></div>
                        <p class="panel-note">
                            层段厚度按 <b>bottomDepthM − topDepthM</b> 统计；数据来自当前版本的钻孔快照。
                            平均 {{ averageThicknessText }}，范围 {{ thicknessRangeText }}。
                        </p>
                    </section>

                    <section class="panel chart-panel">
                        <header class="panel-head">
                            <span>COLLAR ELEVATION</span>
                            <small>{{ boreholes.length }} 孔</small>
                        </header>
                        <div ref="elevationChartRef" class="chart-box" data-testid="overview-elevation-chart"></div>
                        <p class="panel-note">孔口高程分布（真实标高，米）；与 3D 竖向显示倍率无关。</p>
                    </section>

                    <section class="panel chart-panel">
                        <header class="panel-head"><span>SECTION B—B′</span><small>同源 3D + 2D</small></header>
                        <dl class="mini-stats">
                            <div><dt>剖面对象</dt><dd>{{ assets.length }}</dd></div>
                            <div><dt>钻孔 / 层段</dt><dd>{{ boreholes.length }} / {{ segmentCount }}</dd></div>
                            <div><dt>表现孔深</dt><dd>{{ maxDepthText }}</dd></div>
                            <div><dt>版本资产</dt><dd>{{ assets.length }} / {{ assets.length }} render GLB</dd></div>
                        </dl>
                        <button type="button" class="link-button" @click="openWorkspace('section')">
                            打开剖面填充 →
                        </button>
                    </section>
                </aside>
            </section>

            <!-- ==================== 底部动态 ==================== -->
            <footer class="activity-bar">
                <div class="activity-hd">
                    <span>ACTIVITY</span>
                    <small>版本与任务动态</small>
                </div>
                <div class="feed">
                    <div v-for="(item, index) in activities" :key="item.key" class="feed-item"
                        :class="{ hot: index === 0 }">
                        <span class="feed-time">{{ item.time }}</span>
                        <span class="feed-text">{{ item.text }}</span>
                        <span class="feed-meta" :class="item.tone">{{ item.meta }}</span>
                    </div>
                    <div v-if="!activities.length" class="feed-empty">暂无版本发布记录</div>
                </div>
                <span class="activity-note">指标与图表读取当前版本接口；本页不缓存旧版本响应。</span>
            </footer>
        </template>
    </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as echarts from 'echarts'
import ModelStage from '@/components/overview/ModelStage.vue'
import SourceBadge from '@/components/common/SourceBadge.vue'
import VersionSelector from '@/components/common/VersionSelector.vue'
import StatePanel from '@/components/common/StatePanel.vue'
import { useProjectContext } from '@/composables/useProjectContext'
import { loadOverviewSnapshot, type JavaPublication, type OverviewSnapshot } from '@/api/overview'
import { listJavaProjects, type JavaProjectInfo } from '@/api/javaClient'
import { modelingLink, overviewLink, projectsLink, thesisLink, workspaceLink } from '@/router/links'
import type { WorkspaceDock } from '@/stores/workspaceStore'

/**
 * 总览大屏（二期 U03）。
 *
 * 数据全部来自当前 `source + projectId + versionId`：
 * - 左栏指标 = 版本资产 + 钻孔快照 + 版本列表；
 * - 中栏模型 = 依次下载当前版本 render GLB（复用 StratumModelLoader）；
 * - 右栏图表 = 层段厚度 / 孔口高程分布（ECharts）；
 * - 底部动态 = version-publications + 版本 sealedAt。
 *
 * 版本切换：上下文 store 先把 ready 置 false 并 abort 在途请求，本页再用
 * `requestSeq` 丢弃迟到响应，保证旧版本指标不会回填新版本。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })

const snapshot = ref<OverviewSnapshot | null>(null)
const dataLoading = ref(false)
const dataError = ref('')
const stageReady = ref(false)
const stageErrorText = ref('')
const stageProgress = ref({ loaded: 0, total: 0, name: '' })
const selectedCode = ref('')
const activeView = ref<'iso' | 'front' | 'top'>('iso')
const isFullscreen = ref(false)
const projects = ref<JavaProjectInfo[]>([])
const stageRef = ref<InstanceType<typeof ModelStage> | null>(null)
const thicknessChartRef = ref<HTMLDivElement>()
const elevationChartRef = ref<HTMLDivElement>()
let thicknessChart: echarts.ECharts | null = null
let elevationChart: echarts.ECharts | null = null
let requestSeq = 0

const assets = computed(() =>
    [...(snapshot.value?.assets ?? [])].sort((a, b) => a.layerIndex - b.layerIndex))
const boreholes = computed(() => snapshot.value?.boreholes ?? [])
const publications = computed(() => snapshot.value?.publications ?? [])

const projectName = computed(() => {
    if (context.project?.name) return context.project.name
    const routeId = String(route.params.projectId ?? '')
    if (routeId === 'local') return '本地演示工作区'
    return `项目 ${routeId || '—'}`
})

const crsText = computed(() => context.project?.crsKey || snapshot.value?.version.crsKey || '—')
const zScaleText = computed(() => `${snapshot.value?.version.displayZScale ?? context.version?.displayZScale ?? 20}×`)
const originText = computed(() => {
    const origin = snapshot.value?.version.originM ?? context.version?.originM
    if (!origin) return '—'
    return `${origin.x.toFixed(3)}, ${origin.y.toFixed(3)}, ${origin.z.toFixed(3)} m`
})

const versionCountText = computed(() => {
    const total = snapshot.value?.versions.length ?? context.versions.length
    if (!total) return `${context.versionNoLabel}（列表不可用）`
    return `${total} 个 READY 版本 · 当前 ${context.versionNoLabel}`
})
const versionStateText = computed(() => {
    const state = snapshot.value?.version.state || context.versionState
    return state && state !== '—' ? state : 'READY'
})
const stateClass = computed(() => versionStateText.value === 'READY' ? 'ok' : 'warn')

const sortedPublications = computed(() =>
    [...publications.value].sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt))))
const latestPublication = computed<JavaPublication | null>(() => sortedPublications.value[0] ?? null)
const latestPublishText = computed(() => {
    if (latestPublication.value) return formatTime(latestPublication.value.publishedAt)
    const sealed = snapshot.value?.version.sealedAt
    return sealed ? formatTime(sealed) : '—'
})
const sealedText = computed(() => {
    const sealed = snapshot.value?.version.sealedAt
    return sealed ? formatTime(sealed) : '—'
})

const segmentCount = computed(() =>
    boreholes.value.reduce((sum, hole) => sum + (hole.segments?.length ?? 0), 0))
const stratumCount = computed(() => new Set(assets.value.map(asset => asset.name)).size)
const loadedAssetCount = computed(() => stageReady.value ? assets.value.length : stageProgress.value.loaded)
const totalTrianglesText = computed(() => {
    // 资产接口不返回三角形数；用“对象数 × 已渲染”给出可信进度，不伪造 TRI 数字
    return `${assets.value.length} OBJ`
})

const kpis = computed(() => [
    {
        label: '地质对象', value: String(assets.value.length || '—'), unit: '个',
        hint: '按 catalog 层序登记', accent: true,
        title: '点击高亮资产清单', action: () => scrollToAssets(),
    },
    {
        label: '地层单元', value: String(stratumCount.value || '—'), unit: '层',
        hint: '按资产层名去重', title: '按层名去重',
    },
    {
        label: '实测钻孔', value: String(boreholes.value.length || '—'), unit: '孔',
        hint: '版本钻孔快照', title: '打开工作台剖面', action: () => openWorkspace('section'),
    },
    {
        label: '钻孔层段', value: String(segmentCount.value || '—'), unit: '段',
        hint: '可逐段追溯 sourceRef', title: '打开工作台剖面', action: () => openWorkspace('section'),
    },
])

const averageThickness = computed(() => {
    const values = allThicknesses()
    if (!values.length) return 0
    return values.reduce((sum, value) => sum + value, 0) / values.length
})
const averageThicknessText = computed(() => averageThickness.value ? `${averageThickness.value.toFixed(2)} m` : '—')
const thicknessRangeText = computed(() => {
    const values = allThicknesses()
    if (!values.length) return '—'
    return `${Math.min(...values).toFixed(2)}–${Math.max(...values).toFixed(2)} m`
})
const maxDepthText = computed(() => {
    const max = boreholes.value.reduce((value, hole) => Math.max(value, hole.totalDepthM || 0), 0)
    return max ? `${max.toFixed(2)} m` : '—'
})

const stageStatusText = computed(() => {
    if (stageErrorText.value) return '模型不可用 · 指标仍可用'
    if (!stageReady.value) return stageProgress.value.total
        ? `加载 ${stageProgress.value.loaded}/${stageProgress.value.total}`
        : '等待版本资产'
    return `${assets.value.length} 对象 · ${zScaleText.value}`
})

/** 底部动态：发布履历优先，其次版本 sealedAt；同一版本只保留最新一条 */
const activities = computed(() => {
    const items: Array<{ key: string; time: string; text: string; meta: string; tone: string; sort: string }> = []
    const seen = new Set<string>()
    for (const pub of sortedPublications.value) {
        const text = pub.action === 'ROLLBACK'
            ? `回滚到 v${pub.toVersionId}`
            : `v${pub.toVersionId} 发布为 READY 活动版本`
        items.push({
            key: `pub-${pub.id}`,
            time: formatTime(pub.publishedAt),
            text,
            meta: `${pub.action} · project ${pub.projectId}`,
            tone: 'ok',
            sort: String(pub.publishedAt),
        })
        seen.add(String(pub.toVersionId))
    }
    for (const version of snapshot.value?.versions ?? []) {
        if (seen.has(String(version.id))) continue
        const at = version.sealedAt || context.project?.updatedAt || ''
        items.push({
            key: `ver-${version.id}`,
            time: at ? formatTime(at) : '—',
            text: `v${version.versionNo ?? version.id} 密封为 ${version.state}`,
            meta: version.label || '版本登记',
            tone: 'muted',
            sort: at,
        })
    }
    return items.sort((a, b) => b.sort.localeCompare(a.sort)).slice(0, 4)
})

const stateKind = computed(() => {
    switch (context.error?.kind) {
        case 'forbidden': return 'forbidden' as const
        case 'unauthorized': return 'unauthorized' as const
        case 'not-found': return 'notfound' as const
        default: return 'error' as const
    }
})

// ==================== 数据加载 ====================

async function loadData() {
    if (!context.isJava || !context.ready) return
    const seq = ++requestSeq
    dataLoading.value = true
    dataError.value = ''
    try {
        const next = await loadOverviewSnapshot()
        if (seq !== requestSeq) return
        snapshot.value = next
        if (!selectedCode.value && next.assets.length) selectedCode.value = next.assets[0].code
        await nextTick()
        renderCharts()
    } catch (err) {
        if (seq !== requestSeq) return
        if ((err as Error)?.name === 'AbortError') return
        snapshot.value = null
        dataError.value = err instanceof Error ? err.message : String(err)
    } finally {
        if (seq === requestSeq) dataLoading.value = false
    }
}

async function loadProjects() {
    if (!context.isJava) return
    try {
        projects.value = await listJavaProjects()
    } catch {
        // 项目切换是增强功能；列表失败不影响当前项目总览
        projects.value = []
    }
}

watch(() => [context.contextKey, context.ready] as const, ([, ready]) => {
    if (!ready) {
        // 切版本/切项目：先清空旧指标与旧模型，避免旧响应闪回
        requestSeq += 1
        snapshot.value = null
        stageReady.value = false
        stageErrorText.value = ''
        stageProgress.value = { loaded: 0, total: 0, name: '' }
        dataError.value = ''
        return
    }
    void loadData()
    void loadProjects()
}, { immediate: true })

// ==================== ECharts ====================

function allThicknesses() {
    return boreholes.value.flatMap(hole =>
        (hole.segments ?? []).map(segment => segment.thicknessM ?? (segment.bottomDepthM - segment.topDepthM)))
}

function histogram(values: number[], binCount = 8) {
    if (!values.length) return { labels: [] as string[], counts: [] as number[] }
    const min = Math.min(...values)
    const max = Math.max(...values)
    const span = Math.max(max - min, 1e-6)
    const step = span / binCount
    const counts = new Array(binCount).fill(0)
    for (const value of values) {
        const index = Math.min(binCount - 1, Math.floor((value - min) / step))
        counts[index] += 1
    }
    const labels = counts.map((_, index) => {
        const start = min + step * index
        const end = start + step
        return `${start.toFixed(1)}–${end.toFixed(1)}`
    })
    return { labels, counts }
}

function baseChartOption(title: string, unit: string) {
    return {
        animation: false,
        backgroundColor: 'transparent',
        grid: { left: 42, right: 12, top: 26, bottom: 30 },
        tooltip: {
            trigger: 'axis',
            backgroundColor: '#0e1a29',
            borderColor: '#304760',
            textStyle: { color: '#e8f0fa', fontSize: 11 },
        },
        xAxis: {
            type: 'category',
            axisLabel: { color: '#7c93ab', fontSize: 9, interval: 0, rotate: 24 },
            axisLine: { lineStyle: { color: '#304760' } },
            axisTick: { show: false },
        },
        yAxis: {
            type: 'value',
            name: unit,
            nameTextStyle: { color: '#7c93ab', fontSize: 9 },
            axisLabel: { color: '#7c93ab', fontSize: 9 },
            splitLine: { lineStyle: { color: 'rgba(48,71,96,.55)' } },
        },
        series: [{
            name: title,
            type: 'bar',
            barMaxWidth: 18,
            itemStyle: { color: '#57def4', opacity: 0.82, borderRadius: [1, 1, 0, 0] },
            data: [] as number[],
        }],
    }
}

function renderCharts() {
    if (thicknessChartRef.value) {
        if (!thicknessChart) thicknessChart = echarts.init(thicknessChartRef.value)
        const values = allThicknesses()
        const { labels, counts } = histogram(values, 8)
        const option = baseChartOption('层段数', '段')
        ;(option.xAxis as any).data = labels
        option.series[0].data = counts
        thicknessChart.setOption(option, true)
    }
    if (elevationChartRef.value) {
        if (!elevationChart) elevationChart = echarts.init(elevationChartRef.value)
        const values = boreholes.value.map(hole => hole.collarZM)
        const { labels, counts } = histogram(values, 8)
        const option = baseChartOption('孔数', '孔')
        ;(option.xAxis as any).data = labels
        option.series[0].data = counts
        option.series[0].itemStyle.color = '#9b8cff'
        const elevationAxis = option.yAxis as any
        elevationAxis.name = '孔数'
        elevationChart.setOption(option, true)
    }
}

let resizeObserver: ResizeObserver | null = null

function observeCharts() {
    if (typeof ResizeObserver === 'undefined') return
    resizeObserver = new ResizeObserver(() => {
        thicknessChart?.resize()
        elevationChart?.resize()
    })
    if (thicknessChartRef.value) resizeObserver.observe(thicknessChartRef.value)
    if (elevationChartRef.value) resizeObserver.observe(elevationChartRef.value)
}

// ==================== 交互 ====================

function onStageReady() {
    stageReady.value = true
    stageErrorText.value = ''
}

function onStageProgress(payload: { loaded: number; total: number; name: string }) {
    stageProgress.value = payload
}

function onStageError(message: string) {
    stageErrorText.value = message
    stageReady.value = false
}

function setView(view: 'iso' | 'front' | 'top') {
    activeView.value = view
    stageRef.value?.applyPreset(view)
}

function selectAsset(code: string) {
    selectedCode.value = code
}

function scrollToAssets() {
    document.querySelector('.asset-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function onProjectChange(event: Event) {
    const value = (event.target as HTMLSelectElement).value
    if (value && value !== String(context.projectId || '')) {
        router.push(overviewLink(value, null))
    }
}

async function toggleFullscreen() {
    try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
    } catch {
        // 浏览器不允许（如 iframe）时保持原布局，不报错打断演示
    }
}

function onFullscreenChange() {
    isFullscreen.value = Boolean(document.fullscreenElement)
    // 全屏尺寸变化由 ModelStage 的 ResizeObserver 接管；图表需要手动 resize
    nextTick(() => {
        thicknessChart?.resize()
        elevationChart?.resize()
    })
}

function openWorkspace(mode?: WorkspaceDock) {
    const version = context.isJava ? context.versionId : null
    const base = workspaceLink(String(route.params.projectId ?? ''), version)
    router.push(mode ? `${base}${version ? '&' : '?'}mode=${mode}` : base)
}

function openModeling() {
    router.push(modelingLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function openThesis() {
    if (!context.isJava) return
    router.push(thesisLink(String(route.params.projectId ?? ''), 'fig5-4', context.versionId))
}

function handleStateAction() {
    if (context.error?.kind === 'forbidden' || context.error?.kind === 'not-found') {
        router.push(projectsLink())
        return
    }
    void context.retry()
}

// ==================== 工具 ====================

function shortHash(hash?: string | null) {
    if (!hash) return '—'
    return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash
}

function formatTime(value: string) {
    if (!value) return '—'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    return date.toLocaleString('zh-CN', { hour12: false })
}

onMounted(() => {
    document.addEventListener('fullscreenchange', onFullscreenChange)
    observeCharts()
})

onUnmounted(() => {
    requestSeq += 1
    document.removeEventListener('fullscreenchange', onFullscreenChange)
    resizeObserver?.disconnect()
    resizeObserver = null
    thicknessChart?.dispose()
    thicknessChart = null
    elevationChart?.dispose()
    elevationChart = null
})
</script>

<style scoped>
.overview-page {
    --bg-0: #070c15;
    --bg-1: #0a111d;
    --bg-2: #111d2e;
    --bg-3: #16263a;
    --line-1: #1e3149;
    --line-2: #304760;
    --t1: #e8f0fa;
    --t2: #a9bed4;
    --t3: #7c93ab;
    --accent: #57def4;
    --ok: #60d5a2;
    --warn: #f4c46b;
    --mono: 'JetBrains Mono', ui-monospace, Consolas, monospace;
    width: 100vw;
    height: 100vh;
    display: grid;
    grid-template-rows: 64px minmax(0, 1fr) auto;
    background: var(--bg-0);
    color: var(--t1);
    font-family: Inter, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
    overflow: hidden;
}

.context-progress {
    position: fixed;
    inset: 0 0 auto;
    height: 2px;
    z-index: 20;
    background: linear-gradient(90deg, transparent, var(--accent), transparent);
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
    padding: 0 20px;
    border-bottom: 1px solid var(--line-2);
    background: linear-gradient(180deg, rgba(13, 22, 36, .96), rgba(10, 17, 29, .9));
}

.brand-button {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 0 14px 0 0;
    border: 0;
    border-right: 1px solid var(--line-1);
    background: transparent;
    color: var(--t1);
    cursor: pointer;
    text-align: left;
}

.brand-glyph {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 1px solid rgba(87, 222, 244, .55);
    border-radius: 4px;
    background: linear-gradient(145deg, rgba(87, 222, 244, .16), rgba(87, 222, 244, .02));
    color: var(--accent);
    font: 700 14px/1 var(--mono);
    box-shadow: inset 0 0 12px rgba(87, 222, 244, .18);
}

.brand-copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.brand-copy b {
    font-size: 13px;
    letter-spacing: .16em;
}

.brand-copy small {
    color: var(--t3);
    font: 500 8.5px/1.2 var(--mono);
    letter-spacing: .14em;
}

.project-identity {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 190px;
    max-width: 340px;
    padding-right: 10px;
}

.project-identity > span {
    color: var(--t3);
    font: 600 9px/1.2 var(--mono);
    letter-spacing: .16em;
}

.project-line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.project-line strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    font-weight: 600;
}

.project-switch {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--t3);
    font-size: 10px;
}

.project-switch select {
    height: 30px;
    max-width: 220px;
    padding: 0 8px;
    border: 1px solid var(--line-2);
    border-radius: 3px;
    background: var(--bg-2);
    color: var(--t1);
    font-size: 11px;
}

.header-spacer { flex: 1; }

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
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--t2);
}

.ghost-button:hover:not(:disabled),
.ghost-button.is-on {
    border-color: var(--accent);
    color: var(--t1);
    background: rgba(87, 222, 244, .1);
}

.ghost-button:disabled {
    opacity: .45;
    cursor: not-allowed;
}

.primary-button {
    border: 1px solid transparent;
    background: linear-gradient(90deg, #57def4, #43c9d8);
    color: #04121a;
    font-weight: 600;
}

.primary-button:hover { filter: brightness(1.06); }

.state-wrap {
    display: grid;
    place-items: center;
    padding: 40px;
    overflow: auto;
}

.overview-grid {
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(260px, 3fr) minmax(0, 6fr) minmax(280px, 3fr);
    gap: 16px;
    padding: 16px 20px 12px;
    overflow: hidden;
}

.overview-left,
.overview-right {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
}

.panel {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--line-1);
    border-radius: 4px;
    background: linear-gradient(180deg, rgba(20, 35, 54, .9), rgba(15, 26, 42, .92));
}

.panel-head {
    flex: none;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px 8px;
    color: var(--t3);
    font: 600 10px/1.2 var(--mono);
    letter-spacing: .14em;
}

.panel-head small {
    color: #55708c;
    letter-spacing: .04em;
    font-weight: 500;
}

.kpi-grid {
    flex: none;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.kpi-card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 11px 12px;
    border: 1px solid var(--line-1);
    border-radius: 4px;
    background: linear-gradient(160deg, rgba(28, 48, 72, .5), rgba(17, 29, 46, .35));
    color: var(--t1);
    text-align: left;
    cursor: pointer;
    overflow: hidden;
}

.kpi-card:hover { border-color: var(--line-2); }

.kpi-card.accent b { color: var(--accent); }

.kpi-card > span {
    color: var(--t3);
    font-size: 10px;
    letter-spacing: .06em;
}

.kpi-card b {
    font: 500 27px/1.05 var(--mono);
    font-variant-numeric: tabular-nums;
}

.kpi-card b small {
    margin-left: 3px;
    color: var(--t2);
    font-size: 11px;
    font-weight: 400;
}

.kpi-card > small {
    color: #55708c;
    font-size: 9px;
}

.version-card dl {
    margin: 0;
    padding: 4px 12px 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.version-card dl div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 11px;
}

.version-card dt {
    flex: none;
    color: var(--t3);
}

.version-card dd {
    margin: 0;
    color: #d7e6f5;
    text-align: right;
    word-break: break-all;
}

.version-card dd.mono,
.version-card dd.small {
    font-family: var(--mono);
    font-size: 9.5px;
}

.v-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 2px 12px 8px;
    padding: 9px 10px;
    border: 1px solid rgba(96, 213, 162, .25);
    border-radius: 4px;
    background: rgba(96, 213, 162, .05);
}

.v-head > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.v-head b {
    font: 500 20px/1 var(--mono);
}

.v-head small {
    color: var(--t3);
    font: 9px/1.4 var(--mono);
}

.v-state {
    margin-left: auto;
    padding: 3px 6px;
    border-radius: 2px;
    font: 600 9px/1 var(--mono);
    letter-spacing: .08em;
}

.v-state.ok {
    color: var(--ok);
    border: 1px solid rgba(96, 213, 162, .5);
}

.v-state.warn {
    color: var(--warn);
    border: 1px solid rgba(244, 196, 107, .45);
}

.link-button {
    margin: 0 12px 12px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
}

.asset-panel {
    flex: 1;
}

.asset-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 8px 8px;
}

.asset-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 27px;
    padding: 0 6px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--t2);
    font-size: 11.5px;
    text-align: left;
    cursor: pointer;
}

.asset-row:hover { background: var(--bg-3); color: var(--t1); }
.asset-row.selected { background: rgba(87, 222, 244, .1); color: var(--t1); box-shadow: inset 2px 0 0 var(--accent); }

.swatch {
    width: 9px;
    height: 9px;
    flex: none;
    border-radius: 2px;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .2);
}

.asset-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.asset-code {
    color: var(--t3);
    font: 9.5px/1 var(--mono);
}

.shared-tag {
    color: #8aa4bd;
    font: 8px/1 var(--mono);
    letter-spacing: .06em;
}

.asset-foot {
    flex: none;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 7px 12px;
    border-top: 1px solid var(--line-1);
    color: var(--t3);
    font-size: 10px;
}

.asset-foot .mono { margin-left: auto; font-family: var(--mono); }
.ok-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 6px rgba(96, 213, 162, .8); }

.model-panel {
    overflow: hidden;
}

.stage-shell {
    position: relative;
    flex: 1;
    min-height: 0;
}

.stage-tools {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 3;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 9px;
    border: 1px solid var(--line-2);
    border-radius: 3px;
    background: rgba(10, 17, 29, .78);
    color: var(--t2);
    font-size: 11px;
    cursor: pointer;
    backdrop-filter: blur(6px);
}

.chip:hover { color: var(--t1); border-color: var(--accent); }
.chip.on { color: var(--accent); border-color: rgba(87, 222, 244, .55); background: rgba(87, 222, 244, .1); }
.chip.static { cursor: default; color: var(--t3); }
.chip .k { color: var(--t3); font: 600 9px/1 var(--mono); letter-spacing: .08em; }

.stage-tag {
    position: absolute;
    top: 14px;
    right: 14px;
    z-index: 3;
    color: var(--t3);
    font: 600 9px/1.6 var(--mono);
    letter-spacing: .14em;
    text-align: right;
    pointer-events: none;
}

.stage-tag b { display: block; color: var(--t2); font-size: 10px; }

.stage-legend {
    position: absolute;
    left: 12px;
    bottom: 40px;
    z-index: 3;
    width: 214px;
    padding: 9px 10px;
    border: 1px solid var(--line-2);
    border-radius: 4px;
    background: rgba(8, 15, 26, .84);
    backdrop-filter: blur(8px);
}

.stage-legend h4 {
    margin: 0 0 7px;
    color: var(--t3);
    font: 600 9px/1 var(--mono);
    letter-spacing: .15em;
}

.legend-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 8px;
}

.legend-item {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    padding: 1px 0;
    border: 0;
    background: transparent;
    color: var(--t2);
    font-size: 10px;
    text-align: left;
    cursor: pointer;
}

.legend-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.legend-item.selected { color: var(--accent); }
.legend-item i { width: 8px; height: 8px; flex: none; border-radius: 1px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .2); }

.stage-foot {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 12px;
    height: 32px;
    padding: 0 12px;
    border-top: 1px solid var(--line-1);
    background: linear-gradient(180deg, rgba(8, 15, 26, .2), rgba(8, 15, 26, .85));
    color: var(--t3);
    font: 500 9.5px/1 var(--mono);
    letter-spacing: .08em;
}

.stage-foot b { color: var(--t2); font-weight: 500; }
.stage-foot .sep { width: 1px; height: 11px; background: var(--line-1); }

.chart-panel {
    flex: none;
}

.chart-box {
    height: 118px;
    min-height: 0;
}

.panel-note {
    margin: 0;
    padding: 4px 12px 10px;
    color: #55708c;
    font-size: 10px;
    line-height: 1.6;
}

.panel-note b { color: var(--t2); font-weight: 500; }

.mini-stats {
    margin: 0;
    padding: 2px 12px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.mini-stats div { display: flex; justify-content: space-between; gap: 10px; font-size: 11px; }
.mini-stats dt { color: var(--t3); }
.mini-stats dd { margin: 0; color: #d7e6f5; font-family: var(--mono); font-size: 10.5px; }

.activity-bar {
    flex: none;
    display: flex;
    align-items: stretch;
    min-height: 68px;
    margin: 0 20px 12px;
    border: 1px solid var(--line-1);
    border-radius: 4px;
    background: linear-gradient(180deg, rgba(17, 29, 46, .7), rgba(10, 17, 29, .7));
    overflow: hidden;
}

.activity-hd {
    flex: 0 0 138px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 4px;
    padding: 0 14px;
    border-right: 1px solid var(--line-1);
}

.activity-hd span { color: var(--accent); font: 600 10px/1 var(--mono); letter-spacing: .16em; }
.activity-hd small { color: var(--t3); font-size: 10px; }

.feed {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    min-width: 0;
}

.feed-item {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 3px;
    padding: 0 14px;
    border-right: 1px solid var(--line-1);
    min-width: 0;
}

.feed-item:last-child { border-right: 0; }
.feed-item.hot::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 2px;
    background: linear-gradient(180deg, var(--accent), transparent);
}

.feed-time { color: var(--t3); font: 500 9px/1 var(--mono); letter-spacing: .06em; }
.feed-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--t2); font-size: 11.5px; }
.feed-meta { color: var(--t3); font-size: 9.5px; }
.feed-meta.ok { color: var(--ok); }
.feed-empty { display: grid; place-items: center; color: var(--t3); font-size: 11px; }

.activity-note {
    align-self: center;
    padding: 0 14px;
    color: #55708c;
    font-size: 9.5px;
    max-width: 210px;
}

.state-ghost {
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--line-2);
    border-radius: 3px;
    background: transparent;
    color: var(--t2);
    font-size: 12px;
    cursor: pointer;
}

.state-ghost:hover { border-color: var(--accent); color: var(--t1); }

@media (max-width: 1440px) {
    .overview-grid { grid-template-columns: minmax(230px, 3fr) minmax(0, 5fr) minmax(250px, 3fr); gap: 12px; padding: 12px 14px; }
    .kpi-card b { font-size: 24px; }
    .activity-note { display: none; }
}

@media (max-width: 1200px) {
    .overview-page { overflow: auto; height: auto; min-height: 100vh; }
    .overview-grid {
        grid-template-columns: minmax(220px, 1fr) minmax(0, 1.6fr);
        grid-template-areas: "left stage" "right right";
        overflow: visible;
    }
    .overview-left { grid-area: left; }
    .model-panel { grid-area: stage; min-height: 58vh; }
    .overview-right { grid-area: right; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .project-switch { display: none; }
    .activity-bar { margin: 0 14px 12px; }
    .feed { grid-template-columns: 1fr 1fr; }
}

@media (max-width: 900px) {
    .overview-header { flex-wrap: wrap; height: auto; padding: 10px 14px; gap: 8px; }
    .overview-grid { grid-template-columns: 1fr; grid-template-areas: "left" "stage" "right"; }
    .overview-right { grid-template-columns: 1fr; }
    .activity-bar { flex-wrap: wrap; }
    .activity-hd { flex-basis: 100%; border-right: 0; border-bottom: 1px solid var(--line-1); padding: 8px 14px; }
    .feed { grid-template-columns: 1fr; }
    .feed-item { padding: 8px 14px; border-right: 0; border-bottom: 1px solid var(--line-1); }
}

@media (prefers-reduced-motion: reduce) {
    .context-progress { animation: none; }
    .asset-row, .chip, .ghost-button { transition: none; }
}
</style>
