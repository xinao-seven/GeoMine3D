<template>
    <section class="stat-view strata-view" data-testid="stat-view-strata" data-view="strata"
        :data-objects-count="store.mine.strataObjects ?? ''"
        :data-layers-count="store.mine.strataLayers ?? ''"
        :data-explicit-count="strata.explicitCount"
        :data-implicit-count="strata.implicitCount"
        :data-other-count="strata.otherCount"
        :data-hashes-complete="strata.hashesCompleteCount"
        :data-shared-geometry="strata.sharedGeometryCount"
        :data-unidentified-count="strata.unidentifiedCount">
        <div class="strata-head">
            <div>
                <span class="sv-kicker">STRATA / CATALOG</span>
                <h3>地层模型</h3>
            </div>
            <div class="strata-filter-note" data-testid="strata-filter-note">
                <template v-if="store.strataKindFilter === 'all'">全部类型</template>
                <template v-else>类型筛选：{{ kindFilterLabel }}（仅目录，不改场景显隐）</template>
            </div>
        </div>

        <div v-if="store.assetsLoading && !store.assets" class="sv-placeholder">正在读取地层资产…</div>
        <div v-else-if="store.assetsError" class="sv-placeholder error">地层资产读取失败：{{ store.assetsError }}</div>
        <template v-else>
            <!-- 模型构成 -->
            <article class="sv-card composition-card" data-testid="strata-composition-card">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">MODEL COMPOSITION · 经 domain/geology.ts 过滤</span>
                        <h3>模型构成</h3>
                    </div>
                    <span class="sv-tag">/assets · 辅助资产不计入</span>
                </header>
                <div class="comp-grid">
                    <div class="comp-item main" data-testid="strata-comp-objects">
                        <span>地层对象</span>
                        <b>{{ strata.objectsCount }}<small>个</small></b>
                        <em>过滤 roadway / workingFace 等辅助资产</em>
                    </div>
                    <div class="comp-item main" data-testid="strata-comp-layers">
                        <span>层位去重</span>
                        <b>{{ strata.layersCount }}<small>层</small></b>
                        <em>正式 layerCode → 目录名称 → 对象 code</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-explicit">
                        <span>显式对象</span>
                        <b>{{ strata.explicitCount }}<small>个</small></b>
                        <em>kind = explicit</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-implicit">
                        <span>隐式对象</span>
                        <b>{{ strata.implicitCount }}<small>个</small></b>
                        <em>kind = implicit</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-other">
                        <span>其他对象</span>
                        <b>{{ strata.otherCount }}<small>个</small></b>
                        <em>其他 kind</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-hashes">
                        <span>哈希齐备</span>
                        <b>{{ strata.hashesCompleteCount }}<small>/ {{ strata.objectsCount }}</small></b>
                        <em>render + shell 均已登记</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-shared">
                        <span>共享几何</span>
                        <b>{{ strata.sharedGeometryCount }}<small>个</small></b>
                        <em>sharedGeometry=true</em>
                    </div>
                    <div class="comp-item" data-testid="strata-comp-unidentified" :class="{ warn: strata.unidentifiedCount > 0 }">
                        <span>未识别对象</span>
                        <b>{{ strata.unidentifiedCount }}<small>个</small></b>
                        <em>缺全部标识单列，不合并成一层</em>
                    </div>
                </div>
                <div v-if="!strata.objectsCount" class="sv-empty inline" data-testid="strata-empty">
                    当前版本没有可统计的地层类资产。
                </div>
            </article>

            <!-- 分层目录 -->
            <article class="sv-card catalog-card" data-testid="strata-catalog-card">
                <header class="sv-card-head">
                    <div>
                        <span class="sv-kicker">LAYER CATALOG · 按 layerIndex 排序</span>
                        <h3>分层目录</h3>
                    </div>
                    <div class="catalog-meta">
                        <span data-testid="strata-catalog-count">
                            {{ store.strataKindFilter === 'all' ? `全部 ${strata.rows.length}` : `筛选 ${filteredRows.length} / 总数 ${strata.rows.length}` }}
                        </span>
                        <span>有清单对象 {{ strata.hashesCompleteCount }} / {{ strata.objectsCount }}</span>
                    </div>
                </header>
                <div v-if="!strata.rows.length" class="sv-empty" data-testid="strata-catalog-empty">没有地层目录条目。</div>
                <div v-else-if="!filteredRows.length" class="sv-empty" data-testid="strata-catalog-filter-empty">
                    当前类型筛选（{{ kindFilterLabel }}）没有对象。
                </div>
                <div v-else class="table-scroll">
                    <table class="catalog-table" data-testid="strata-catalog-table">
                        <thead>
                            <tr>
                                <th>层序</th>
                                <th>code</th>
                                <th>名称</th>
                                <th>kind</th>
                                <th>renderSha256</th>
                                <th>shellSha256</th>
                                <th>sharedGeometry</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in filteredRows" :key="row.id" data-testid="strata-row"
                                :data-asset-id="row.id" :data-asset-code="row.code" :data-kind-group="row.kindGroup"
                                :data-selected="store.selectedStrataAssetId === row.id ? '1' : '0'"
                                :class="{ selected: store.selectedStrataAssetId === row.id, unidentified: row.unidentified }"
                                @click="store.selectStrataAsset(row.id)">
                                <td>{{ row.layerIndex ?? '—' }}</td>
                                <td class="code">{{ row.code || '—' }}</td>
                                <td>{{ row.name || '—' }}</td>
                                <td>
                                    <span class="kind-badge" :class="row.kindGroup">{{ row.kind || '—' }}</span>
                                </td>
                                <td>
                                    <span v-if="row.hasRenderHash" class="hash-ok mono" :title="row.renderSha256">
                                        {{ row.renderSha256.slice(0, 12) }}…
                                    </span>
                                    <span v-else class="hash-missing" data-testid="strata-render-missing">未登记</span>
                                </td>
                                <td>
                                    <span v-if="row.hasShellHash" class="hash-ok mono" :title="row.shellSha256">
                                        {{ row.shellSha256.slice(0, 12) }}…
                                    </span>
                                    <span v-else class="hash-missing" data-testid="strata-shell-missing">未登记</span>
                                </td>
                                <td>{{ row.sharedGeometry ? '是' : '否' }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p class="sv-note">
                    缺哈希只标“未登记”，不推断文件损坏；点击行查看属性，右栏筛选只影响本目录。
                </p>
            </article>
        </template>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计视图 3/4 · 地层模型（方案 §2 strata 卡片）。
 * 模型构成 + 分层目录；类型筛选只在目录生效，不修改三维场景显隐。
 */
import { computed } from 'vue'
import { useStatisticsStore } from '@/stores/statisticsStore'

const store = useStatisticsStore()
const strata = computed(() => store.strata)
const filteredRows = computed(() => store.strataFilteredRows)
const kindFilterLabel = computed(() => {
    switch (store.strataKindFilter) {
        case 'explicit': return '显式 explicit'
        case 'implicit': return '隐式 implicit'
        case 'other': return '其他 other'
        default: return '全部'
    }
})
</script>

<style scoped>
.stat-view { height: 100%; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.strata-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.sv-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.strata-head h3 { margin-top: 2px; font-size: 15px; font-weight: 600; color: #e8f0fa; }
.strata-filter-note { color: #8fa6bd; font-size: 10px; border: 1px solid #1e3149; background: #0a111d; padding: 4px 9px; }
.sv-card { border: 1px solid #1e3149; border-radius: 4px; background: #0d1726; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.sv-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sv-card-head h3 { margin-top: 2px; font-size: 13px; font-weight: 600; color: #e8f0fa; }
.sv-tag { color: #57def4; border: 1px solid rgba(87, 222, 244, .32); background: rgba(87, 222, 244, .08); padding: 2px 7px; border-radius: 2px; font: 9px Bahnschrift, sans-serif; white-space: nowrap; }
.comp-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.comp-item { padding: 8px 10px; border: 1px solid #1e3149; border-left: 2px solid #57def4; background: #111d2e; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.comp-item.main { border-left-color: #ffd36b; }
.comp-item.warn { border-left-color: #ff8d8d; }
.comp-item span { color: #7c93ab; font-size: 9.5px; }
.comp-item b { color: #e8f0fa; font: 600 17px/1.15 Bahnschrift, 'Noto Sans SC', sans-serif; }
.comp-item b small { margin-left: 3px; font-size: 9px; font-weight: 400; color: #7c93ab; }
.comp-item em { font-style: normal; color: #6f8aa6; font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.catalog-card { flex: 1; min-height: 240px; }
.catalog-meta { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 3px 10px; color: #8fa6bd; font-size: 9px; }
.table-scroll { flex: 1; min-height: 0; overflow: auto; border: 1px solid #1e3149; }
.catalog-table { width: 100%; border-collapse: collapse; font-size: 10px; }
.catalog-table th { position: sticky; top: 0; z-index: 1; background: #0a111d; text-align: left; padding: 6px 8px; color: #6f8aa6; font-weight: 500; border-bottom: 1px solid #1e3149; white-space: nowrap; }
.catalog-table td { padding: 6px 8px; color: #a9bed4; border-bottom: 1px solid #16263a; white-space: nowrap; }
.catalog-table tr[data-testid="strata-row"] { cursor: pointer; }
.catalog-table tr[data-testid="strata-row"]:hover td { background: #111d2e; }
.catalog-table tr.selected td { background: rgba(87, 222, 244, .1); color: #e8f0fa; box-shadow: inset 2px 0 #57def4; }
.catalog-table tr.unidentified td { color: #f4c46b; }
.code { color: #57def4; font-weight: 500; }
.mono { font-family: Consolas, monospace; font-size: 9.5px; }
.hash-ok { color: #9fd8b7; }
.hash-missing { color: #f4c46b; }
.kind-badge { display: inline-block; padding: 1px 6px; border-radius: 8px; border: 1px solid #304760; font-size: 9px; }
.kind-badge.explicit { color: #57def4; border-color: rgba(87, 222, 244, .4); }
.kind-badge.implicit { color: #ffd36b; border-color: rgba(255, 211, 107, .4); }
.kind-badge.other { color: #ff8d8d; border-color: rgba(255, 141, 141, .4); }
.sv-placeholder { display: grid; place-items: center; min-height: 140px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; }
.sv-placeholder.error { color: #f4c46b; }
.sv-empty { display: grid; place-items: center; min-height: 120px; border: 1px dashed #304760; color: #7c93ab; font-size: 10px; padding: 14px; text-align: center; }
.sv-empty.inline { min-height: 54px; }
.sv-note { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.5; }
@media (max-width: 1500px) {
    .comp-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
