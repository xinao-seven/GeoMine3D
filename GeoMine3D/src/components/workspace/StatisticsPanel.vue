<template>
    <section ref="rootRef" class="statistics-panel" data-testid="statistics-panel"
        :data-view="store.activeView"
        :data-source="store.source"
        :data-unit="store.unit"
        :data-bin-count="store.binCount"
        :data-loading="store.loading ? '1' : '0'"
        :data-loaded="store.loaded ? '1' : '0'"
        :data-assets-count="attr(kpis.strataObjects)"
        :data-layers-count="attr(kpis.strataLayers)"
        :data-boreholes-count="attr(kpis.boreholes)"
        :data-segments-count="attr(kpis.segments)"
        :data-roadways-count="attr(kpis.roadways)"
        :data-workingfaces-count="attr(kpis.workingFaces)"
        :data-settlement-count="attr(kpis.settlementFields)"
        :data-thickness-valid="store.thickness.validCount"
        :data-thickness-missing="store.thickness.missingCount"
        :data-thickness-negative="store.holes.thickness.negativeCount"
        :data-thickness-zero="store.holes.thickness.zeroCount"
        :data-thickness-bin-total="store.thickness.binTotal"
        :data-thickness-min="attr(store.thickness.min)"
        :data-thickness-max="attr(store.thickness.max)"
        :data-thickness-bins="JSON.stringify(store.thickness.bins)"
        :data-elevation-valid="store.elevation.validCount"
        :data-elevation-missing="store.elevation.missingCount"
        :data-elevation-bin-total="store.elevation.binTotal"
        :data-elevation-min="attr(store.elevation.min)"
        :data-elevation-max="attr(store.elevation.max)"
        :data-elevation-bins="JSON.stringify(store.elevation.bins)"
        :data-context-key="store.contextKey"
        :data-project-id="store.project?.id || ''"
        :data-version-id="store.version?.id || ''"
        :data-source-version="store.sourceVersion || ''"
        :data-last-loaded="store.lastLoadedAt ?? ''"
        :data-filter-active="store.selectedBinInfo ? '1' : '0'"
        :data-filter-hit="store.filteredHoleResult.hitCount"
        :data-filter-total="store.filteredHoleResult.totalCount"
        :data-assets-error="store.assetsError ? '1' : '0'"
        :data-boreholes-error="store.boreholesError ? '1' : '0'"
        :data-auxiliary-error="store.auxiliaryError ? '1' : '0'"
        :data-settlement-error="store.settlementError ? '1' : '0'">
        <header class="sp-head">
            <div class="sp-title-block">
                <span class="sp-kicker">STATISTICS / {{ viewKicker }}</span>
                <h2 data-testid="stat-view-title">{{ viewTitle }}</h2>
            </div>
            <div class="sp-head-meta">
                <span class="sp-chip source" data-testid="stat-active-source">{{ store.sourceLabel }} · {{ store.source }}</span>
                <span class="sp-chip" data-testid="stat-active-version">
                    {{ store.project?.name || '—' }} · 版本 {{ store.version?.id || '—' }}
                </span>
                <span class="sp-chip mono" data-testid="stat-loaded-at">
                    刷新 {{ loadedAtText }}
                </span>
            </div>
        </header>

        <div v-if="store.metaLoading && !store.version" class="sp-gate" data-testid="stat-meta-loading">
            <span class="spinner"></span>
            <span>正在读取项目与 READY 版本元数据…</span>
        </div>

        <div v-else-if="store.metaError" class="sp-gate error" data-testid="stat-blocked">
            <span class="sg-kicker">STATISTICS BLOCKED</span>
            <b>无法读取可统计的 READY 版本</b>
            <p>{{ store.metaError }}</p>
            <el-button size="small" data-testid="stat-retry-meta" @click="store.retryEndpoint('meta')">
                重试项目/版本
            </el-button>
        </div>

        <template v-else>
            <div v-if="store.error" class="sp-errors" data-testid="stat-errors">
                <div v-if="store.metaError" class="sp-error-chip" data-testid="stat-meta-error">
                    <b>项目/版本</b><span>{{ store.metaError }}</span>
                    <button type="button" @click="store.retryEndpoint('meta')">重试</button>
                </div>
                <div v-if="store.assetsError" class="sp-error-chip" data-testid="stat-assets-error">
                    <b>地层资产</b><span>{{ store.assetsError }}</span>
                    <button type="button" data-testid="stat-retry-assets" @click="store.retryEndpoint('assets')">重试</button>
                </div>
                <div v-if="store.boreholesError" class="sp-error-chip" data-testid="stat-boreholes-error">
                    <b>钻孔层段（{{ store.source }}）</b><span>{{ store.boreholesError }}</span>
                    <button type="button" data-testid="stat-retry-boreholes" @click="store.retryEndpoint('boreholes')">重试</button>
                </div>
                <div v-if="store.auxiliaryError" class="sp-error-chip" data-testid="stat-auxiliary-error">
                    <b>工程模型</b><span>{{ store.auxiliaryError }}</span>
                    <button type="button" data-testid="stat-retry-auxiliary" @click="store.retryEndpoint('auxiliary')">重试</button>
                </div>
                <div v-if="store.settlementError" class="sp-error-chip" data-testid="stat-settlement-error">
                    <b>沉陷场</b><span>{{ store.settlementError }}</span>
                    <button type="button" data-testid="stat-retry-settlement" @click="store.retryEndpoint('settlement')">重试</button>
                </div>
            </div>

            <div v-if="store.loading && !store.loaded" class="sp-loading" data-testid="stat-loading">
                <span class="spinner"></span>
                <span>正在读取当前版本的统计元数据…</span>
            </div>

            <!-- 四个互斥视图：stat=mine|holes|strata|engineering；旧节点随 v-if 卸载 -->
            <div class="sp-body">
                <MineOverviewView v-if="store.activeView === 'mine'" key="view-mine" class="sp-view" />
                <HolesSegmentsView v-else-if="store.activeView === 'holes'" key="view-holes" class="sp-view" />
                <StrataModelView v-else-if="store.activeView === 'strata'" key="view-strata" class="sp-view" />
                <EngineeringSettlementView v-else key="view-engineering" class="sp-view" />
            </div>
        </template>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计中央面板（P6b）：占据中央区可用高度，四视图互斥渲染。
 * 旧底栏统计组件已移除；根节点保留 data-* 口径供独立复算与自动化核对。
 */
