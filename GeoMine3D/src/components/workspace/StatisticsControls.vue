<template>
    <section class="stat-controls" data-testid="statistics-controls" :data-view="store.activeView">
        <header class="sc-head">
            <div>
                <span class="sc-kicker">STATISTICS / CONTROLS</span>
                <h2 data-testid="stat-controls-title">{{ controlsTitle }}</h2>
            </div>
            <span class="sc-version">{{ store.version ? `v${store.version.id}` : '—' }}</span>
        </header>
        <div class="sc-body">
            <!-- 数据来源：仅矿区概况、钻孔与层段显示孔源选择 -->
            <div v-if="showSource" class="sc-group">
                <div class="sc-label">钻孔数据来源</div>
                <el-radio-group :model-value="store.source" size="small" class="sc-source"
                    data-testid="stat-source-select" @update:model-value="onSource">
                    <el-radio-button value="RESOURCE" data-testid="stat-source-resource">全量实测</el-radio-button>
                    <el-radio-button value="SNAPSHOT" data-testid="stat-source-snapshot">冻结快照</el-radio-button>
                </el-radio-group>
                <p class="sc-hint">
                    {{ store.sourceHint }}。两组分开计算，来源切换立即清空旧孔图、选孔与选箱，不合并。
                </p>
                <p v-if="sourceMismatch" class="sc-warn" data-testid="stat-source-mismatch">
                    当前模型 {{ store.version?.id }} · 全量实测来自版本 {{ store.sourceVersion }}（不切换工作台版本）
                </p>
            </div>

            <!-- 钻孔视图：单位与 1–40 箱 -->
            <template v-if="store.activeView === 'holes'">
                <div class="sc-group">
                    <div class="sc-label">显示单位（两图共用）</div>
                    <el-radio-group :model-value="store.unit" size="small" data-testid="stat-unit-select"
                        @update:model-value="onUnit">
                        <el-radio-button value="m" data-testid="stat-unit-m">米 (m)</el-radio-button>
                        <el-radio-button value="cm" data-testid="stat-unit-cm">厘米 (cm)</el-radio-button>
                    </el-radio-group>
                    <p class="sc-hint">只影响两张图与轴标签；孔表、层段厚度与工程数据固定 m。</p>
                </div>

                <div class="sc-group">
                    <div class="sc-label-row">
                        <span class="sc-label">直方图分箱</span>
                        <b>{{ store.binCount }} 箱</b>
                    </div>
                    <el-input-number :model-value="store.binCount" :min="1" :max="40" :step="1" size="small"
                        controls-position="right" data-testid="stat-bin-input" aria-label="直方图分箱数"
                        @change="onBinCount" />
                    <el-slider :model-value="store.binCount" :min="1" :max="40" :step="1" :show-tooltip="false"
                        aria-label="直方图分箱滑块" @update:model-value="onBinCount" />
                    <p class="sc-hint">1–40 箱；左闭右开、末箱含最大值，同值合一箱；空样本 0 箱，分箱合计 = 有效样本。</p>
                </div>

                <div class="sc-group">
                    <div class="sc-label">选箱与选中孔</div>
                    <div class="sc-kv-list">
                        <div class="sc-kv"><span>选箱筛选</span>
                            <b data-testid="stat-filter-label">
                                {{ store.selectedBinInfo ? `${store.selectedBinInfo.label} ${store.unit}` : '未选择' }}
                            </b>
                        </div>
                        <div class="sc-kv"><span>命中 / 总数</span>
                            <b data-testid="stat-filter-count">
                                {{ store.filteredHoleResult.hitCount }} / {{ store.filteredHoleResult.totalCount }}
                            </b>
                        </div>
                    </div>
                    <div v-if="store.selectedBinInfo" class="sc-actions">
                        <el-button size="small" data-testid="stat-clear-filter" @click="store.clearBinFilter()">
                            清除选箱
                        </el-button>
                    </div>
                </div>

                <div class="sc-group" data-testid="stat-selected-hole">
                    <div class="sc-label">选中孔详情</div>
                    <div v-if="selectedHole" class="sc-kv-list">
                        <div class="sc-kv"><span>孔号</span><b>{{ selectedHole.code }}</b></div>
                        <div class="sc-kv"><span>X / Y / m</span>
                            <b class="mono">{{ fmt(selectedHole.xM, 2) }} / {{ fmt(selectedHole.yM, 2) }}</b></div>
                        <div class="sc-kv"><span>孔口高程</span><b>{{ fmt(selectedHole.collarZM, 2) }} m</b></div>
                        <div class="sc-kv"><span>孔深</span><b>{{ fmt(selectedHole.totalDepthM, 2) }} m</b></div>
                        <div class="sc-kv"><span>段数</span>
                            <b>{{ selectedHole.segments.length }} / {{ selectedHole.totalSegmentCount }}</b></div>
                        <div class="sc-kv"><span>来源版本</span><b>{{ selectedHole.sourceVersionId || '—' }}</b></div>
                    </div>
                    <p v-else class="sc-hint">未选中孔。点击孔表行或矿区散点定位同一来源的孔。</p>
                </div>
            </template>

            <!-- 地层视图：类型筛选 + 选中对象详情（不修改场景显隐） -->
            <template v-else-if="store.activeView === 'strata'">
                <div class="sc-group">
                    <div class="sc-label">类型筛选（仅目录）</div>
                    <div class="sc-filter-grid" data-testid="stat-strata-filter">
                        <button v-for="item in STRATA_FILTERS" :key="item.id" type="button"
                            class="sc-filter-btn" :class="{ on: store.strataKindFilter === item.id }"
                            :data-filter="item.id" @click="store.setStrataKindFilter(item.id)">
                            {{ item.label }}
                        </button>
                    </div>
                    <p class="sc-hint">只切换分层目录行，不改三维场景显隐、颜色或图层状态。</p>
                </div>
                <div class="sc-group" data-testid="stat-selected-asset">
                    <div class="sc-label">选中对象属性</div>
                    <div v-if="selectedAsset" class="sc-kv-list" data-testid="stat-selected-asset-detail">
                        <div class="sc-kv"><span>code / 名称</span><b data-testid="stat-selected-asset-code">{{ selectedAsset.code || '—' }} · {{ selectedAsset.name || '—' }}</b></div>
                        <div class="sc-kv"><span>kind / 层序</span>
                            <b>{{ selectedAsset.kind || '—' }} · {{ selectedAsset.layerIndex ?? '—' }}</b></div>
                        <div class="sc-kv"><span>层位键</span><b class="mono">{{ selectedAsset.layerKey }}</b></div>
                        <div class="sc-kv"><span>render 哈希</span>
                            <b class="mono" data-testid="stat-selected-asset-render">{{ selectedAsset.hasRenderHash ? `${selectedAsset.renderSha256.slice(0, 12)}…` : '未登记' }}</b></div>
                        <div class="sc-kv"><span>shell 哈希</span>
                            <b class="mono" data-testid="stat-selected-asset-shell">{{ selectedAsset.hasShellHash ? `${selectedAsset.shellSha256.slice(0, 12)}…` : '未登记' }}</b></div>
                        <div class="sc-kv"><span>sharedGeometry</span>
                            <b data-testid="stat-selected-asset-shared">{{ selectedAsset.sharedGeometry ? '是' : '否' }}</b></div>
                    </div>
                    <p v-else class="sc-hint">未选中对象。点击分层目录行查看属性；缺哈希只标未登记。</p>
                </div>
                <div class="sc-group">
                    <div class="sc-label">资产端点</div>
                    <div class="sc-kv-list">
                        <div class="sc-kv"><span>对象 / 层位</span>
                            <b>{{ display(store.mine.strataObjects) }} / {{ display(store.mine.strataLayers) }}</b></div>
                        <div class="sc-kv"><span>哈希齐备</span>
                            <b>{{ display(store.mine.hashesComplete) }} / {{ display(store.mine.strataObjects) }}</b></div>
                        <div class="sc-kv"><span>未识别对象</span><b>{{ display(store.mine.unidentifiedStratum) }}</b></div>
                    </div>
                </div>
            </template>

            <!-- 工程与沉陷视图：阶段概要 + 来源声明 -->
            <template v-else-if="store.activeView === 'engineering'">
                <div class="sc-group" data-testid="stat-stage-summary">
                    <div class="sc-label">沉陷阶段概要（只看数据，不操作动画）</div>
                    <div v-if="selectedStage && selectedField" class="sc-kv-list" data-testid="stat-stage-detail">
                        <div class="sc-kv"><span>场</span><b data-testid="stat-stage-field">{{ selectedField.fieldName }}</b></div>
                        <div class="sc-kv"><span>阶段</span><b data-testid="stat-stage-index">#{{ selectedStage.index }} · {{ selectedStage.months ?? '缺失' }} 月</b></div>
                        <div class="sc-kv"><span>maxSubsidenceM</span>
                            <b data-testid="stat-stage-max">{{ selectedStage.maxSubsidenceM === null ? '缺失' : `${selectedStage.maxSubsidenceM.toFixed(3)} m` }}</b></div>
                        <div class="sc-kv"><span>affectedVertices</span>
                            <b data-testid="stat-stage-affected">{{ selectedStage.affectedVertices ?? '缺失' }}</b></div>
                        <div class="sc-kv"><span>progress</span><b>{{ selectedStage.progress ?? '—' }}</b></div>
                    </div>
                    <p v-else class="sc-hint">点击沉陷阶段表行查看阶段概要；不触发播放、变形或 profile 请求。</p>
                </div>
                <div class="sc-group">
                    <div class="sc-label">工程与模拟声明</div>
                    <div class="sc-kv-list">
                        <div class="sc-kv"><span>roadway 资产</span><b>{{ display(store.mine.roadways) }} 份</b></div>
                        <div class="sc-kv"><span>workingFace 资产</span><b>{{ display(store.mine.workingFaces) }} 份</b></div>
                        <div class="sc-kv"><span>沉陷场</span><b>{{ display(store.mine.settlementFields) }} 场</b></div>
                        <div class="sc-kv"><span>数据性质</span><b class="sim">模拟数据，非实测</b></div>
                    </div>
                    <p class="sc-hint">
                        只读 `/auxiliary-models` 与 `/settlement-fields` 元数据；不读取位移二进制，不推断巷道长度/工作面面积。
                    </p>
                </div>
            </template>

            <!-- 矿区概况 / 公共：版本与数据源 -->
            <div v-if="store.activeView === 'mine'" class="sc-group">
                <div class="sc-label">版本与数据源</div>
                <div class="sc-kv-list">
                    <div class="sc-kv"><span>项目 / 版本</span>
                        <b>{{ store.project?.id || '—' }} / {{ store.version?.id || '—' }}</b></div>
                    <div class="sc-kv"><span>状态 / CRS</span>
                        <b>{{ store.version?.state || '—' }} · {{ store.version?.crsKey || store.project?.crsKey || '—' }}</b></div>
                    <div class="sc-kv"><span>孔来源版本</span><b>{{ store.sourceVersion || '—' }}</b></div>
                    <div class="sc-kv"><span>包清单</span><b class="mono">{{ short(store.version?.packageManifestSha256) }}</b></div>
                    <div class="sc-kv"><span>孔快照</span><b class="mono">{{ short(store.version?.boreholeSnapshotSha256) }}</b></div>
                </div>
                <p class="sc-hint">资源总数来自 assets / boreholes / auxiliary-models / settlement-fields 元数据；图、表、标题随来源切换。</p>
            </div>

            <div class="sc-group" data-testid="stat-endpoint-status">
                <div class="sc-label">当前视图端点状态</div>
                <div class="sc-kv-list">
                    <div v-for="row in endpointRows" :key="row.key" class="sc-kv" :data-endpoint="row.key">
                        <span>{{ row.label }}</span>
                        <b :class="statusClass(row.error)" :data-state="row.state">{{ endpointText(row.loading, row.error, row.rows) }}</b>
                    </div>
                </div>
                <div class="sc-actions">
                    <el-button size="small" type="primary" plain :loading="store.loading"
                        data-testid="stat-refresh" @click="store.refresh()">刷新当前版本</el-button>
                </div>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 统计模块右列控制（P6b）：只放对当前视图有效的操作与数据来源。
 * - mine/holes：孔来源选择；holes 另含单位、1–40 箱、选箱与选中孔详情；
 * - strata：类型筛选与选中对象属性（不修改场景显隐）；
 * - engineering：沉陷阶段概要与模拟声明（不操作动画）。
 */
