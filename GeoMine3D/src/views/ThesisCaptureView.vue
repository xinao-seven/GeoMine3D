<template>
    <main class="thesis-page" :class="{ 'is-clean': clean }" data-testid="thesis-page"
        :data-clean="clean ? '1' : '0'" :data-figure-id="figureId" :data-context-key="context.contextKey"
        :data-ready="figureReady ? '1' : '0'" data-preview-size="1920x1080"
        :data-revision="revision" :data-error-code="errorCode">
        <!-- 纯白画布：1920×1080 逻辑构图等比缩放到视口；没有任何工具栏/按钮/切换入口 -->
        <section ref="stageHostRef" class="capture-stage" aria-label="白底出图画布">
            <div class="preview-fit" :style="fitStyle">
                <div class="paper-canvas" data-testid="paper-canvas" data-preview="1920x1080"
                    :style="{ transform: `scale(${previewScale})` }">
                    <!-- 参数/上下文/数据错误：白底 + 黑字，不出现应用界面 -->
                    <div v-if="fatalError" class="paper-error" data-testid="thesis-error"
                        :data-error-code="fatalError.code">
                        <b>{{ fatalError.title }}</b>
                        <span>{{ fatalError.message }}</span>
                        <small v-if="context.error?.traceId">traceId {{ context.error.traceId }}</small>
                    </div>

                    <template v-else>
                        <!-- 2D 剖面（图 5-6）：ECharts 白底印刷主题，环 + 走廊接口钻孔 -->
                        <PaperSectionChart v-if="preset.overlay === 'profile2d'" ref="sectionChartRef"
                            class="paper-chart" :result="sectionResult" :corridor="corridor"
                            :boreholes="boreholes" :line="sectionLine" />

                        <!-- 3D 图号：数据与地层资产就绪后再挂载，避免空资产瞬时错误 -->
                        <template v-else-if="assets.length">
                            <ModelStage ref="stageRef" class="paper-stage" :assets="assets"
                                :version="snapshot?.version ?? context.version" theme="paper" :show-grid="false"
                                :show-edges="true" :interactive="false" :camera="preset.camera"
                                :section="stageSection" :clip-section="true"
                                @ready="onStageReady" @error="onStageError" @progress="onStageProgress" />

                            <!-- 图 5-5：固定取证点 P1/P2（界面显示；导出时合成进 PNG） -->
                            <svg v-if="preset.overlay === 'measure' && measureOverlay" class="measure-overlay"
                                data-testid="measure-overlay" viewBox="0 0 1600 900" preserveAspectRatio="none"
                                aria-label="图 5-5 测距标注">
                                <line :x1="measureOverlay.p1.x * 1600" :y1="measureOverlay.p1.y * 900"
                                    :x2="measureOverlay.p2.x * 1600" :y2="measureOverlay.p2.y * 900"
                                    stroke="#B4442E" stroke-width="2" />
                                <circle :cx="measureOverlay.p1.x * 1600" :cy="measureOverlay.p1.y * 900" r="6"
                                    fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                                <circle :cx="measureOverlay.p2.x * 1600" :cy="measureOverlay.p2.y * 900" r="6"
                                    fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                                <text :x="measureOverlay.p1.x * 1600 - 12" :y="measureOverlay.p1.y * 900 - 10"
                                    fill="#B4442E" font-size="18" text-anchor="end"
                                    font-family="Inter, 'Noto Sans SC', sans-serif">P1</text>
                                <text :x="measureOverlay.p2.x * 1600 + 12" :y="measureOverlay.p2.y * 900 + 22"
                                    fill="#B4442E" font-size="18"
                                    font-family="Inter, 'Noto Sans SC', sans-serif">P2</text>
                                <text :x="measureOverlay.mid.x * 1600" :y="measureOverlay.mid.y * 900 - 18"
                                    fill="#111111" font-size="20" text-anchor="middle"
                                    font-family="Inter, 'Noto Sans SC', sans-serif">
                                    D = {{ measureDistanceText }}
                                </text>
                            </svg>

                            <!-- 图 5-7：取样点与竖向预测段范围（导出时同样合成） -->
                            <svg v-if="preset.overlay === 'virtual' && virtualOverlay" class="measure-overlay"
                                data-testid="virtual-overlay" viewBox="0 0 1600 900" preserveAspectRatio="none"
                                aria-label="图 5-7 取样点标注">
                                <line :x1="virtualOverlay.x * 1600" :y1="virtualOverlay.topY * 900"
                                    :x2="virtualOverlay.x * 1600" :y2="virtualOverlay.bottomY * 900"
                                    stroke="#B4442E" stroke-width="2" stroke-dasharray="10 7" />
                                <circle :cx="virtualOverlay.x * 1600" :cy="virtualOverlay.midY * 900" r="6"
                                    fill="#ffffff" stroke="#B4442E" stroke-width="2.5" />
                                <text :x="virtualOverlay.x * 1600 - 12" :y="virtualOverlay.midY * 900 - 8"
                                    fill="#B4442E" font-size="18" text-anchor="end"
                                    font-family="Inter, 'Noto Sans SC', sans-serif">取样点 · 剖面中点</text>
                            </svg>

                            <!-- 图 5-7：虚拟孔读数 + 层段柱状图 inset -->
                            <div v-if="preset.overlay === 'virtual' && virtualResult" class="virtual-inset"
                                data-testid="virtual-inset">
                                <div class="vi-head">
                                    <b>虚拟钻孔 · 剖面中点</b>
                                    <span>版本 {{ virtualResult.modelVersionId }} · {{ virtualResult.layers.length }} 层 ·
                                        X {{ formatFixed(virtualResult.point?.x ?? 0, 3) }} / Y {{
                                            formatFixed(virtualResult.point?.y ?? 0, 3) }}</span>
                                </div>
                                <div ref="insetChartRef" class="vi-chart"></div>
                                <div class="vi-metrics">
                                    <span>最近 <b>{{ nearestNeighborText }}</b></span>
                                    <span>煤3-1 顶/底/厚 <b>{{ coalText }}</b></span>
                                </div>
                            </div>
                        </template>

                        <!-- 极简图例：黑字、白底、无边框 -->
                        <div v-if="legendItems.length && !fatalError" class="paper-legend"
                            :class="{ 'is-virtual': preset.overlay === 'virtual' }" aria-label="极简图例">
                            <span class="legend-title">图例</span>
                            <span v-for="item in legendItems" :key="item.name" class="legend-item">
                                <i :style="{ background: item.color }"></i>{{ item.name }}
                            </span>
                        </div>

                        <!-- 加载状态只出现在画布中央，不使用深色面板 -->
                        <div v-if="dataLoading || (!fatalError && (is3d ? !stageReady && !stageError : !dataLoaded))"
                            class="paper-loading" data-testid="thesis-loading">
                            <span class="spinner"></span>
                            <small>{{ loadingText }}</small>
                        </div>
                    </template>
                </div>
            </div>
        </section>

        <!-- clean=0：仅显示只读图注与状态；没有任何按钮/链接/控件；导出 PNG 仍不含页面图注 -->
        <footer v-if="!clean" class="capture-caption" data-testid="thesis-caption">
            <span class="caption-figure">{{ preset.shortLabel }} · {{ preset.title }}</span>
            <span>图注（仅界面显示，不导出）：{{ preset.description }}</span>
            <span class="caption-note">{{ preset.notes }}</span>
            <span class="caption-status" data-testid="thesis-status">状态：{{ statusText }}</span>
            <span v-if="validation.versionId">项目 {{ validation.projectId }} · 版本 {{ validation.versionId }}</span>
        </footer>
    </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as echarts from 'echarts'
import ModelStage from '@/components/overview/ModelStage.vue'
import PaperSectionChart from '@/components/capture/PaperSectionChart.vue'
import {
    findCapturePreset, isFigureId, isThesisReturnMode,
    type FigureId, type ThesisReturnMode,
} from '@/capture/presets'
import { useProjectContext } from '@/composables/useProjectContext'
import { workspaceLink } from '@/router/links'
import {
    BB_PRIME_ENDPOINTS,
    DEFAULT_SECTION_REQUEST,
    fetchSectionCorridor,
    fetchSectionResultForSnapshot,
    freezeSectionSnapshot,
    sectionBody,
    type SectionSnapshot,
} from '@/api/section'
import { fetchVirtualBorehole } from '@/api/virtualBorehole'
import { loadOverviewSnapshotForVersion, type JavaBorehole, type OverviewSnapshot } from '@/api/overview'
import { describeApiError } from '@/api/errors'
import { filterStratumAssets } from '@/domain/geology'
import type { SectionCorridor, SectionResult, VirtualBoreholeResult } from '@/types'
import { FIG55_POINTS, buildMeasureEvidence, engineeringToScene } from '@/capture/measurement'
import {
    FIGURE_SLUGS,
    buildExportFilename,
    buildProvenance,
    dataUrlToBlob,
    sha256Blob,
    sha256Json,
    type ProvenanceCamera,
    type ProvenanceOrigin,
    type ProvenanceRequest,
} from '@/capture/provenance'
import {
    resetCaptureRequestLog,
    snapshotCaptureRequestLog,
    startCaptureRequestLog,
    stopCaptureRequestLog,
} from '@/capture/requestLog'

