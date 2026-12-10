<template>
    <main class="thesis-page" :class="{ 'is-clean': clean }" data-testid="thesis-page"
        :data-clean="clean ? '1' : '0'" :data-figure-id="figureId" :data-context-key="context.contextKey">
        <!-- 控制条：导出时排除；按 H / ?clean=1 隐藏后只剩纯白画布 -->
        <header v-if="!clean" class="capture-bar">
            <button class="bar-back" type="button" @click="backToWorkspace">← 返回工作台</button>
            <div class="bar-title">
                <span>论文截图模式</span>
                <b>{{ preset.shortLabel }} · {{ preset.title }}</b>
            </div>
            <SourceBadge />
            <span v-if="context.isJava" class="bar-version">{{ context.versionSummary }}</span>
            <div class="bar-chips" role="tablist" aria-label="图号预设">
                <button v-for="item in CAPTURE_PRESETS" :key="item.id" type="button" role="tab"
                    :aria-selected="item.id === figureId" :class="{ active: item.id === figureId }"
                    @click="selectFigure(item.id)">
                    {{ item.shortLabel }}
                </button>
            </div>
            <div class="bar-meta">
                <span>{{ preset.output.width }}×{{ preset.output.height }}</span>
                <span>2×</span>
                <span>{{ preset.output.format }}</span>
                <span>白底</span>
                <span v-if="preset.output.count > 1">×{{ preset.output.count }} 张</span>
            </div>
            <div class="bar-actions">
                <button type="button" class="bar-ghost" @click="toggleClean" title="快捷键 H">隐藏界面</button>
                <button type="button" class="bar-export" disabled title="U03 接入 RendererManager.capturePng 与 provenance">
                    导出 PNG（U03）
                </button>
            </div>
        </header>

        <!-- 画布：始终白底；clean 时铺满窗口 -->
        <section class="capture-stage" aria-label="论文截图纯白画布">
            <div class="paper-canvas" :class="{ 'is-clean': clean }">
                <template v-if="context.error">
                    <div class="paper-error">
                        <b>{{ context.error.title }}</b>
                        <span>{{ context.error.message }}</span>
                        <small v-if="context.error.traceId">traceId {{ context.error.traceId }}</small>
                    </div>
                </template>
                <template v-else>
                    <!-- U02 用无数据的构图占位；U03 用真实 Three.js / ECharts 渲染替换 -->
                    <svg class="paper-art" viewBox="0 0 1600 900" role="img"
                        :aria-label="`${preset.shortLabel} ${preset.title} 构图占位`">
                        <g v-if="preset.kind === '2d'">
                            <line x1="120" y1="760" x2="1500" y2="760" stroke="#9A9A9A" stroke-width="2" />
                            <line x1="120" y1="760" x2="120" y2="120" stroke="#9A9A9A" stroke-width="2" />
                            <g v-for="(band, index) in paperBands" :key="`2d-${index}`">
                                <path :d="band.path" :fill="band.color" stroke="#ffffff" stroke-width="1" />
                            </g>
                            <text x="810" y="838" text-anchor="middle" fill="#444444" font-size="20"
                                font-family="Inter, 'Noto Sans SC', sans-serif">沿线距离 / m（U03 接入真实轴范围）</text>
                            <text x="52" y="440" text-anchor="middle" fill="#444444" font-size="20"
                                transform="rotate(-90 52 440)"
                                font-family="Inter, 'Noto Sans SC', sans-serif">真实标高 / m</text>
                        </g>
                        <g v-else>
                            <g v-for="(slab, index) in paperSlabs" :key="`3d-${index}`">
                                <path :d="slab.path" :fill="slab.color" stroke="#ffffff" stroke-width="2" />
                            </g>
                            <path v-if="preset.id === 'fig5-4' || preset.id === 'fig5-5' || preset.id === 'fig5-7'"
                                d="M 300 650 L 1300 470 L 1300 540 L 300 720 Z"
                                fill="rgba(180,68,46,.18)" stroke="#B4442E" stroke-width="2" />
                        </g>
                    </svg>

                    <div class="paper-legend" aria-label="极简图例占位">
                        <span class="legend-title">图例</span>
                        <span v-for="swatch in legendSwatches" :key="swatch.name" class="legend-item">
                            <i :style="{ background: swatch.color }"></i>{{ swatch.name }}
                        </span>
                    </div>
                </template>
            </div>
        </section>

        <footer v-if="!clean" class="capture-caption">
            <span>图注（仅界面显示，不导出）：{{ preset.description }}</span>
            <span class="caption-note">{{ preset.notes }}</span>
            <span class="caption-hint">H 隐藏界面 · ←/→ 切换图号 · Esc 返回工作台</span>
        </footer>
    </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SourceBadge from '@/components/common/SourceBadge.vue'
import { CAPTURE_PRESETS, findCapturePreset, isFigureId, resolveFigureId, type FigureId } from '@/capture/presets'
import { useProjectContext } from '@/composables/useProjectContext'
import { workspaceLink } from '@/router/links'