import { computed } from 'vue'
import { useStatisticsStore } from '@/stores/statisticsStore'
import MineOverviewView from '@/components/workspace/statistics/MineOverviewView.vue'
import HolesSegmentsView from '@/components/workspace/statistics/HolesSegmentsView.vue'
import StrataModelView from '@/components/workspace/statistics/StrataModelView.vue'
import EngineeringSettlementView from '@/components/workspace/statistics/EngineeringSettlementView.vue'

const store = useStatisticsStore()
const kpis = computed(() => store.kpis)

const VIEW_META = {
    mine: { title: '矿区概况', kicker: 'MINE' },
    holes: { title: '钻孔与层段', kicker: 'HOLES' },
    strata: { title: '地层模型', kicker: 'STRATA' },
    engineering: { title: '工程与沉陷', kicker: 'ENGINEERING' },
} as const

const viewTitle = computed(() => VIEW_META[store.activeView].title)
const viewKicker = computed(() => VIEW_META[store.activeView].kicker)
const loadedAtText = computed(() => {
    if (!store.lastLoadedAt) return '—'
    const date = new Date(store.lastLoadedAt)
    return Number.isNaN(date.getTime())
        ? '—'
        : date.toLocaleTimeString('zh-CN', { hour12: false })
})

function attr(value: number | null | undefined) {
    return value === null || value === undefined ? '' : String(value)
}
</script>

<style scoped>
.statistics-panel {
    height: 100%; min-height: 0; display: flex; flex-direction: column;
    border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; overflow: hidden;
}
.sp-head {
    flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 9px 14px; border-bottom: 1px solid #1e3149; background: #0a111d;
}
.sp-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.sp-title-block h2 { margin-top: 2px; font-size: 15px; font-weight: 600; color: #e8f0fa; }
.sp-head-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.sp-chip { padding: 3px 8px; border: 1px solid #1e3149; border-radius: 2px; background: #111d2e; color: #a9bed4; font-size: 9.5px; white-space: nowrap; }
.sp-chip.source { color: #57def4; border-color: rgba(87, 222, 244, .35); background: rgba(87, 222, 244, .08); }
.sp-chip.mono { font-family: Consolas, monospace; font-size: 9px; color: #7c93ab; }
.sp-body { flex: 1; min-height: 0; position: relative; }
.sp-view { height: 100%; min-height: 0; }
.sp-gate { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 28px; text-align: center; color: #8fa6bd; }
.sp-gate.error b { color: #ffd98a; font-size: 14px; }
.sp-gate p { max-width: 560px; margin: 0; font-size: 10px; line-height: 1.6; }
.sg-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.sp-loading { display: flex; align-items: center; gap: 8px; padding: 6px 14px; border-bottom: 1px solid #1e3149; background: rgba(87, 222, 244, .06); color: #57def4; font-size: 10px; }
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(87, 222, 244, .25); border-top-color: #57def4; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.sp-errors { display: flex; flex-wrap: wrap; gap: 6px; padding: 7px 12px; border-bottom: 1px solid #1e3149; background: rgba(244, 196, 107, .04); }
.sp-error-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid #6b5a38; background: rgba(244, 196, 107, .08); color: #f4c46b; font-size: 9.5px; }
.sp-error-chip b { color: #ffd98a; font-weight: 500; }
.sp-error-chip span { color: #c9ab6e; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-error-chip button { border: 1px solid #6b5a38; background: transparent; color: #ffd98a; font-size: 9px; padding: 2px 6px; cursor: pointer; }
.sp-error-chip button:hover { border-color: #57def4; color: #fff; }
@media (max-width: 1280px) {
    .sp-head { padding: 8px 10px; }
    .sp-title-block h2 { font-size: 13px; }
    .sp-chip { font-size: 9px; padding: 2px 6px; }
}
</style>