/**
 * 白底论文出图（P6f）。
 *
 * 契约（§4）：
 * - 只由规范地址 `/thesis/{p}/{fig}?version={v}&clean=1&mode=section` 或浏览器脚本调用；
 *   页面没有工具条、图号标签、返回/导出按钮或 H 切换逻辑，仅保留 Esc 返回白名单 mode；
 * - 项目/版本必须显式、匹配且可读（只走 Java Bearer / 项目权限 / READY 校验），
 *   缺 version 或非法参数明确报错且不创建导出对象；
 * - clean 缺省 1（纯白无控件）；clean=0 仅显示只读图注与状态；
 * - 仅白底路由挂载 `window.geomineCapture`：`ready()` 返回锁定的 project/version/figure/revision，
 *   `exportPng({ revision })` 返回 PNG Blob 与 provenance；并发拒绝、路由变化旧 revision 失效并取消旧导出；
 * - 四图固定构图：fig5-4 B—B′ 3D 填充、fig5-5 固定两点测距、fig5-6 同线 2D 环+走廊孔、
 *   fig5-7 中点虚拟孔；只加载地层资产，不继承工作台临时显隐/动画状态；
 * - 输出 1920×1080 预览、2× 超采样后 3840×2160 不透明白底 PNG + 同名 `.provenance.json`。
 */

interface CaptureFailure {
    code: string
    title: string
    message: string
    detail?: string | null
}

interface RouteValidation {
    projectId: string
    figureId: FigureId | null
    versionId: string
    clean: boolean
    mode: ThesisReturnMode | null
    error: CaptureFailure | null
    key: string
    loadKey: string
}

const route = useRoute()
const router = useRouter()

function queryText(value: unknown): string {
    if (Array.isArray(value)) return String(value[0] ?? '').trim()
    return String(value ?? '').trim()
}

function parseThesisRoute(): RouteValidation {
    const projectId = String(route.params.projectId ?? '').trim()
    const rawFigure = String(route.params.figureId ?? '').trim()
    const figureId = isFigureId(rawFigure) ? rawFigure : null
    const versionId = queryText(route.query.version)
    const cleanRaw = queryText(route.query.clean)
    const modeRaw = queryText(route.query.mode)
    const mode = isThesisReturnMode(modeRaw) ? modeRaw : null
    const error = (() => {
        if (!projectId) {
            return {
                code: 'MISSING_PROJECT', title: '缺少项目参数',
                message: '白底出图地址必须包含项目 ID：/thesis/{项目}/{图号}?version={版本}。',
            }
        }
        if (!figureId) {
            return {
                code: 'INVALID_FIGURE', title: '图号不合法',
                message: `白底出图只支持 fig5-4 ~ fig5-7，收到「${rawFigure || '（空）'}」。`,
            }
        }
        if (!versionId) {
            return {
                code: 'MISSING_VERSION', title: '缺少版本参数',
                message: '白底出图必须显式指定 version，且不会自动取活动版本。'
                    + `请使用规范地址 /thesis/${projectId}/${figureId}?version={版本}&clean=1。`,
            }
        }
        if (cleanRaw !== '' && cleanRaw !== '0' && cleanRaw !== '1') {
            return {
                code: 'INVALID_PARAM', title: '参数不合法',
                message: `clean 参数只接受 0 或 1，收到「${cleanRaw}」。`,
            }
        }
        if (modeRaw !== '' && !mode) {
            return {
                code: 'INVALID_PARAM', title: '参数不合法',
                message: `mode 参数「${modeRaw}」不在返回白名单（section、clip、virtual、measure、settlement、statistics）内。`,
            }
        }
        return null
    })()
    return {
        projectId,
        figureId,
        versionId,
        clean: cleanRaw === '0' ? false : true,
        mode,
        error,
        key: `${projectId}|${versionId}|${rawFigure}|${cleanRaw}|${modeRaw}`,
        loadKey: `${projectId}|${versionId}|${rawFigure}`,
    }
}

const validation = computed<RouteValidation>(() => parseThesisRoute())
const paramError = computed(() => validation.value.error)
const figureId = computed<FigureId>(() => validation.value.figureId ?? 'fig5-4')
const preset = computed(() => findCapturePreset(figureId.value))
const is3d = computed(() => preset.value.overlay !== 'profile2d')
const clean = computed(() => validation.value.clean)
const loadKey = computed(() => validation.value.loadKey)

/** 白底页面从 setup 起记录实际 Java 请求，供 provenance.requests 使用。 */
const requestLog = startCaptureRequestLog()

const context = useProjectContext({
    syncUrl: false,
    resolveVersion: true,
    requireExplicitVersion: true,
    enabled: () => !validation.value.error,
})

const stageRef = ref<InstanceType<typeof ModelStage> | null>(null)
const sectionChartRef = ref<InstanceType<typeof PaperSectionChart> | null>(null)
const insetChartRef = ref<HTMLDivElement>()
const stageHostRef = ref<HTMLElement>()
let insetChart: echarts.ECharts | null = null

const snapshot = ref<OverviewSnapshot | null>(null)
const sectionResult = ref<SectionResult | null>(null)
const corridor = ref<SectionCorridor | null>(null)
const sectionSnapshot = ref<SectionSnapshot | null>(null)
const virtualResult = ref<VirtualBoreholeResult | null>(null)
const dataLoading = ref(false)
const dataLoaded = ref(false)
const dataErrorInfo = ref<CaptureFailure | null>(null)
const stageReady = ref(false)
const stageError = ref('')
const stageProgress = ref({ loaded: 0, total: 0, name: '' })
const lastExport = ref<{ file: string; hash: string } | null>(null)
let loadSeq = 0
let loadAbort: AbortController | null = null
let loadedKey = ''
const measureTick = ref(0)

/** P6f 路由 revision：任何路由变化都递增并使旧 revision 失效。 */
const revision = ref(1)
let revisionAbort = new AbortController()
let readyRevision = 0
let exportController: AbortController | null = null
let exportingRevision: number | null = null

/** 预览固定 1920×1080 逻辑构图，等比缩放适配视口。 */
const previewScale = ref(1)
let stageResizeObserver: ResizeObserver | null = null

const fitStyle = computed(() => ({
    width: `${Math.round(1920 * previewScale.value)}px`,
    height: `${Math.round(1080 * previewScale.value)}px`,
}))

function updatePreviewScale() {
    const host = stageHostRef.value
    if (!host) return
    const rect = host.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    previewScale.value = Math.min(width / 1920, height / 1080)
}

/** 白底舞台只选地层类资产（过滤辅助/分析资产）。 */
const assets = computed(() => filterStratumAssets(snapshot.value?.assets ?? []))
const boreholes = computed<JavaBorehole[]>(() => snapshot.value?.boreholes ?? [])
/** 图 5-4/5-5/5-7 在三维舞台里同时绘制 B—B′ 填充面并裁掉南半部 */
const stageSection = computed(() => sectionResult.value)
const sectionLine = computed(() => ({
    a: { ...BB_PRIME_ENDPOINTS.a },
    b: { ...BB_PRIME_ENDPOINTS.b },
    corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
}))

function makeCaptureError(code: string, message: string, title = '白底出图失败') {
    const error = new Error(message) as Error & { code: string; title?: string }
    error.name = 'GeomineCaptureError'
    error.code = code
    error.title = title
    return error
}

function contextErrorCode(kind: string | undefined, status: number | null | undefined): string {
    if (status === 401 || kind === 'unauthorized') return 'AUTH_401'
    if (status === 403 || kind === 'forbidden') return 'FORBIDDEN_403'
    if (status === 404 || kind === 'not-found') return 'NOT_FOUND_404'
    if (kind === 'conflict' || kind === 'validation' || kind === 'server') return 'BUSINESS_ERROR'
    if (kind === 'network') return 'REQUEST_FAILED'
    if (kind === 'timeout') return 'REQUEST_TIMEOUT'
    return 'DATA_ERROR'
}