/**
 * 论文截图模式（二期 U02 路由骨架）。
 *
 * 业主确认：白底、无干扰元素；截图模式不再包含图 5-3。
 * U02 交付：图号路由/预设、?fig= 与 ?clean=1 参数、H/←/→/Esc 快捷键、
 * 纯白画布与上下文错误提示。
 * U03 交付：真实 Three.js/ECharts 渲染、相机预设、2× 超采样、PNG 合成与 provenance。
 */
const route = useRoute()
const router = useRouter()
const context = useProjectContext({ syncUrl: true, resolveVersion: true })

/** 路径图号优先；缺省/非法时用 ?fig=，再回退 fig5-4 */
const figureId = computed<FigureId>(() => {
    const fromPath = route.params.figureId
    if (isFigureId(fromPath)) return fromPath
    const fromQuery = Array.isArray(route.query.fig) ? route.query.fig[0] : route.query.fig
    return resolveFigureId(fromQuery ?? fromPath)
})
const preset = computed(() => findCapturePreset(figureId.value))

const clean = ref(readClean(route.query.clean))

function readClean(value: unknown) {
    const text = Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')
    return text === '1' || text === 'true'
}

/** 切换图号：更新路径并保留 version/clean 等 query */
async function selectFigure(next: FigureId) {
    if (next === figureId.value) return
    const query = { ...route.query }
    delete query.fig
    await router.replace({
        name: 'ThesisCapture',
        params: { projectId: String(route.params.projectId ?? ''), figureId: next },
        query,
    })
}

/** 同步 clean 到 URL；保留其它参数 */
async function setClean(value: boolean) {
    const query = { ...route.query }
    if (value) query.clean = '1'
    else delete query.clean
    await router.replace({ query })
}

async function toggleClean() {
    clean.value = !clean.value
    await setClean(clean.value)
}

function backToWorkspace() {
    router.push(workspaceLink(String(route.params.projectId ?? ''), context.isJava ? context.versionId : null))
}

function onKeydown(event: KeyboardEvent) {
    if (event.key === 'h' || event.key === 'H') {
        event.preventDefault()
        void toggleClean()
        return
    }
    if (event.key === 'Escape') {
        event.preventDefault()
        backToWorkspace()
        return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const index = CAPTURE_PRESETS.findIndex(item => item.id === figureId.value)
        const delta = event.key === 'ArrowRight' ? 1 : -1
        const next = CAPTURE_PRESETS[(index + delta + CAPTURE_PRESETS.length) % CAPTURE_PRESETS.length]
        void selectFigure(next.id)
    }
}

// URL 变化（浏览器前进/后退、直接改 ?clean=）同步到 clean 状态
watch(() => route.query.clean, value => { clean.value = readClean(value) })

onMounted(() => {
    window.addEventListener('keydown', onKeydown)
    // 非法或缺失图号时把 URL 规范化为有效预设，保证分享/刷新一致
    const rawPath = String(route.params.figureId ?? '')
    if (figureId.value !== rawPath) {
        void router.replace({
            name: 'ThesisCapture',
            params: { projectId: String(route.params.projectId ?? ''), figureId: figureId.value },
            query: route.query,
        })
    }
})

onUnmounted(() => {
    window.removeEventListener('keydown', onKeydown)
})

/**
 * 占位构图：只使用中性灰与设计稿的地质色带，不写任何指标数字；
 * U03 用真实 catalog 层色与数据替换。
 */
const paperBands = [
    { color: '#E7D5AC', path: 'M 160 210 L 1500 200 L 1500 260 L 160 280 Z' },
    { color: '#B0815C', path: 'M 160 280 L 1500 260 L 1500 330 L 160 350 Z' },
    { color: '#E0AE55', path: 'M 160 350 L 1500 330 L 1500 430 L 160 450 Z' },
    { color: '#5AA9A0', path: 'M 160 450 L 1500 430 L 1500 520 L 160 540 Z' },
    { color: '#4C7099', path: 'M 160 540 L 1500 520 L 1500 600 L 160 620 Z' },
    { color: '#8E7C92', path: 'M 160 620 L 1500 600 L 1500 660 L 160 680 Z' },
    { color: '#33373D', path: 'M 160 680 L 1500 660 L 1500 700 L 160 720 Z' },
    { color: '#8B99A8', path: 'M 160 720 L 1500 700 L 1500 760 L 160 760 Z' },
]

const paperSlabs = [
    { color: '#E7D5AC', path: 'M 300 620 L 1000 480 L 1300 530 L 600 680 Z' },
    { color: '#B0815C', path: 'M 300 650 L 1000 510 L 1300 560 L 600 710 Z' },
    { color: '#E0AE55', path: 'M 300 680 L 1000 540 L 1300 590 L 600 740 Z' },
    { color: '#5AA9A0', path: 'M 300 710 L 1000 570 L 1300 620 L 600 770 Z' },
    { color: '#4C7099', path: 'M 300 740 L 1000 600 L 1300 650 L 600 800 Z' },
    { color: '#8E7C92', path: 'M 300 770 L 1000 630 L 1300 680 L 600 830 Z' },
    { color: '#33373D', path: 'M 300 795 L 1000 655 L 1300 705 L 600 855 Z' },
    { color: '#8B99A8', path: 'M 300 820 L 1000 680 L 1300 730 L 600 880 Z' },
]