import { computed } from 'vue'
import {
    useStatisticsStore,
    type StatisticsSource,
    type StatisticsUnit,
    type StatisticsStrataFilter,
} from '@/stores/statisticsStore'

const store = useStatisticsStore()
const STRATA_FILTERS: Array<{ id: StatisticsStrataFilter; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'explicit', label: '显式' },
    { id: 'implicit', label: '隐式' },
    { id: 'other', label: '其他' },
]
const CONTROLS_TITLE = {
    mine: '矿区与数据源',
    holes: '钻孔筛选与单位',
    strata: '地层类型与属性',
    engineering: '沉陷阶段与声明',
} as const

const controlsTitle = computed(() => CONTROLS_TITLE[store.activeView])
const showSource = computed(() => store.activeView === 'mine' || store.activeView === 'holes')
const sourceMismatch = computed(() =>
    Boolean(store.sourceVersion && store.version?.id && store.sourceVersion !== store.version.id))
const selectedHole = computed(() => store.selectedHole)
const selectedAsset = computed(() => store.selectedStrataAsset)
const selectedStage = computed(() => store.selectedSettlementStage)
const selectedField = computed(() => store.selectedSettlementField)

/** 右栏只列当前视图真正使用的端点状态。 */
const endpointRows = computed(() => {
    const rows = [
        {
            key: 'assets', label: 'assets', views: ['mine', 'strata'],
            loading: store.assetsLoading, error: store.assetsError, rows: store.assets,
        },
        {
            key: 'boreholes', label: 'boreholes', views: ['mine', 'holes'],
            loading: store.boreholesLoading, error: store.boreholesError, rows: store.boreholes,
        },
        {
            key: 'auxiliary', label: 'auxiliary-models', views: ['mine', 'engineering'],
            loading: store.auxiliaryLoading, error: store.auxiliaryError, rows: store.auxiliary,
        },
        {
            key: 'settlement', label: 'settlement-fields', views: ['mine', 'engineering'],
            loading: store.settlementLoading, error: store.settlementError, rows: store.settlementFields,
        },
    ]
    return rows
        .filter(row => row.views.includes(store.activeView))
        .map(row => ({
            ...row,
            state: row.loading ? 'loading' : row.error ? 'error' : Array.isArray(row.rows) ? 'ready' : 'pending',
        }))
})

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
function fmt(value: number | null, digits: number) {
    return value === null ? '—' : value.toFixed(digits)
}
function display(value: number | null) {
    return value === null ? '—' : String(value)
}
function endpointText(loading: boolean, error: string | null, rows: unknown[] | null) {
    if (loading) return '读取中…'
    if (error) return '失败 · 可重试'
    if (Array.isArray(rows)) return `${rows.length} 条`
    return '—'
}
function statusClass(error: string | null) {
    return error ? 'err' : ''
}
</script>

