<template>
    <nav class="statistics-nav" data-testid="statistics-nav" aria-label="统计视图导航">
        <button v-for="item in NAV_ITEMS" :key="item.id" type="button"
            class="sn-item" :class="{ on: store.activeView === item.id }"
            :data-nav="item.id" :data-stat="item.id" :data-testid="`stat-nav-${item.id}`"
            :aria-current="store.activeView === item.id ? 'page' : undefined"
            @click="select(item.id)">
            <span class="sn-ico"><el-icon><component :is="item.icon" /></el-icon></span>
            <span class="sn-main">
                <b>{{ item.label }}</b>
                <small>{{ item.sub }}</small>
            </span>
            <span v-if="item.id === 'mine'" class="sn-count">{{ mineCount }}</span>
            <span v-else-if="item.id === 'holes'" class="sn-count">{{ store.kpis.boreholes ?? '—' }}</span>
            <span v-else-if="item.id === 'strata'" class="sn-count">{{ store.kpis.strataObjects ?? '—' }}</span>
            <span v-else class="sn-count">{{ settlementCount }}</span>
        </button>
        <div class="sn-source" data-testid="statistics-nav-source">
            <span class="sn-source-kicker">CURRENT SNAPSHOT</span>
            <b>{{ store.sourceLabel }} · 版本 {{ store.version?.id || '—' }}</b>
            <small v-if="store.project">{{ store.project.name }} · 项目 {{ store.project.id }}</small>
            <small v-else>项目未解析</small>
            <small v-if="store.loading" class="sn-loading">读取中…</small>
            <small v-else-if="store.error" class="sn-error">部分数据不可用（可重试）</small>
            <small v-if="store.sourceVersion && store.sourceVersion !== store.version?.id" class="sn-version">
                全量实测来源版本 {{ store.sourceVersion }}
            </small>
        </div>
    </nav>
</template>

<script setup lang="ts">
/**
 * 统计模块左列导航（P6b）：四个真正互斥视图。
 * - stat=mine|holes|strata|engineering；活动项 aria-current="page"；
 * - 点击只切换 statisticsStore.activeView，URL 同步由 GeoWorkspaceView 统一处理。
 */
import { computed } from 'vue'
import { useStatisticsStore, type StatisticsViewId } from '@/stores/statisticsStore'

const NAV_ITEMS: Array<{ id: StatisticsViewId; icon: string; label: string; sub: string }> = [
    { id: 'mine', icon: 'MapLocation', label: '矿区概况', sub: '项目版本 · 资源总数 · 孔位分布' },
    { id: 'holes', icon: 'DataLine', label: '钻孔与层段', sub: '钻探规模 · 高程/层厚直方图 · 孔表' },
    { id: 'strata', icon: 'Grid', label: '地层模型', sub: '模型构成 · 分层目录与哈希' },
    { id: 'engineering', icon: 'SetUp', label: '工程与沉陷', sub: '巷道/工作面资产 · 模拟沉陷场' },
]
const store = useStatisticsStore()

const mineCount = computed(() => {
    const k = store.kpis
    return [k.strataObjects, k.boreholes, k.roadways, k.workingFaces, k.settlementFields]
        .filter(value => value !== null).length
})
const settlementCount = computed(() => {
    const road = store.kpis.roadways
    const face = store.kpis.workingFaces
    const fields = store.kpis.settlementFields
    return [road, face, fields].every(value => value !== null)
        ? String((road as number) + (face as number) + (fields as number))
        : '—'
})

function select(id: StatisticsViewId) {
    if (store.activeView === id) return
    store.setActiveView(id)
}
</script>

<style scoped>
.statistics-nav { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: 7px; padding: 10px; overflow: auto; }
.sn-item {
    width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 8px;
    padding: 10px 9px; border: 1px solid #1e3149; border-radius: 3px; background: #111d2e;
    color: #a9bed4; text-align: left; cursor: pointer;
}
.sn-item:hover { border-color: #304760; color: #e8f0fa; }
.sn-item:focus-visible { outline: 1px solid #57def4; outline-offset: 1px; }
.sn-item.on { border-color: rgba(87, 222, 244, .62); background: rgba(87, 222, 244, .1); color: #e8f0fa; box-shadow: inset 2px 0 0 #57def4; }
.sn-ico { width: 26px; height: 26px; display: grid; place-items: center; border: 1px solid #304760; border-radius: 3px; color: #57def4; font-size: 14px; }
.sn-item.on .sn-ico { border-color: rgba(87, 222, 244, .65); background: rgba(87, 222, 244, .1); }
.sn-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sn-main b { font-size: 12px; font-weight: 500; color: #e8f0fa; }
.sn-main small { font-size: 9px; color: #6f8aa6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sn-count { color: #57def4; font: 10px Bahnschrift, sans-serif; padding: 1px 5px; border: 1px solid rgba(87, 222, 244, .3); border-radius: 8px; }
.sn-source { margin-top: auto; padding: 9px 10px; border: 1px solid #1e3149; background: #0a111d; display: flex; flex-direction: column; gap: 3px; }
.sn-source-kicker { color: #55708c; font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; }
.sn-source b { color: #cfe0ef; font-size: 11px; font-weight: 500; }
.sn-source small { color: #6f8aa6; font-size: 9px; }
.sn-source .sn-error { color: #f4c46b; }
.sn-source .sn-loading { color: #57def4; }
.sn-source .sn-version { color: #f4c46b; }
</style>