const legendSwatches = [
    { name: '覆盖层', color: '#E7D5AC' },
    { name: '土层', color: '#B0815C' },
    { name: '砂岩', color: '#E0AE55' },
    { name: '粉砂岩', color: '#5AA9A0' },
    { name: '泥岩', color: '#4C7099' },
    { name: '煤3-1', color: '#33373D' },
]
</script>

<style scoped>
.thesis-page {
    --paper: #ffffff;
    --ink: #111111;
    --ink-2: #444444;
    --rule: #9a9a9a;
    --rule-light: #e6e6e6;
    display: grid;
    grid-template-rows: 56px minmax(0, 1fr) auto;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #e9edf2;
    color: var(--ink);
    font-family: Inter, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif;
}

.thesis-page.is-clean {
    grid-template-rows: 1fr;
    background: var(--paper);
}

.capture-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 16px;
    background: #0a111d;
    color: #e8f0fa;
    border-bottom: 1px solid #1e3149;
    font-size: 11px;
}

.bar-back {
    height: 30px;
    padding: 0 10px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
    font-size: 11px;
}

.bar-back:hover { border-color: #57def4; color: #e8f0fa; }

.bar-title {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 190px;
}

.bar-title span {
    color: #7c93ab;
    font: 600 9px Bahnschrift, sans-serif;
    letter-spacing: .14em;
}

.bar-title b { font-size: 12px; font-weight: 600; }

.bar-version {
    color: #57def4;
    font: 600 10px Bahnschrift, 'Noto Sans SC', sans-serif;
    white-space: nowrap;
}

.bar-chips {
    display: flex;
    gap: 4px;
    margin-left: 6px;
}

.bar-chips button {
    height: 28px;
    padding: 0 9px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
    font-size: 11px;
}

.bar-chips button.active {
    border-color: #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
}

.bar-meta {
    display: flex;
    gap: 8px;
    margin-left: 6px;
    color: #7c93ab;
    font: 10px 'JetBrains Mono', Consolas, monospace;
}

.bar-actions {
    display: flex;
    gap: 6px;
    margin-left: auto;
}

.bar-ghost,
.bar-export {
    height: 30px;
    padding: 0 12px;
    border-radius: 3px;
    font-size: 11px;
}

.bar-ghost {
    border: 1px solid #304760;
    background: transparent;
    color: #a9bed4;
    cursor: pointer;
}

.bar-export {
    border: 1px solid #57def4;
    background: rgba(87, 222, 244, .14);
    color: #57def4;
    cursor: not-allowed;
    opacity: .8;
}

.capture-stage {
    display: grid;
    place-items: center;
    min-height: 0;
    padding: 18px;
    overflow: hidden;
}

.is-clean .capture-stage {
    padding: 0;
    background: var(--paper);
}

.paper-canvas {
    position: relative;
    width: min(100%, calc((100vh - 150px) * 16 / 9));
    aspect-ratio: 16 / 9;
    background: var(--paper);
    box-shadow: 0 8px 32px rgba(7, 18, 29, .25);
}

.paper-canvas.is-clean {
    width: min(100vw, calc(100vh * 16 / 9));
    max-width: 100vw;
    max-height: 100vh;
    box-shadow: none;
}

.paper-art {
    display: block;
    width: 100%;
    height: 100%;
}

.paper-legend {
    position: absolute;
    right: 4.2%;
    bottom: 5%;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    max-width: 38%;
    padding: 0;
    background: transparent;
    color: var(--ink);
    font-size: 12px;
    line-height: 1.4;
}

.legend-title {
    width: 100%;
    color: var(--ink-2);
    font-size: 11px;
    letter-spacing: .08em;
}

.legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink);
    font-size: 12px;
}

.legend-item i {
    width: 14px;
    height: 8px;
    border: 1px solid rgba(17, 17, 17, .35);
}

.paper-error {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 40px;
    text-align: center;
    color: var(--ink);
}

.paper-error b { font-size: 18px; }
.paper-error span { max-width: 680px; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.paper-error small { color: var(--rule); font-family: Consolas, monospace; }

.capture-caption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 8px 18px;
    padding: 10px 20px;
    border-top: 1px solid #cdd5df;
    background: #f5f7fa;
    color: var(--ink-2);
    font-size: 11px;
    line-height: 1.6;
}

.caption-note { color: #6c7784; }
.caption-hint { margin-left: auto; color: #8b95a1; }

@media (max-width: 1100px) {
    .bar-meta { display: none; }
    .bar-title { min-width: 0; }
}

@media (max-width: 760px) {
    .thesis-page { grid-template-rows: auto minmax(0, 1fr) auto; }
    .capture-bar { flex-wrap: wrap; padding: 8px 12px; }
    .bar-chips { overflow-x: auto; }
    .bar-actions { margin-left: 0; }
    .capture-stage { padding: 8px; }
    .paper-canvas { width: 100%; }
}
</style>