<style scoped>
.stat-controls { height: 100%; min-height: 0; display: flex; flex-direction: column; background: #0d1726; }
.sc-head { padding: 12px 14px 10px; border-bottom: 1px solid #1e3149; display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sc-kicker { color: #57def4; font: 8px Bahnschrift, sans-serif; letter-spacing: .16em; }
.sc-head h2 { margin-top: 3px; font-size: 14px; font-weight: 600; }
.sc-version { color: #57def4; font: 10px Bahnschrift, sans-serif; border: 1px solid rgba(87, 222, 244, .3); padding: 2px 6px; border-radius: 2px; }
.sc-body { flex: 1; min-height: 0; overflow: auto; padding: 11px 13px; display: flex; flex-direction: column; gap: 13px; }
.sc-group { display: flex; flex-direction: column; gap: 7px; }
.sc-label, .sc-label-row { color: #7c93ab; font-size: 10px; }
.sc-label-row { display: flex; align-items: center; justify-content: space-between; }
.sc-label-row b { color: #57def4; font-weight: 500; }
.sc-hint { margin: 0; color: #6f8aa6; font-size: 9px; line-height: 1.6; }
.sc-warn { margin: 0; color: #f4c46b; font-size: 9px; line-height: 1.5; }
.stat-controls :deep(.el-radio-button__inner) { background: #111d2e; border-color: #304760; color: #a9bed4; padding: 5px 8px; font-size: 10px; }
.stat-controls :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) { background: rgba(87, 222, 244, .16); border-color: #57def4; color: #57def4; box-shadow: -1px 0 0 0 #57def4; }
.stat-controls :deep(.el-input-number) { width: 100%; }
.stat-controls :deep(.el-input-number .el-input__wrapper) { background: #111d2e; box-shadow: 0 0 0 1px #304760 inset; }
.stat-controls :deep(.el-input-number .el-input__inner) { color: #e8f0fa; }
.stat-controls :deep(.el-slider__bar) { background-color: #57def4; }
.stat-controls :deep(.el-button) { background: #111d2e; border-color: #304760; color: #cfe0ef; }
.sc-kv-list { border-top: 1px solid #1e3149; }
.sc-kv { display: flex; justify-content: space-between; gap: 10px; padding: 6px 1px; border-bottom: 1px dashed #1e3149; font-size: 10px; }
.sc-kv span { color: #7c93ab; flex: none; }
.sc-kv b { color: #cfe0ef; font-weight: 500; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-kv b.mono { font-family: Consolas, monospace; font-size: 9px; }
.sc-kv b.err { color: #f4c46b; }
.sc-kv b.sim { color: #ffb67c; }
.sc-actions { display: flex; margin-top: 8px; }
.sc-filter-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.sc-filter-btn { border: 1px solid #304760; background: #111d2e; color: #a9bed4; font-size: 9.5px; padding: 5px 4px; cursor: pointer; }
.sc-filter-btn:hover { border-color: #57def4; color: #e8f0fa; }
.sc-filter-btn.on { border-color: #57def4; background: rgba(87, 222, 244, .14); color: #57def4; }
.sc-source :deep(.el-radio-button__inner) { padding: 5px 9px; }
</style>