function classifyDataError(err: unknown): CaptureFailure {
    const presentation = describeApiError(err)
    const code = contextErrorCode(presentation.kind, presentation.status)
    const detail = presentation.detail ? `（${presentation.detail}）` : ''
    const trace = presentation.traceId ? ` traceId ${presentation.traceId}` : ''
    const title = presentation.kind === 'unknown' ? '白底出图数据读取失败' : presentation.title
    return {
        code,
        title,
        message: `${presentation.title}：${presentation.message}${detail}${trace}`,
        detail: presentation.detail,
    }
}

const contextFailure = computed<CaptureFailure | null>(() => {
    const error = context.error
    if (!error) return null
    const code = contextErrorCode(error.kind, error.status)
    const detail = error.detail ? `（${error.detail}）` : ''
    const trace = error.traceId ? ` traceId ${error.traceId}` : ''
    return {
        code,
        title: error.title,
        message: `${error.message}${detail}${trace}`,
        detail: error.detail,
    }
})

const contextMismatch = computed<CaptureFailure | null>(() => {
    if (!context.isJava || !context.ready || context.error) return null
    const v = validation.value
    if (v.error) return null
    if (String(context.projectId ?? '') !== v.projectId) {
        return {
            code: 'PROJECT_MISMATCH', title: '项目不匹配',
            message: `地址项目 ${v.projectId} 与已加载项目 ${context.projectId || '（空）'} 不一致，已阻止出图。`,
        }
    }
    if (String(context.versionId ?? '') !== v.versionId
        || (context.version && String(context.version.id) !== v.versionId)) {
        return {
            code: 'VERSION_MISMATCH', title: '版本不匹配',
            message: `地址版本 ${v.versionId} 与已加载版本 ${context.versionId ?? '（空）'} 不一致，已阻止出图。`,
        }
    }
    return null
})

const fatalError = computed<CaptureFailure | null>(() => {
    if (paramError.value) return paramError.value
    if (contextFailure.value) return contextFailure.value
    if (!context.isJava && context.ready) {
        return {
            code: 'JAVA_REQUIRED', title: '需要 Java 项目与 READY 版本',
            message: '白底出图只使用 Java 版本的 Bearer 鉴权、项目权限与 READY 校验，当前数据源不可出图。',
        }
    }
    if (context.emptyReason) {
        return { code: 'NO_READY_VERSION', title: '暂无可出图版本', message: context.emptyReason }
    }
    if (contextMismatch.value) return contextMismatch.value
    if (!paramError.value && context.ready && context.isJava
        && context.version && context.version.state !== 'READY') {
        return {
            code: 'BUSINESS_ERROR', title: '版本未就绪',
            message: `版本 ${context.version.id} 状态为 ${context.version.state}，只接受 READY 版本。`,
        }
    }
    if (dataErrorInfo.value) return dataErrorInfo.value
    if (stageError.value && dataLoaded.value) {
        return { code: 'STAGE_ERROR', title: '三维模型暂不可用', message: stageError.value }
    }
    return null
})
const fatalTitle = computed(() => fatalError.value?.title ?? '')
const fatalMessage = computed(() => fatalError.value?.message ?? '')
const errorCode = computed(() => fatalError.value?.code ?? '')

const figureReady = computed(() => {
    if (fatalError.value) return false
    if (!context.isJava || !context.ready || context.error || context.emptyReason) return false
    if (contextMismatch.value || dataLoading.value || !dataLoaded.value) return false
    if (preset.value.overlay === 'profile2d') return Boolean(sectionResult.value && corridor.value)
    if (preset.value.overlay === 'virtual') return Boolean(virtualResult.value) && stageReady.value
    return stageReady.value
})

const statusText = computed(() => {
    if (fatalError.value) return `错误：${fatalError.value.title}（${fatalError.value.code}）`
    if (figureReady.value) return '就绪'
    if (dataLoading.value || context.loading) return '加载中'
    return '准备中'
})

const loadingText = computed(() => {
    if (dataLoading.value) return '正在读取当前版本数据…'
    if (stageProgress.value.total) {
        return `正在加载模型 ${stageProgress.value.loaded}/${stageProgress.value.total} · ${stageProgress.value.name}`
    }
    return '正在准备出图…'
})

const legendItems = computed(() => {
    if (preset.value.overlay === 'profile2d' && sectionResult.value) {
        return sectionResult.value.objects.map(object => ({ name: object.name, color: object.colorHex }))
    }
    if (assets.value.length) return assets.value.map(asset => ({ name: asset.name, color: asset.colorHex || '#8b99a8' }))
    return []
})

// ==================== 图 5-5 / 5-7 读数 ====================

const measureEvidence = computed(() => buildMeasureEvidence(preset.value.displayZScale))
const measureDistanceText = computed(() => measureEvidence.value.distanceText)

const measureOverlay = computed(() => {
    void stageReady.value
    void measureTick.value
    const origin = snapshot.value?.version.originM ?? context.version?.originM
    if (!origin || !stageRef.value) return null
    const p1 = stageRef.value.projectToNormalized(
        engineeringToScene(FIG55_POINTS.p1, origin, preset.value.displayZScale))
    const p2 = stageRef.value.projectToNormalized(
        engineeringToScene(FIG55_POINTS.p2, origin, preset.value.displayZScale))
    return {
        p1: { x: p1.x, y: p1.y },
        p2: { x: p2.x, y: p2.y },
        mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
    }
})

const virtualOverlay = computed(() => {
    void stageReady.value
    void measureTick.value
    const point = virtualResult.value?.point
    const origin = snapshot.value?.version.originM ?? context.version?.originM
    const result = sectionResult.value
    if (!point || !origin || !result || !stageRef.value) return null
    const top = stageRef.value.projectToNormalized(
        engineeringToScene({ x: point.x, y: point.y, z: result.zRangeM[1] }, origin, preset.value.displayZScale))
    const bottom = stageRef.value.projectToNormalized(
        engineeringToScene({ x: point.x, y: point.y, z: result.zRangeM[0] }, origin, preset.value.displayZScale))
    return {
        x: top.x,
        topY: top.y,
        bottomY: bottom.y,
        midY: (top.y + bottom.y) / 2,
    }
})

const nearestNeighborText = computed(() => {
    const nearest = virtualResult.value?.neighbors?.[0]
    return nearest ? `${nearest.code} ${nearest.distanceM.toFixed(2)} m` : '—'
})
const coalLayer = computed(() => {
    const layers = virtualResult.value?.layers ?? []
    return layers.find(layer => layer.layerName === '煤3-1')
        ?? layers.find(layer => layer.layerName.includes('煤3-1'))
        ?? null
})
const coalText = computed(() => coalLayer.value
    ? `${coalLayer.value.topDepthM.toFixed(2)} / ${coalLayer.value.bottomDepthM.toFixed(2)} / ${coalLayer.value.thicknessM.toFixed(2)} m`
    : '—')

// ==================== 数据加载 ====================

function resetFigureState() {
    snapshot.value = null
    sectionResult.value = null
    corridor.value = null
    sectionSnapshot.value = null
    virtualResult.value = null
    dataLoaded.value = false
    dataLoading.value = false
    dataErrorInfo.value = null
    stageReady.value = false
    stageError.value = ''
    stageProgress.value = { loaded: 0, total: 0, name: '' }
    insetChart?.dispose()
    insetChart = null
}

function abortLoadFigure() {
    loadSeq += 1
    try { loadAbort?.abort() } catch { /* ignore */ }
    loadAbort = null
    dataLoading.value = false
}

