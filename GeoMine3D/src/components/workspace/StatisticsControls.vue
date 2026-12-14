<template>
    <section class="stat-controls" data-testid="statistics-controls">
        <header class="sc-head">
            <div>
                <span class="sc-kicker">STATISTICS / CONTROLS</span>
                <h2>统计口径</h2>
            </div>
            <span class="sc-version">{{ store.version ? `v${store.version.id}` : '—' }}</span>
        </header>
        <div class="sc-body">
            <div class="sc-group">
                <div class="sc-label">数据来源</div>
                <el-radio-group :model-value="store.source" size="small" class="sc-source"
                    data-testid="stat-source-select" @update:model-value="onSource">
                    <el-radio-button value="SNAPSHOT" data-testid="stat-source-snapshot">版本快照</el-radio-button>
                    <el-radio-button value="RESOURCE" data-testid="stat-source-resource">全量实测</el-radio-button>
                </el-radio-group>
                <p class="sc-hint">
                    {{ store.sourceHint }}。两组口径分开计算，切换时清空旧结果，不混合。
                </p>
            </div>

            <div class="sc-group">
                <div class="sc-label">显示单位</div>
                <el-radio-group :model-value="store.unit" size="small" data-testid="stat-unit-select"
                    @update:model-value="onUnit">
                    <el-radio-button value="m" data-testid="stat-unit-m">米 (m)</el-radio-button>
                    <el-radio-button value="cm" data-testid="stat-unit-cm">厘米 (cm)</el-radio-button>
                </el-radio-group>
                <p class="sc-hint">层厚与孔口高程共用显示单位；工程距离/分析计算始终用真实米，竖向倍率不参与。</p>
            </div>

            <div class="sc-group">
                <div class="sc-label-row">
                    <span class="sc-label">直方图分箱</span>
                    <b>{{ store.binCount }} 箱</b>
                </div>
                <el-input-number :model-value="store.binCount" :min="1" :max="40" :step="1" size="small"
                    controls-position="right" data-testid="stat-bin-input" aria-label="直方图分箱数"
                    @change="onBinCount" />
                <el-slider :model-value="store.binCount" :min="1" :max="20" :step="1" :show-tooltip="false"
                    aria-label="直方图分箱滑块" @update:model-value="onBinCount" />
                <p class="sc-hint">1–40 箱；分箱上限包含最大值，分箱总数恒等于有效样本数；空样本 0 箱。</p>
            </div>

            <div class="sc-group">
                <div class="sc-label">当前快照</div>
                <div class="sc-kv-list">
                    <div class="sc-kv"><span>当前来源</span><b>{{ store.sourceLabel }}</b></div>
                    <div class="sc-kv"><span>钻孔 / 层段</span>
                        <b>{{ store.kpis.boreholes ?? '—' }} / {{ store.kpis.segments ?? '—' }}</b></div>
                    <div class="sc-kv"><span>层厚有效 / 缺失</span>
                        <b>{{ store.thickness.validCount }} / {{ store.thickness.missingCount }}</b></div>
                    <div class="sc-kv"><span>高程有效 / 缺失</span>
                        <b>{{ store.elevation.validCount }} / {{ store.elevation.missingCount }}</b></div>
                    <div class="sc-kv"><span>包清单</span><b class="mono">{{ short(store.version?.packageManifestSha256) }}</b></div>
                    <div class="sc-kv"><span>孔快照</span><b class="mono">{{ short(store.version?.boreholeSnapshotSha256) }}</b></div>
                </div>
                <div class="sc-actions">
                    <el-button size="small" :loading="store.loading" data-testid="stat-refresh"
                        @click="store.load()">刷新当前版本</el-button>
                </div>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计模块右列控制（P6）：数据来源、显示单位、分箱数（Element Plus）。
 * 只修改 statisticsStore 的会话筛选，不新增后端接口。
 */
import { useStatisticsStore, type StatisticsSource, type StatisticsUnit } from '@/stores/statisticsStore'

const store = useStatisticsStore()

function onSource(value: string | number | boolean | undefined) {
    void store.setSource(String(value) as StatisticsSource)
}
function onUnit(value: string | number | boolean | undefined) {
    store.setUnit(String(value) as StatisticsUnit)
}
function onBinCount(value: number | undefined) {
    if (typeof value !== 'number') return
    store.setBinCount(value)
}
function short(hash?: string | null) {
    return hash ? `${hash.slice(0, 12)}…` : '—'
}
</script>

<style scoped>
.stat-controls { height: 100%; min-height: 0; display: flex; flex-direction: column; background: #0d1726; }
.sc-head { padding: 14px 14px 10px; border-bottom: 1px solid #1e3149; display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sc-kicker { color: #57def4; font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; }
.sc-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.sc-version { color: #57def4; font: 10px Bahnschrift, sans-serif; border: 1px solid rgba(87, 222, 244, .3); padding: 2px 6px; border-radius: 2px; }
.sc-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 14px; }
.sc-group { display: flex; flex-direction: column; gap: 7px; }
.sc-label, .sc-label-row { color: #7c93ab; font-size: 10px; }
.sc-label-row { display: flex; align-items: center; justify-content: space-between; }
.sc-label-row b { color: #57def4; font-weight: 500; }
.sc-hint { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.6; }
.sc-source :deep(.el-radio-button__inner) { padding: 5px 9px; font-size: 10px; }
.stat-controls :deep(.el-radio-button__inner) { background: #111d2e; border-color: #304760; color: #a9bed4; }
.stat-controls :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) { background: rgba(87, 222, 244, .16); border-color: #57def4; color: #57def4; box-shadow: -1px 0 0 0 #57def4; }
.stat-controls :deep(.el-input-number) { width: 100%; }
.stat-controls :deep(.el-input-number .el-input__wrapper) { background: #111d2e; box-shadow: 0 0 0 1px #304760 inset; }
.stat-controls :deep(.el-input-number .el-input__inner) { color: #e8f0fa; }
.stat-controls :deep(.el-slider__bar) { background-color: #57def4; }
.stat-controls :deep(.el-button) { background: #111d2e; border-color: #304760; color: #cfe0ef; }
.sc-kv-list { border-top: 1px solid #1e3149; }
.sc-kv { display: flex; justify-content: space-between; gap: 10px; padding: 7px 1px; border-bottom: 1px dashed #1e3149; font-size: 10px; }
.sc-kv span { color: #7c93ab; }
.sc-kv b { color: #cfe0ef; font-weight: 500; text-align: right; }
.sc-kv b.mono { font-family: Consolas, monospace; font-size: 9px; }
.sc-actions { display: flex; margin-top: 10px; }
</style>
