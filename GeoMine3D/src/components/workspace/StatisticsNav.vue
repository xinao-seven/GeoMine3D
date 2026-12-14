<template>
    <div class="statistics-nav" data-testid="statistics-nav">
        <button v-for="item in NAV_ITEMS" :key="item.id" type="button"
            class="sn-item" :class="{ on: store.activeNav === item.id }"
            :data-nav="item.id" :data-testid="`stat-nav-${item.id}`"
            @click="select(item.id)">
            <span class="sn-index">{{ item.index }}</span>
            <span class="sn-main">
                <b>{{ item.label }}</b>
                <small>{{ item.sub }}</small>
            </span>
            <span v-if="item.id === 'kpi'" class="sn-count">{{ kpiCount }}</span>
            <span v-else-if="item.id === 'thickness'" class="sn-count">{{ store.thickness.validCount }}</span>
            <span v-else-if="item.id === 'elevation'" class="sn-count">{{ store.elevation.validCount }}</span>
        </button>
        <div class="sn-source">
            <span class="sn-source-kicker">CURRENT SOURCE</span>
            <b>{{ store.sourceLabel }}</b>
            <small>{{ store.version ? `版本 ${store.version.id}` : '版本未解析' }}</small>
            <small v-if="store.loading" class="sn-loading">读取中…</small>
            <small v-else-if="store.error" class="sn-error">部分数据不可用</small>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 统计模块左列导航（P6）：按区块定位 4 KPI、层厚/高程直方图与数据口径。
 * 只读写 statisticsStore，与右列控制/底部分布图共享同一份聚合状态。
 */
import { computed } from 'vue'
import { useStatisticsStore, type StatisticsNav } from '@/stores/statisticsStore'

const NAV_ITEMS: Array<{ id: StatisticsNav; index: string; label: string; sub: string }> = [
    { id: 'overview', index: '01', label: '统计概览', sub: '4 KPI + 2 张直方图' },
    { id: 'kpi', index: '02', label: '地质指标', sub: '地层对象 / 地层数 / 钻孔 / 层段' },
    { id: 'thickness', index: '03', label: '层厚分布', sub: 'bottomDepthM − topDepthM' },
    { id: 'elevation', index: '04', label: '孔口高程', sub: 'collarZM（真实标高）' },
    { id: 'source', index: '05', label: '数据口径', sub: '版本快照 / 全量实测' },
]
const store = useStatisticsStore()
const kpiCount = computed(() => {
    const k = store.kpis
    return [k.strataObjects, k.strataLayers, k.boreholes, k.segments].filter(v => v !== null).length
})

function select(id: StatisticsNav) {
    store.setActiveNav(id)
    const targetId = id === 'overview' ? 'stat-section-kpi' : `stat-section-${id}`
    document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}
</script>

<style scoped>
.statistics-nav { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding: 9px; overflow: auto; }
.sn-item {
    width: 100%; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; gap: 8px;
    padding: 9px 8px; border: 1px solid #1e3149; border-radius: 3px; background: #111d2e;
    color: #a9bed4; text-align: left; cursor: pointer;
}
.sn-item:hover { border-color: #304760; color: #e8f0fa; }
.sn-item.on { border-color: rgba(87, 222, 244, .62); background: rgba(87, 222, 244, .1); box-shadow: inset 2px 0 0 #57def4; }
.sn-index { color: #57def4; font: 9px Bahnschrift, sans-serif; letter-spacing: .08em; }
.sn-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sn-main b { font-size: 11.5px; font-weight: 500; color: #e8f0fa; }
.sn-main small { font-size: 9px; color: #6f8aa6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sn-count { color: #57def4; font: 10px Bahnschrift, sans-serif; padding: 1px 5px; border: 1px solid rgba(87, 222, 244, .3); border-radius: 8px; }
.sn-source { margin-top: auto; padding: 9px 10px; border: 1px solid #1e3149; background: #0a111d; display: flex; flex-direction: column; gap: 3px; }
.sn-source-kicker { color: #55708c; font: 8px Bahnschrift, sans-serif; letter-spacing: .14em; }
.sn-source b { color: #cfe0ef; font-size: 11px; font-weight: 500; }
.sn-source small { color: #6f8aa6; font-size: 9px; }
.sn-source .sn-error { color: #f4c46b; }
.sn-source .sn-loading { color: #57def4; }
</style>