async function loadFigureData() {
    const v = validation.value
    if (v.error || !v.figureId) return
    const keyAtStart = v.loadKey
    const seq = ++loadSeq
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    dataLoading.value = true
    dataLoaded.value = false
    dataErrorInfo.value = null
    stageReady.value = false
    stageError.value = ''
    stageProgress.value = { loaded: 0, total: 0, name: '' }
    snapshot.value = null
    sectionResult.value = null
    corridor.value = null
    sectionSnapshot.value = null
    virtualResult.value = null
    insetChart?.dispose()
    insetChart = null
    try {
        if (!context.isJava) throw makeCaptureError('JAVA_REQUIRED', '白底出图需要 Java 项目与 READY 版本', '需要 Java 数据源')
        if (String(context.projectId ?? '') !== v.projectId) {
            throw makeCaptureError('PROJECT_MISMATCH', `项目 ${v.projectId} 与上下文不一致`, '项目不匹配')
        }
        if (String(context.versionId ?? '') !== v.versionId) {
            throw makeCaptureError('VERSION_MISMATCH', `版本 ${v.versionId} 与上下文不一致`, '版本不匹配')
        }
        // 1) 显式锁定地址中的版本与 B—B′ 端点，冻结双请求快照
        const frozen = await freezeSectionSnapshot({
            ...DEFAULT_SECTION_REQUEST,
            modelVersionId: v.versionId,
        }, controller.signal)
        if (seq !== loadSeq || loadKey.value !== keyAtStart) return
        if (frozen.projectId !== v.projectId || frozen.modelVersionId !== v.versionId) {
            throw makeCaptureError('VERSION_MISMATCH', '冻结快照的项目/版本与地址不一致', '版本不匹配')
        }
        sectionSnapshot.value = frozen
        // 2) 显式版本资产与钻孔快照（不走活动版本解析）
        if (preset.value.overlay === 'profile2d') {
            const [nextSection, nextCorridor, nextSnapshot] = await Promise.all([
                fetchSectionResultForSnapshot(frozen, controller.signal),
                fetchSectionCorridor(frozen, controller.signal),
                loadOverviewSnapshotForVersion(v.versionId, controller.signal),
            ])
            if (seq !== loadSeq || loadKey.value !== keyAtStart) return
            if (String(nextSnapshot.version.id) !== v.versionId) {
                throw makeCaptureError('VERSION_MISMATCH', '版本快照与地址不一致', '版本不匹配')
            }
            if (!filterStratumAssets(nextSnapshot.assets).length) {
                throw makeCaptureError('NO_STRATUM_ASSETS', '当前版本没有可用于出图的地层资产', '缺少地层资产')
            }
            sectionResult.value = nextSection
            corridor.value = nextCorridor
            snapshot.value = nextSnapshot
        } else {
            const [nextSection, nextSnapshot] = await Promise.all([
                fetchSectionResultForSnapshot(frozen, controller.signal),
                loadOverviewSnapshotForVersion(v.versionId, controller.signal),
            ])
            if (seq !== loadSeq || loadKey.value !== keyAtStart) return
            if (String(nextSnapshot.version.id) !== v.versionId) {
                throw makeCaptureError('VERSION_MISMATCH', '版本快照与地址不一致', '版本不匹配')
            }
            if (!filterStratumAssets(nextSnapshot.assets).length) {
                throw makeCaptureError('NO_STRATUM_ASSETS', '当前版本没有可用于出图的地层资产', '缺少地层资产')
            }
            sectionResult.value = nextSection
            snapshot.value = nextSnapshot
            // 3) 图 5-7：同版本 B—B′ 中点虚拟孔（POST /analysis/virtual-borehole）
            if (preset.value.overlay === 'virtual') {
                const nextVirtual = await fetchVirtualBorehole({
                    modelVersionId: v.versionId,
                    point: {
                        x: (BB_PRIME_ENDPOINTS.a.x + BB_PRIME_ENDPOINTS.b.x) / 2,
                        y: (BB_PRIME_ENDPOINTS.a.y + BB_PRIME_ENDPOINTS.b.y) / 2,
                    },
                }, { signal: controller.signal })
                if (seq !== loadSeq || loadKey.value !== keyAtStart) return
                if (String(nextVirtual.modelVersionId) !== v.versionId) {
                    throw makeCaptureError('VERSION_MISMATCH', '虚拟孔响应版本与地址不一致', '版本不匹配')
                }
                virtualResult.value = nextVirtual
            }
        }
        await nextTick()
        if (seq !== loadSeq || loadKey.value !== keyAtStart) return
        if (preset.value.overlay === 'virtual') renderInsetChart()
        await nextTick()
        dataLoaded.value = true
        loadedKey = keyAtStart
    } catch (err) {
        if (seq !== loadSeq || loadKey.value !== keyAtStart) return
        if ((err as Error)?.name === 'AbortError') return
        const captureErr = err as Error & { code?: string; title?: string }
        if (captureErr?.name === 'GeomineCaptureError' && captureErr.code) {
            dataErrorInfo.value = {
                code: captureErr.code,
                title: captureErr.title || '白底出图数据读取失败',
                message: captureErr.message,
            }
        } else {
            dataErrorInfo.value = classifyDataError(err)
        }
    } finally {
        if (seq === loadSeq) dataLoading.value = false
    }
}

function onStageReady() {
    stageReady.value = true
    stageError.value = ''
    measureTick.value += 1
}

function onStageError(message: string) {
    stageReady.value = false
    stageError.value = message
}

function onStageProgress(payload: { loaded: number; total: number; name: string }) {
    stageProgress.value = payload
}

// ==================== 虚拟孔 inset（ECharts） ====================

function insetOption(fontScale = 1, height = 560): echarts.EChartsOption {
    const layers = [...(virtualResult.value?.layers ?? [])].sort((a, b) => a.topDepthM - b.topDepthM)
    const s = Math.max(0.5, fontScale)
    return {
        animation: false,
        backgroundColor: '#ffffff',
        grid: { left: 104 * s, right: 44 * s, top: 6 * s, bottom: 24 * s },
        xAxis: {
            type: 'value',
            axisLabel: { color: '#444444', fontSize: 9 * s },
            splitLine: { lineStyle: { color: '#e6e6e6' } },
            axisLine: { lineStyle: { color: '#9a9a9a' } },
        },
        yAxis: {
            type: 'category',
            inverse: true,
            data: layers.map(layer => layer.layerName),
            axisLabel: {
                color: '#111111', fontSize: 8 * s, interval: 0, width: 96 * s,
                overflow: 'truncate', formatter: (value: string) => value.length > 9 ? `${value.slice(0, 9)}…` : value,
            },
            axisLine: { lineStyle: { color: '#9a9a9a' } },
            axisTick: { show: false },
        },
        series: [{
            type: 'bar',
            barMaxWidth: 10 * s,
            data: layers.map(layer => ({
                value: layer.thicknessM,
                itemStyle: {
                    color: layer.colorHex || '#8b99a8',
                    borderColor: layer.layerName.includes('煤3-1') ? '#111111' : 'transparent',
                    borderWidth: layer.layerName.includes('煤3-1') ? 1 * s : 0,
                },
            })),
        }],
    }
}

function renderInsetChart() {
    if (!insetChartRef.value) return
    if (!insetChart) insetChart = echarts.init(insetChartRef.value)
    insetChart.setOption(insetOption(1), true)
}

/** 离屏渲染虚拟孔柱状图（导出合成用），按输出倍率缩放字号、像素比 2 */
async function virtualInsetDataUrl(width: number, height: number, pixelRatio = 2, fontScale = 1): Promise<string | null> {
    if (!virtualResult.value) return null
    const host = document.createElement('div')
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;`
    document.body.appendChild(host)
    const instance = echarts.init(host, undefined, { renderer: 'canvas', width, height })
    try {
        instance.setOption(insetOption(fontScale, height), true)
        return instance.getDataURL({ type: 'png', pixelRatio, backgroundColor: '#ffffff' })
    } finally {
        instance.dispose()
        host.remove()
    }
}

// ==================== ready 等待与脚本 API ====================

function waitDelay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(makeCaptureError('CANCELLED', '白底出图已取消或路由已变化'))
            return
        }
        const onAbort = () => {
            clearTimeout(timer)
            reject(makeCaptureError('CANCELLED', '白底出图已取消或路由已变化'))
        }
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
        }, Math.max(0, ms))
        signal.addEventListener('abort', onAbort, { once: true })
    })
}

async function waitAnimationFrames(count: number, signal: AbortSignal, timeoutMs: number): Promise<void> {
    const frames = new Promise<void>((resolve, reject) => {
        let left = Math.max(1, count)
        const step = () => {
            if (signal.aborted) {
                reject(makeCaptureError('CANCELLED', '白底出图已取消或路由已变化'))
                return
            }
            left -= 1
            if (left <= 0) resolve()
            else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    })
    await Promise.race([
        frames,
        waitDelay(timeoutMs, signal).then(() => {
            throw makeCaptureError('READY_TIMEOUT', `等待绘制帧超时（${Math.round(timeoutMs)} ms）`)
        }),
    ])
}

async function waitFonts(signal: AbortSignal, timeoutMs: number): Promise<void> {
    const fonts = (document as any).fonts
    if (!fonts || !fonts.ready) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let onAbort: (() => void) | null = null
    try {
        await Promise.race([
            fonts.ready.then(() => undefined),
            new Promise<void>((_, reject) => {
                timer = setTimeout(() => {
                    reject(makeCaptureError('READY_TIMEOUT', `等待字体就绪超时（${Math.round(timeoutMs)} ms）`))
                }, Math.max(1, timeoutMs))
                onAbort = () => reject(makeCaptureError('CANCELLED', '白底出图已取消或路由已变化'))
                signal.addEventListener('abort', onAbort, { once: true })
            }),
        ])
    } finally {
        if (timer) clearTimeout(timer)
        if (onAbort) signal.removeEventListener('abort', onAbort)
    }
}

function pageReadyNow(): boolean {
    if (paramError.value || fatalError.value) return false
    if (!context.isJava || !context.ready || context.error || context.emptyReason) return false
    if (contextMismatch.value) return false
    if (dataLoading.value || !dataLoaded.value || !figureReady.value) return false
    if (preset.value.overlay === 'profile2d') {
        return Boolean(document.querySelector('[data-testid="paper-section-chart"] canvas'))
    }
    if (preset.value.overlay === 'virtual') {
        return Boolean(document.querySelector('[data-testid="virtual-inset"] canvas'))
    }
    return stageReady.value
}

function pendingDescription(): string {
    const bits: string[] = []
    if (paramError.value) bits.push('地址参数')
    if (!context.isJava) bits.push('Java 数据源')
    else if (!context.ready || context.loading) bits.push('项目/版本')
    else if (context.error) bits.push(`上下文错误（${context.error.title}）`)
    else if (contextMismatch.value) bits.push('项目/版本匹配')
    if (!dataLoaded.value) bits.push('所需分析响应')
    if (preset.value.overlay === 'profile2d' && !sectionChartRef.value) bits.push('二维图表')
    if (preset.value.overlay === 'virtual' && !virtualResult.value) bits.push('虚拟孔响应')
    if (is3d.value && !stageReady.value) bits.push('三维模型首帧与机位')
    bits.push('字体/首个完整绘制帧')
    return bits.join('、')
}

async function waitPageReady(options: { timeoutMs?: number } = {}) {
    const rev = revision.value
    const signal = revisionAbort.signal
    const timeoutCandidate = Number(options?.timeoutMs)
    const timeoutMs = Number.isFinite(timeoutCandidate) && timeoutCandidate > 0 ? timeoutCandidate : 60000
    const startedAt = performance.now()
    const remaining = () => timeoutMs - (performance.now() - startedAt)
    const staleCheck = () => {
        if (revision.value !== rev || signal.aborted) {
            throw makeCaptureError('STALE_REVISION', '路由已变化，旧 revision 已失效，请重新调用 ready()')
        }
    }
    const fatalCheck = () => {
        const fatal = fatalError.value
        if (fatal) throw makeCaptureError(fatal.code, fatal.message, fatal.title)
    }
    if (paramError.value) {
        throw makeCaptureError(paramError.value.code, paramError.value.message, paramError.value.title)
    }
    while (true) {
        staleCheck()
        fatalCheck()
        if (pageReadyNow()) break
        if (remaining() <= 0) {
            throw makeCaptureError(
                'READY_TIMEOUT',
                `白底出图就绪超时（${Math.round(timeoutMs / 1000)} s）：${pendingDescription()}`,
            )
        }
        await waitDelay(Math.min(40, Math.max(1, remaining())), signal)
    }
    staleCheck()
    fatalCheck()
    await waitFonts(signal, Math.max(1, remaining()))
    await nextTick()
    staleCheck()
    fatalCheck()
    await waitAnimationFrames(2, signal, Math.max(100, remaining()))
    staleCheck()
    fatalCheck()
    if (!figureReady.value) {
        throw makeCaptureError('READY_TIMEOUT', `白底出图首个完整绘制帧未完成：${pendingDescription()}`)
    }
    readyRevision = rev
    return Object.freeze({
        projectId: validation.value.projectId,
        versionId: validation.value.versionId,
        figureId: figureId.value,
        revision: rev,
    })
}

// ==================== 导出与 provenance ====================

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(makeCaptureError('CANCELLED', '路由变化，导出已取消'))
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(makeCaptureError('CANCELLED', '路由变化，导出已取消'))
        signal.addEventListener('abort', onAbort, { once: true })
        promise.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value) },
            error => { signal.removeEventListener('abort', onAbort); reject(error) },
        )
    })
}

function buildCameraProvenance(): ProvenanceCamera | null {
    if (preset.value.overlay === 'profile2d') return null
    const camera = stageRef.value?.getCameraState() as any
    if (!camera) return null
    return {
        type: camera.type,
        projection: camera.projection ?? camera.type,
        aspect: typeof camera.aspect === 'number' ? camera.aspect : 1920 / 1080,
        position: camera.position,
        target: camera.target,
        fov: camera.fov,
        near: camera.near,
        far: camera.far,
    }
}

function resolveOriginProvenance(): ProvenanceOrigin | null {
    const version = snapshot.value?.version ?? context.version
    const origin = version?.originM ?? sectionResult.value?.provenance?.originRestore ?? null
    if (!origin) return null
    return {
        x: origin.x,
        y: origin.y,
        z: origin.z,
        displayZScale: version?.displayZScale ?? preset.value.displayZScale,
        source: version?.originM ? 'version.originM' : 'section.provenance.originRestore',
    }
}

function buildPackageProvenance() {
    const version = snapshot.value?.version ?? context.version
    if (!version) return null
    return {
        versionId: String(version.id),
        label: version.label ?? null,
        state: version.state,
        crsKey: version.crsKey ?? null,
        catalogSha256: version.catalogSha256 ?? null,
        packageManifestSha256: version.packageManifestSha256 ?? null,
        boreholeSnapshotSha256: version.boreholeSnapshotSha256 ?? null,
        snapshotSha256: version.boreholeSnapshotSha256 ?? null,
        displayZScale: version.displayZScale ?? preset.value.displayZScale,
        originM: version.originM ?? null,
        sealedAt: version.sealedAt ?? null,
    }
}

function buildVisibleObjects() {
    if (preset.value.overlay === 'profile2d' && sectionResult.value) {
        return sectionResult.value.objects.map(object => `${object.objectCode}:${object.name}`)
    }
    return assets.value.map(asset => `${asset.code}:${asset.name}`)
}

function buildDataSources() {
    const v = validation.value
    const projectId = v.projectId
    const versionId = v.versionId
    const list = [
        `GET /api/v1/projects/${projectId}/versions/${versionId}/assets`,
        `GET /api/v1/projects/${projectId}/versions/${versionId}/boreholes`,
        `POST /api/v1/projects/${projectId}/analysis/section`,
    ]
    if (preset.value.overlay === 'profile2d') {
        list.push(`POST /api/v1/projects/${projectId}/analysis/section-boreholes`)
    }
    if (preset.value.overlay === 'virtual') {
        list.push(`POST /api/v1/projects/${projectId}/analysis/virtual-borehole`)
    }
    return list
}

function uniqueSortedRefs(values: Array<string | null | undefined>): string[] {
    return [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))].sort()
}

async function summarizeRefs(refs: string[]) {
    if (!refs.length) return null
    return {
        count: refs.length,
        sample: refs.slice(0, 8),
        sha256: await sha256Json(refs),
    }
}

function corridorSourceRefs(corridorData: SectionCorridor | null): string[] {
    if (!corridorData) return []
    return uniqueSortedRefs((corridorData.holes ?? []).flatMap(hole => [
        hole.sourceRef,
        ...(hole.segments ?? []).map(segment => segment.sourceRef),
    ]))
}

function virtualSourceRefs(virtualData: VirtualBoreholeResult | null): string[] {
    if (!virtualData) return []
    return uniqueSortedRefs([
        ...(virtualData.neighbors ?? []).map(neighbor => neighbor.sourceRef),
        ...(virtualData.layers ?? []).flatMap(layer => (layer.sources ?? []).map(source => source.sourceRef)),
    ])
}

/** 全量孔来源版本：仅采信响应显式字段；缺失时记 unknown，不按项目号推断。 */
function detectBoreholeSourceVersion(): string {
    const candidates: unknown[] = [sectionResult.value, corridor.value, virtualResult.value]
    for (const candidate of candidates) {
        if (!candidate || typeof candidate !== 'object') continue
        const record = candidate as Record<string, unknown>
        for (const key of ['boreholeSourceVersionId', 'sourceVersionId', 'resourceVersionId']) {
            const value = record[key]
            if (typeof value === 'string' && value.trim()) return value.trim()
            if (typeof value === 'number' && Number.isFinite(value)) return String(value)
        }
    }
    const holeVersions = uniqueSortedRefs((corridor.value?.holes ?? []).map(hole => {
        const value = (hole as unknown as Record<string, unknown>).modelVersionId
        return value === undefined || value === null ? null : String(value)
    }))
    if (holeVersions.length === 1) return holeVersions[0]
    return 'unknown'
}

function buildSectionProvenance(input: { responseSha256: string | null }) {
    const result = sectionResult.value
    const corridorData = corridor.value
    const frozen = sectionSnapshot.value
    const body = frozen ? sectionBody(frozen) : null
    const base = {
        a: { ...BB_PRIME_ENDPOINTS.a },
        b: { ...BB_PRIME_ENDPOINTS.b },
        corridorHalfWidthM: BB_PRIME_ENDPOINTS.corridorHalfWidthM,
        keepSide: 'north',
        modelVersionId: String(result?.modelVersionId || frozen?.modelVersionId || validation.value.versionId),
        useResourceBoreholes: true,
        algorithmVersion: result?.algorithmVersion ?? null,
        requestBody: body,
        responseSha256: input.responseSha256,
    }
    if (preset.value.overlay === 'profile2d') {
        return {
            ...base,
            dualRequest: true,
            requests: [
                `/projects/${frozen?.projectId ?? validation.value.projectId}/analysis/section`,
                `/projects/${frozen?.projectId ?? validation.value.projectId}/analysis/section-boreholes`,
            ],
            objects: result?.objects.length ?? 0,
            rings: result?.objects.reduce((sum, object) => sum + object.rings.length, 0) ?? 0,
            netAreaM2: result?.netAreaM2 ?? null,
            corridor: corridorData
                ? {
                    holeCount: corridorData.holeCount,
                    segmentCount: corridorData.segmentCount,
                    algorithmVersion: corridorData.algorithmVersion,
                    holes: corridorData.holes.map(hole => hole.code || hole.boreholeId),
                }
                : null,
        }
    }
    return {
        ...base,
        objects: result?.objects.length ?? 0,
        rings: result?.objects.reduce((sum, object) => sum + object.rings.length, 0) ?? 0,
        netAreaM2: result?.netAreaM2 ?? null,
    }
}

function buildVirtualProvenance(input: { responseSha256: string | null; sourceVersionId: string }) {
    if (preset.value.overlay !== 'virtual' || !virtualResult.value) return null
    const result = virtualResult.value
    return {
        modelVersionId: String(result.modelVersionId),
        point: result.point,
        neighbors: result.neighbors.map(item => ({ code: item.code, distanceM: item.distanceM, sourceRef: item.sourceRef })),
        usedNeighbors: result.usedNeighbors,
        nearestDistanceM: result.nearestDistanceM,
        layerCount: result.layers.length,
        layers: result.layers.map(layer => ({
            layerName: layer.layerName,
            topDepthM: layer.topDepthM,
            bottomDepthM: layer.bottomDepthM,
            thicknessM: layer.thicknessM,
            sampleCount: layer.sampleCount,
            contributingNeighborCount: layer.contributingNeighborCount,
        })),
        coal31: coalLayer.value
            ? {
                topDepthM: coalLayer.value.topDepthM,
                bottomDepthM: coalLayer.value.bottomDepthM,
                thicknessM: coalLayer.value.thicknessM,
            }
            : null,
        algorithmVersion: result.algorithmVersion,
        requestBody: {
            modelVersionId: validation.value.versionId,
            point: { ...result.point },
            useResourceBoreholes: true,
        },
        responseSha256: input.responseSha256,
        boreholeInput: {
            scope: 'RESOURCE',
            sourceVersionId: input.sourceVersionId,
            responseSha256: input.responseSha256,
        },
        source: 'POST /analysis/virtual-borehole',
    }
}

function buildMeasureProvenance() {
    if (preset.value.overlay !== 'measure') return null
    return buildMeasureEvidence(preset.value.displayZScale)
}

function buildChartProvenance() {
    if (!sectionResult.value) return null
    const corridorData = corridor.value
    return {
        xRangeM: [0, sectionResult.value.lengthM],
        zRangeM: sectionResult.value.zRangeM,
        series: sectionResult.value.objects.length,
        rings: sectionResult.value.objects.reduce((sum, object) => sum + object.rings.length, 0),
        boreholeSource: 'section-boreholes',
        boreholes: corridorData?.holes.length ?? boreholes.value.length,
        segments: corridorData?.segmentCount
            ?? boreholes.value.reduce((sum, hole) => sum + (hole.segments?.length ?? 0), 0),
        corridorHoleCount: corridorData?.holeCount ?? null,
        corridorSegmentCount: corridorData?.segmentCount ?? null,
    }
}

async function buildCurrentProvenance(input: {
    file: string
    dpr: number
    sha256: string
    byteLength: number
    signal: AbortSignal
}) {
    const v = validation.value
    const projectId = v.projectId
    const versionId = v.versionId
    const sectionData = sectionResult.value
    const corridorData = corridor.value
    const virtualData = virtualResult.value
    const frozen = sectionSnapshot.value
    const requestBody = frozen ? sectionBody(frozen) : null
    const [sectionHash, corridorHash, virtualHash] = await Promise.all([
        sectionData ? sha256Json(sectionData) : Promise.resolve(null),
        corridorData ? sha256Json(corridorData) : Promise.resolve(null),
        virtualData ? sha256Json(virtualData) : Promise.resolve(null),
    ])
    if (input.signal.aborted) throw makeCaptureError('CANCELLED', '路由变化，导出已取消')
    const corridorRefs = corridorSourceRefs(corridorData)
    const virtualRefs = virtualSourceRefs(virtualData)
    const [corridorRefSummary, virtualRefSummary] = await Promise.all([
        summarizeRefs(corridorRefs),
        summarizeRefs(virtualRefs),
    ])
    const sourceVersionId = detectBoreholeSourceVersion()
    const sourceVersionNote = sourceVersionId === 'unknown'
        ? '响应未携带全量孔来源版本，按 unknown 记录，不按项目号推断'
        : null
    const version = snapshot.value?.version ?? context.version
    const sectionBlock = buildSectionProvenance({ responseSha256: sectionHash })
    const virtualBlock = buildVirtualProvenance({ responseSha256: virtualHash, sourceVersionId })
    const analysis = {
        section: {
            endpoint: `POST /api/v1/projects/${projectId}/analysis/section`,
            algorithmVersion: sectionData?.algorithmVersion ?? null,
            request: requestBody,
            responseSha256: sectionHash,
            resultSummary: {
                modelVersionId: sectionData?.modelVersionId ?? null,
                algorithmVersion: sectionData?.algorithmVersion ?? null,
                objectCount: sectionData?.objectCount ?? sectionData?.objects.length ?? 0,
                ringCount: sectionData?.ringCount ?? 0,
                netAreaM2: sectionData?.netAreaM2 ?? null,
                lengthM: sectionData?.lengthM ?? null,
                corridorHalfWidthM: sectionData?.corridorHalfWidthM ?? null,
                zRangeM: sectionData?.zRangeM ?? null,
                skipped: sectionData?.skipped ?? [],
            },
        },
        corridor: corridorData
            ? {
                endpoint: `POST /api/v1/projects/${projectId}/analysis/section-boreholes`,
                algorithmVersion: corridorData.algorithmVersion ?? null,
                request: requestBody,
                responseSha256: corridorHash,
                resultSummary: {
                    modelVersionId: corridorData.modelVersionId ?? null,
                    holeCount: corridorData.holeCount ?? corridorData.holes.length,
                    segmentCount: corridorData.segmentCount ?? 0,
                    corridorHalfWidthM: corridorData.corridorHalfWidthM ?? null,
                },
                sourceRefs: corridorRefSummary,
            }
            : null,
        virtualBorehole: virtualData
            ? {
                endpoint: `POST /api/v1/projects/${projectId}/analysis/virtual-borehole`,
                algorithmVersion: virtualData.algorithmVersion ?? null,
                request: {
                    modelVersionId: versionId,
                    point: { ...virtualData.point },
                    useResourceBoreholes: true,
                },
                responseSha256: virtualHash,
                resultSummary: {
                    modelVersionId: virtualData.modelVersionId ?? null,
                    layerCount: virtualData.layers.length,
                    usedNeighbors: virtualData.usedNeighbors ?? virtualData.neighbors.length,
                    nearestDistanceM: virtualData.nearestDistanceM ?? null,
                    coal31: coalLayer.value
                        ? {
                            topDepthM: coalLayer.value.topDepthM,
                            bottomDepthM: coalLayer.value.bottomDepthM,
                            thicknessM: coalLayer.value.thicknessM,
                        }
                        : null,
                },
                sourceRefs: virtualRefSummary,
            }
            : null,
        measure: preset.value.overlay === 'measure' ? buildMeasureEvidence(preset.value.displayZScale) : null,
    }
    const boreholeInput = {
        scope: 'RESOURCE',
        useResourceBoreholes: true,
        requestedVersionId: versionId,
        sourceVersionId,
        sourceVersionNote,
        responses: {
            sectionSha256: sectionHash,
            corridorSha256: corridorHash,
            virtualBoreholeSha256: virtualHash,
        },
        corridorSourceRefs: corridorRefSummary,
        virtualSourceRefs: virtualRefSummary,
        frozenBoreholeSnapshotSha256: version?.boreholeSnapshotSha256 ?? null,
        note: '版本冻结 boreholeSnapshotSha256 仅证明版本原生快照，不能证明全量 RESOURCE 输入；全量响应摘要与来源引用另列。',
    }
    const requests = snapshotCaptureRequestLog(requestLog) as ProvenanceRequest[]
    if (input.signal.aborted) throw makeCaptureError('CANCELLED', '路由变化，导出已取消')
    return buildProvenance({
        preset: preset.value,
        projectId,
        versionId,
        source: context.context.source,
        file: input.file,
        dpr: input.dpr,
        sha256: input.sha256,
        byteLength: input.byteLength,
        camera: buildCameraProvenance(),
        origin: resolveOriginProvenance(),
        visibleLayers: legendItems.value.map(item => item.name),
        visibleObjects: buildVisibleObjects(),
        dataSources: buildDataSources(),
        requests,
        analysis,
        boreholeInput,
        section: sectionBlock,
        virtualBorehole: virtualBlock,
        measure: buildMeasureProvenance(),
        package: buildPackageProvenance(),
        chart: preset.value.overlay === 'profile2d' ? buildChartProvenance() : null,
        legend: { position: 'bottom-right', items: legendItems.value.length, fontPx: 12 },
    })
}

function cancelActiveExport(reason = 'route-change') {
    void reason
    const controller = exportController
    exportController = null
    exportingRevision = null
    try { controller?.abort() } catch { /* ignore */ }
}

async function exportFigurePng(options: { revision?: number } = {}) {
    if (exportingRevision !== null) {
        throw makeCaptureError('CONCURRENT_EXPORT', '已有导出正在进行，拒绝并发导出')
    }
    const v = validation.value
    if (v.error) throw makeCaptureError(v.error.code, v.error.message, v.error.title)
    const fatal = fatalError.value
    if (fatal) throw makeCaptureError(fatal.code, fatal.message, fatal.title)
    const rev = revision.value
    if (typeof options?.revision !== 'number' || options.revision !== rev) {
        throw makeCaptureError(
            'STALE_REVISION',
            `revision ${String(options?.revision ?? '（缺失）')} 已失效（当前 ${rev}），请重新 await ready()`,
        )
    }
    if (readyRevision !== rev) {
        throw makeCaptureError('NOT_READY', '当前 revision 尚未 ready，请先 await window.geomineCapture.ready()')
    }
    const controller = new AbortController()
    exportController = controller
    exportingRevision = rev
    const signal = controller.signal
    const ensureActive = () => {
        if (signal.aborted || revision.value !== rev) {
            throw makeCaptureError('CANCELLED', '路由变化，导出已取消')
        }
    }
    try {
        ensureActive()
        await nextTick()
        ensureActive()
        const { width, height, dpr, supersample } = preset.value.output
        let dataUrl: string | null = null
        if (preset.value.overlay === 'profile2d') {
            const chart = sectionChartRef.value
            dataUrl = await abortable(chart ? chart.capturePng(width, height, supersample) : Promise.resolve(null), signal)
        } else {
            const stage = stageRef.value
            dataUrl = await abortable(stage ? stage.capturePng(width, height, supersample) : Promise.resolve(null), signal)
            ensureActive()
            if (dataUrl && preset.value.overlay === 'measure') {
                dataUrl = await abortable(compositeMeasure(dataUrl, width, height), signal)
            }
            if (dataUrl && preset.value.overlay === 'virtual') {
                dataUrl = await abortable(compositeVirtual(dataUrl, width, height), signal)
            }
        }
        ensureActive()
        if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
            throw makeCaptureError('EXPORT_FAILED', '导出失败：画布尚未就绪或数据不完整。')
        }
        const blob = dataUrlToBlob(dataUrl)
        const sha256 = await abortable(sha256Blob(blob), signal)
        ensureActive()
        const file = buildExportFilename(
            preset.value.id,
            FIGURE_SLUGS[preset.value.id],
            v.versionId,
        )
        const provenance = await buildCurrentProvenance({
            file, dpr, sha256, byteLength: blob.size, signal,
        })
        ensureActive()
        const provenanceFile = file.replace(/\.png$/, '.provenance.json')
        lastExport.value = { file, hash: sha256 }
        return {
            blob,
            provenance,
            file,
            provenanceFile,
            sha256,
            revision: rev,
        }
    } catch (err) {
        if (signal.aborted) throw makeCaptureError('CANCELLED', '路由变化，导出已取消')
        throw err
    } finally {
        if (exportController === controller) {
            exportController = null
            exportingRevision = null
        }
    }
}

/** 图 5-5：把 P1/P2、连线与工程距离画进 PNG（白底红字，按输出倍率缩放） */
async function compositeMeasure(dataUrl: string, width: number, height: number): Promise<string> {
    const overlay = measureOverlay.value
    if (!overlay) return dataUrl
    const image = await loadImage(dataUrl)
    if (!image) return dataUrl
    const scale = width / 1920
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const p1 = { x: overlay.p1.x * width, y: overlay.p1.y * height }
    const p2 = { x: overlay.p2.x * width, y: overlay.p2.y * height }
    ctx.strokeStyle = '#B4442E'
    ctx.lineWidth = 2 * scale
    ctx.beginPath()
    ctx.moveTo(p1.x, p1.y)
    ctx.lineTo(p2.x, p2.y)
    ctx.stroke()
    for (const [label, point, align] of [['P1', p1, 'right'], ['P2', p2, 'left']] as const) {
        ctx.beginPath()
        ctx.arc(point.x, point.y, 5 * scale, 0, Math.PI * 2)
        ctx.fillStyle = '#ffffff'
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#B4442E'
        ctx.font = `600 ${18 * scale}px Inter, "Noto Sans SC", sans-serif`
        ctx.textAlign = align
        ctx.fillText(label, point.x + (align === 'right' ? -12 : 12) * scale, point.y - 10 * scale)
    }
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
    const label = `D = ${measureDistanceText.value}`
    ctx.font = `600 ${20 * scale}px Inter, "Noto Sans SC", sans-serif`
    ctx.textAlign = 'center'
    const textWidth = ctx.measureText(label).width
    ctx.fillStyle = 'rgba(255,255,255,.86)'
    ctx.fillRect(mid.x - textWidth / 2 - 8 * scale, mid.y - 38 * scale, textWidth + 16 * scale, 28 * scale)
    ctx.fillStyle = '#111111'
    ctx.fillText(label, mid.x, mid.y - 18 * scale)
    return canvas.toDataURL('image/png')
}

/** 图 5-7：把虚拟孔层柱 inset 画进 PNG 右下角（按输出倍率缩放） */
async function compositeVirtual(dataUrl: string, width: number, height: number): Promise<string> {
    const scale = width / 1920
    const inset = await virtualInsetDataUrl(Math.round(720 * scale), Math.round(560 * scale), 2, scale)
    const image = await loadImage(dataUrl)
    if (!image) return dataUrl
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const marker = virtualOverlay.value
    if (marker) {
        const x = marker.x * width
        ctx.strokeStyle = '#B4442E'
        ctx.lineWidth = 2 * scale
        ctx.setLineDash([10 * scale, 7 * scale])
        ctx.beginPath()
        ctx.moveTo(x, marker.topY * height)
        ctx.lineTo(x, marker.bottomY * height)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.arc(x, marker.midY * height, 5 * scale, 0, Math.PI * 2)
        ctx.fillStyle = '#ffffff'
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#B4442E'
        ctx.font = `600 ${16 * scale}px Inter, "Noto Sans SC", sans-serif`
        ctx.textAlign = 'right'
        ctx.fillText('取样点 · 剖面中点', x - 12 * scale, marker.midY * height - 8 * scale)
    }
    const box = {
        width: 620 * scale,
        height: 500 * scale,
        x: width - 620 * scale - 40 * scale,
        y: height - 500 * scale - 40 * scale,
    }
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeStyle = '#111111'
    ctx.lineWidth = 1 * scale
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1)
    ctx.fillStyle = '#111111'
    ctx.font = `600 ${18 * scale}px Inter, "Noto Sans SC", sans-serif`
    ctx.textAlign = 'left'
    ctx.fillText('取样点与预测层段柱状图', box.x + 16 * scale, box.y + 30 * scale)
    ctx.font = `${12 * scale}px Inter, "Noto Sans SC", sans-serif`
    ctx.fillStyle = '#444444'
    ctx.fillText(`最近邻孔 ${nearestNeighborText.value}`, box.x + 16 * scale, box.y + 52 * scale)
    ctx.fillText(`煤3-1 顶/底/厚 ${coalText.value}`, box.x + 16 * scale, box.y + 70 * scale)
    if (inset) {
        const insetImage = await loadImage(inset)
        if (insetImage) {
            ctx.drawImage(insetImage, box.x + 8 * scale, box.y + 82 * scale,
                box.width - 16 * scale, box.height - 92 * scale)
        }
    }
    return canvas.toDataURL('image/png')
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => resolve(null)
        image.src = src
    })
}

function formatFixed(value: number, digits: number) {
    return value.toFixed(digits)
}

// ==================== 路由、快捷键与脚本 API 生命周期 ====================

let installedApi: { ready: (options?: { timeoutMs?: number }) => Promise<unknown>; exportPng: (options?: { revision?: number }) => Promise<unknown> } | null = null

function installCaptureApi() {
    if (validation.value.error) {
        uninstallCaptureApi()
        return
    }
    if (installedApi) return
    const api = {
        ready: (options?: { timeoutMs?: number }) => waitPageReady(options ?? {}),
        exportPng: (options?: { revision?: number }) => exportFigurePng(options ?? {}),
    }
    installedApi = api
    ;(window as any).geomineCapture = api
}

function uninstallCaptureApi() {
    if ((window as any).geomineCapture === installedApi) {
        delete (window as any).geomineCapture
    }
    installedApi = null
}

function returnTarget(): string | null {
    const v = validation.value
    if (!v.projectId || !v.versionId) return null
    if (paramError.value && paramError.value.code !== 'INVALID_PARAM') return null
    let url = workspaceLink(v.projectId, v.versionId)
    if (v.mode) url += `${url.includes('?') ? '&' : '?'}mode=${encodeURIComponent(v.mode)}`
    return url
}

function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    const target = returnTarget()
    if (!target) return
    event.preventDefault()
    void router.push(target)
}

let previousLoadKey = loadKey.value

watch(() => route.fullPath, () => {
    const oldLoadKey = previousLoadKey
    const nextValidation = validation.value
    cancelActiveExport('route-change')
    revision.value += 1
    readyRevision = 0
    try { revisionAbort.abort() } catch { /* ignore */ }
    revisionAbort = new AbortController()
    if (nextValidation.error) {
        abortLoadFigure()
        uninstallCaptureApi()
        if (oldLoadKey !== nextValidation.loadKey) {
            previousLoadKey = nextValidation.loadKey
            resetFigureState()
            loadedKey = ''
        }
    } else {
        installCaptureApi()
        if (oldLoadKey !== nextValidation.loadKey) {
            previousLoadKey = nextValidation.loadKey
            resetCaptureRequestLog(requestLog)
            abortLoadFigure()
            resetFigureState()
            loadedKey = ''
        }
    }
    void nextTick(updatePreviewScale)
})

watch(
    () => [
        context.contextKey,
        context.ready,
        context.isJava,
        context.error?.title ?? '',
        context.emptyReason ?? '',
        loadKey.value,
        validation.value.error?.code ?? '',
    ] as const,
    () => {
        const v = validation.value
        if (v.error) {
            abortLoadFigure()
            return
        }
        if (!context.isJava) {
            abortLoadFigure()
            return
        }
        if (!context.ready || context.error || context.emptyReason) return
        if (String(context.projectId ?? '') !== v.projectId || String(context.versionId ?? '') !== v.versionId) return
        if (loadedKey === loadKey.value && dataLoaded.value && !dataErrorInfo.value) return
        void loadFigureData()
    },
    { immediate: true },
)

watch(virtualResult, async () => {
    await nextTick()
    renderInsetChart()
})

watch(clean, () => {
    void nextTick(updatePreviewScale)
})

onMounted(() => {
    window.addEventListener('keydown', onKeydown)
    installCaptureApi()
    // 白底路由不开放 remote=1 调试桥：清理可能由上一页残留的控制桥对象
    try {
        if ((window as any).__geomine) delete (window as any).__geomine
    } catch { /* ignore */ }
    updatePreviewScale()
    if (typeof ResizeObserver !== 'undefined' && stageHostRef.value) {
        stageResizeObserver = new ResizeObserver(() => updatePreviewScale())
        stageResizeObserver.observe(stageHostRef.value)
    }
    void nextTick(updatePreviewScale)
})

onUnmounted(() => {
    window.removeEventListener('keydown', onKeydown)
    uninstallCaptureApi()
    cancelActiveExport('unmount')
    revision.value += 1
    try { revisionAbort.abort() } catch { /* ignore */ }
    abortLoadFigure()
    stopCaptureRequestLog(requestLog)
    stageResizeObserver?.disconnect()
    stageResizeObserver = null
    insetChart?.dispose()
    insetChart = null
})



</script>

<style scoped>
.thesis-page {
    --paper: #ffffff;
    --ink: #111111;
    --ink-2: #444444;
    --rule: #9a9a9a;
    --rule-light: #e6e6e6;
    --anno: #b4442e;
    display: flex;
    flex-direction: column;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: var(--paper);
    color: var(--ink);
    font-family: Inter, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
}

.capture-stage {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: var(--paper);
}
.is-clean .capture-stage { padding: 0; }

.preview-fit {
    position: relative;
    overflow: hidden;
    background: var(--paper);
    flex: none;
}

.paper-canvas {
    position: absolute;
    left: 0;
    top: 0;
    width: 1920px;
    height: 1080px;
    transform-origin: top left;
    background: var(--paper);
    overflow: hidden;
}

.paper-stage, .paper-chart { position: absolute; inset: 0; width: 100%; height: 100%; }
.paper-legend.is-virtual { top: 4%; left: 4%; right: auto; bottom: auto; }
.paper-legend {
    position: absolute; right: 4.2%; bottom: 5%; z-index: 5;
    display: flex; flex-wrap: wrap; gap: 4px 12px; max-width: 44%;
    padding: 0; background: transparent; color: var(--ink); font-size: 12px; line-height: 1.4;
    pointer-events: none;
}
.legend-title { width: 100%; color: var(--ink-2); font-size: 11px; letter-spacing: .08em; }
.legend-item { display: inline-flex; align-items: center; gap: 5px; color: var(--ink); font-size: 12px; }
.legend-item i { width: 14px; height: 8px; border: 1px solid rgba(17, 17, 17, .35); }
.measure-overlay { position: absolute; inset: 0; z-index: 4; width: 100%; height: 100%; pointer-events: none; }
.virtual-inset {
    position: absolute; right: 3%; bottom: 5%; z-index: 5; width: 38%; min-width: 280px;
    padding: 8px 10px; border: 1px solid rgba(17, 17, 17, .35);
    background: rgba(255, 255, 255, .94); color: var(--ink); font-size: 10px;
}
.vi-head { display: flex; flex-direction: column; gap: 2px; padding-bottom: 4px; border-bottom: 1px solid var(--rule-light); }
.vi-head b { font-size: 11px; }
.vi-head span { color: var(--ink-2); font-family: 'JetBrains Mono', Consolas, monospace; font-size: 9px; }
.vi-chart { width: 100%; height: 300px; }
.vi-metrics { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--ink-2); }
.vi-metrics b { color: var(--ink); font-weight: 600; }
.paper-error {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 9px; padding: 40px; text-align: center; color: var(--ink); background: var(--paper);
}
.paper-error b { font-size: 18px; }
.paper-error span { max-width: 720px; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.paper-error small { color: var(--rule); font-family: Consolas, monospace; }
.paper-loading {
    position: absolute; inset: 0; z-index: 6; display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 10px; color: var(--ink-2); background: rgba(255, 255, 255, .7);
}
.paper-loading small { font-size: 11px; font-family: 'JetBrains Mono', Consolas, monospace; }
.spinner {
    width: 22px; height: 22px; border: 2px solid rgba(17, 17, 17, .15); border-top-color: var(--ink);
    border-radius: 50%; animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.capture-caption {
    flex: none;
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 18px; padding: 10px 20px;
    border-top: 1px solid #cdd5df; background: var(--paper); color: var(--ink-2); font-size: 11px; line-height: 1.6;
}
.caption-figure { color: var(--ink); font-weight: 600; }
.caption-note { color: #6c7784; }
.caption-status { color: #1d6b45; }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
