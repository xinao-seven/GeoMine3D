<template>
    <aside class="resource-explorer">
        <div class="panel-heading">
            <div><span class="panel-kicker">PROJECT DATA</span>
                <h2>资源与图层</h2>
            </div>
            <button class="icon-button" title="刷新" @click="loadResources"><el-icon>
                    <Refresh />
                </el-icon></button>
        </div>
        <div class="panel-tabs">
            <button :class="{ active: tab === 'scene' }" @click="tab = 'scene'">场景</button>
            <button :class="{ active: tab === 'assets' }" @click="tab = 'assets'">资源</button>
        </div>

        <!-- ==================== 场景树 ==================== -->
        <div v-if="tab === 'scene'" class="panel-body scene-tree">
            <div class="tree-root">
                <span class="tree-caret">⌄</span><strong>当前场景</strong>
                <small>{{ sceneTotal }} 个单元</small>
            </div>

            <section v-for="group in sceneGroups" :key="group.type" class="tree-group">
                <div class="tree-layer">
                    <button class="group-toggle" type="button" @click="toggleGroup(panelKey('scene', group.type))">
                        <span class="group-caret" :class="{ collapsed: collapsed[panelKey('scene', group.type)] }">⌄</span>
                        <span class="layer-dot" :class="group.type"></span>
                        <span class="group-label">{{ group.label }}</span>
                        <b>{{ group.count }}</b>
                    </button>
                    <button class="eye-button" :class="{ visible: layerVisible[group.type] }"
                        @click="sceneStore.setLayerVisible(group.type, !layerVisible[group.type])"><el-icon>
                            <View />
                        </el-icon></button>
                </div>

                <div v-show="!collapsed[panelKey('scene', group.type)]" class="group-body">
                    <div class="group-opacity">
                        <span>整体透明度</span>
                        <el-slider class="opacity-slider" :model-value="opacityPercent(group.type)"
                            :show-tooltip="false" size="small" :min="5"
                            @input="onOpacityInput(group.type, $event)" />
                        <b>{{ opacityPercent(group.type) }}%</b>
                    </div>

                    <!-- 地层:逐层材质控制 -->
                    <div v-if="group.type === 'stratum' && stratumLayers.length" class="strata-tree">
                        <div v-for="item in stratumLayers" :key="item.key" class="strata-row"
                            :class="{ active: selectedLayerKey === item.key }">
                            <button class="layer-eye" :title="item.visible ? '隐藏' : '显示'"
                                @click="sceneStore.updateStratumLayer(item.key, { visible: !item.visible })"><el-icon>
                                    <View />
                                </el-icon></button>
                            <button class="layer-select" @click="selectedLayerKey = item.key">
                                <i :style="{ background: item.color }"></i><span>{{ item.layerName }}</span><small>{{
                                    item.visible ? 'ON' : 'OFF' }}</small>
                            </button>
                        </div>
                        <div v-if="selectedLayer" class="layer-editor">
                            <div class="editor-heading"><span>{{ selectedLayer.layerName }}</span><small>单元材质</small></div>
                            <label><span>颜色</span><el-color-picker :model-value="selectedLayer.color" size="small"
                                    @change="setSelectedLayerColor" /></label>
                            <label><span>透明度</span><b>{{ Math.round(selectedLayer.opacity * 100) }}%</b></label>
                            <el-slider :model-value="selectedLayer.opacity * 100" :show-tooltip="false"
                                @input="setSelectedLayerOpacity" />
                        </div>
                    </div>

                    <!-- 其余类型:列出已加载的模型 -->
                    <div v-else-if="group.items.length" class="scene-children">
                        <div v-for="item in group.items" :key="item.key" class="scene-child">
                            <i :style="{ background: item.color }"></i>
                            <span :title="item.label">{{ item.label }}</span>
                            <button class="scene-child-remove" title="从场景移除" @click="item.remove()">移除</button>
                        </div>
                    </div>
                    <p v-else class="empty-copy">场景中暂无{{ group.label }}</p>
                </div>
            </section>

            <div class="scene-options">
                <label><span>显示地层边缘</span><el-switch :model-value="showEdges" size="small"
                        @change="sceneStore.setShowEdges($event as boolean)" /></label>
            </div>
        </div>

        <!-- ==================== 资源树 ==================== -->
        <div v-else class="panel-body" v-loading="loading">
            <template v-if="localMode && !javaMode">
                <div class="local-note"><el-icon>
                        <UploadFilled />
                    </el-icon><strong>本地临时工作区</strong><span>这里只用于拖入电脑中的 GLB。要加载 server
                        静态模型和钻孔，请从项目中心进入数据库项目。</span><button @click="router.push('/projects')">返回项目中心</button></div>
            </template>
            <template v-else>
                <div class="source-note">
                    <template v-if="javaMode">
                        <b>JAVA ASSET API</b>
                        <span>{{ models.length }} 个模型资产 · project {{ workContext.projectId || '—' }} / version
                            {{ javaVersion?.id || workContext.versionId || '—' }}</span>
                        <span v-if="javaVersion?.originM">原点 {{ javaVersion.originM.x.toFixed(3) }},
                            {{ javaVersion.originM.y.toFixed(3) }}, {{ javaVersion.originM.z.toFixed(3) }} m ·
                            {{ javaVersion.displayZScale ?? 20 }}× 显示</span>
                    </template>
                    <template v-else>
                        <b>MODEL PACKAGE / CATALOG</b>
                        <span>{{ models.length }} 个模型资产 · {{ boreholes.length }} 个钻孔</span>
                    </template>
                </div>

                <p v-if="javaError" class="empty-copy java-error">Java 资产加载失败：{{ javaError }}</p>

                <!-- 一键加载辅助模型：合并地层 / 巷道 / 工作面三个开关独立显隐。
                     合并模型与逐层模型同属 stratum，因此模型级显隐单独走 sceneStore.modelVisibility。 -->
                <section v-if="!javaMode" class="auxiliary-bar">
                    <div class="aux-head">
                        <span>辅助模型</span>
                        <button class="ghost-button" type="button"
                            :disabled="auxiliaryLoading || !auxiliaryRows.some(row => row.asset)"
                            @click="loadAllAuxiliary">
                            {{ auxiliaryLoading ? '加载中' : '一键加载' }}
                        </button>
                    </div>
                    <div v-for="row in auxiliaryRows" :key="row.key" class="aux-row">
                        <span class="group-dot" :class="row.key"></span>
                        <span class="aux-label">{{ row.label }}</span>
                        <small class="aux-count">{{ row.asset ? `${row.count} 个 · ${row.loaded ? '已加载' : '未加载'}` : '包内无' }}</small>
                        <button class="aux-load" type="button" :disabled="!row.asset || row.busy"
                            @click="toggleAuxiliary(row)">
                            {{ row.loaded ? '移除' : row.busy ? '加载中' : '加载' }}
                        </button>
                        <el-switch :model-value="row.visible" :disabled="!row.loaded" size="small"
                            @change="(value: boolean | string | number) => setAuxiliaryVisible(row, Boolean(value))" />
                    </div>
                    <p class="aux-note">
                        合并地层/巷道/工作面与地层同一工程原点、同一 20× 显示倍率；巷道/工作面来自 QA 运行时配准文件（+0.321506 m 垂向，只施加一次）。
                        12-04 正式包的渲染轨与闭合壳逐字节相同，轴向剖切靠「剖切平面封口面」而不是内部面模型。
                    </p>
                </section>

                <section v-for="group in modelGroups" :key="group.key" class="resource-group">
                    <button class="group-title" type="button" @click="toggleGroup(panelKey('asset', group.key))">
                        <span class="group-caret"
                            :class="{ collapsed: collapsed[panelKey('asset', group.key)] }">⌄</span>
                        <span class="group-dot" :class="group.key"></span>
                        <span class="group-label">{{ group.label }}</span>
                        <b>{{ group.items.length }}</b>
                    </button>
                    <div v-show="!collapsed[panelKey('asset', group.key)]" class="group-body">
                        <div v-for="model in group.items" :key="model.id" class="resource-row"
                            :class="{
                                'is-loaded': variantStatus(model, 'render').loaded,
                                'is-shell-loaded': variantStatus(model, 'shell').loaded,
                            }">
                            <button class="resource-main"
                                :disabled="variantStatus(model, 'render').loaded || variantBusy(model)"
                                :title="hasShell(model) ? '渲染轨（对象表面）：轴向剖切的封口面由切割平面实时生成' : undefined"
                                @click="toggleVariant(model, 'render')">
                                <span class="resource-symbol" :class="group.key" :style="symbolStyle(model)">{{
                                    group.symbol }}</span>
                                <span class="resource-name"><strong>{{ model.name }}</strong><small>{{ subtitle(model)
                                        }}</small></span>
                                <span v-if="!hasShell(model)" class="load-state">{{ variantStatus(model, 'render').loaded
                                    ? '已加载' : variantStatus(model, 'render').loading ? '加载中' : '加载' }}</span>
                            </button>
                            <!-- 双轨几何:同一模型可选加载含壁渲染版或闭合壳（空心）版，二者互斥;
                                 点未生效段=加载该版(自动卸载另一版),点已生效段=移除 -->
                            <div v-if="hasShell(model)" class="variant-seg">
                                <button
                                    :class="{ on: variantStatus(model, 'render').loaded, loading: variantStatus(model, 'render').loading }"
                                    :disabled="variantBusy(model)" title="渲染轨（表面网格）：轴向剖切封口面在剖切平面处实时生成"
                                    @click="toggleVariant(model, 'render')">
                                    {{ variantStatus(model, 'render').loading ? '加载中' : '表面' }}
                                </button>
                                <button
                                    :class="{ on: variantStatus(model, 'shell').loaded, loading: variantStatus(model, 'shell').loading }"
                                    :disabled="variantBusy(model)" :title="variantStatus(model, 'shell').loaded
                                        ? '移除闭合壳版本'
                                        : '闭合壳：供剖面求交/体积分析；12-04 正式包与渲染轨逐字节相同'"
                                    @click="toggleVariant(model, 'shell')">
                                    {{ variantStatus(model, 'shell').loading ? '加载中' : '闭合壳' }}
                                </button>
                            </div>
                            <button v-if="!hasShell(model) && variantStatus(model, 'render').loaded" class="remove-state"
                                title="从场景移除" @click="toggleVariant(model, 'render')">移除</button>
                        </div>
                        <p v-if="!group.items.length" class="empty-copy">当前项目暂无{{ group.label }}</p>
                    </div>
                </section>

                <section v-if="!javaMode" class="resource-group">
                    <button class="group-title" type="button" @click="toggleGroup(panelKey('asset', 'borehole'))">
                        <span class="group-caret"
                            :class="{ collapsed: collapsed[panelKey('asset', 'borehole')] }">⌄</span>
                        <span class="group-dot borehole"></span>
                        <span class="group-label">钻孔模型</span>
                        <b>{{ boreholes.length }}</b>
                    </button>
                    <div v-show="!collapsed[panelKey('asset', 'borehole')]" class="group-body">
                        <div class="group-toolbar">
                            <input v-model="boreholeKeyword" class="group-search" placeholder="筛选孔号 / 名称" />
                            <button class="ghost-button" type="button" @click="showBoreholeList = !showBoreholeList">{{
                                showBoreholeList ? '收起' : '展开' }}</button>
                        </div>
                        <div class="resource-row" :class="{ 'is-disabled': !boreholes.length }">
                            <button class="resource-main" :disabled="!boreholes.length"
                                @click="boreholesLoaded ? removeAllBoreholes() : loadAllBoreholes()">
                                <span class="resource-symbol borehole">B</span>
                                <span class="resource-name"><strong>全部钻孔</strong><small>{{ loadedBoreholeCount }} /
                                        {{ boreholes.length }} 个孔位已加载</small></span>
                                <span class="load-state">{{ boreholesLoaded ? '移除全部' : '加载全部' }}</span>
                            </button>
                        </div>
                        <template v-if="showBoreholeList || boreholeKeyword">
                            <div v-for="item in filteredBoreholes" :key="item.id" class="resource-row"
                                :class="{ 'is-loaded': isBoreholeLoaded(item.id) }">
                                <button class="resource-main" :disabled="isBoreholeLoaded(item.id)"
                                    @click="loadBorehole(item)">
                                    <span class="resource-symbol borehole">·</span>
                                    <span class="resource-name"><strong>{{ item.name || item.code }}</strong><small>{{
                                            item.code }} · 孔深 {{ item.total_depth }} m</small></span>
                                    <span class="load-state">{{ isBoreholeLoaded(item.id) ? '已加载' : '加载' }}</span>
                                </button>
                                <button v-if="isBoreholeLoaded(item.id)" class="remove-state" title="从场景移除"
                                    @click="removeBorehole(item.id)">移除</button>
                            </div>
                            <p v-if="!filteredBoreholes.length" class="empty-copy">没有匹配的钻孔</p>
                            <p v-else-if="boreholeKeyword" class="empty-copy">匹配 {{ filteredBoreholes.length }} 个钻孔</p>
                        </template>
                        <p v-else class="empty-copy">展开后可单独加载指定钻孔</p>
                    </div>
                </section>
                <p v-if="javaMode" class="empty-copy">
                    Java 模式下钻孔由剖面分析接口按走廊返回，左侧面板暂不单独列出孔位。
                </p>
            </template>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { toBoreholeDetail, workspaceApi, type BoreholeRecord, type ModelAssetRecord } from '@/api/workspace'
import type { JavaVersionInfo } from '@/api/javaClient'
import { javaAssetFileUrl, listJavaAssets, type JavaAssetView } from '@/api/javaAssets'
import { useSceneStore } from '@/stores'
import { useWorkContextStore } from '@/stores/workContextStore'
import type { BoreholeItem, ModelItem } from '@/types'

type RenderType = 'stratum' | 'workingface' | 'roadway'
type SceneType = RenderType | 'borehole'
/** 资源树中的模型分组:巷道 / 工作面 / 合并地层 / 分层地层 */
type AssetGroupKey = 'roadway' | 'workingface' | 'combined' | 'strata'

interface AssetGroupDef {
    key: AssetGroupKey
    label: string
    symbol: string
}

const ASSET_GROUPS: AssetGroupDef[] = [
    { key: 'roadway', label: '巷道模型', symbol: 'R' },
    { key: 'workingface', label: '工作面模型', symbol: 'W' },
    { key: 'combined', label: '合并地层模型', symbol: 'C' },
    { key: 'strata', label: '分层地层模型', symbol: 'M' },
]

const route = useRoute()
const router = useRouter()
const sceneStore = useSceneStore()
const workContext = useWorkContextStore()
const { layerVisible, showEdges, stratumLayers, groupOpacity } = storeToRefs(sceneStore)

const tab = ref<'scene' | 'assets'>(
    route.params.projectId === 'local' && !workContext.isJava ? 'scene' : 'assets',
)
const selectedLayerKey = ref<string | null>(null)
const loading = ref(false)
const models = ref<ModelAssetRecord[]>([])
const boreholes = ref<BoreholeRecord[]>([])
const boreholeKeyword = ref('')
const showBoreholeList = ref(false)
const collapsed = reactive<Record<string, boolean>>({})
const projectId = computed(() => String(route.params.projectId))
const localMode = computed(() => projectId.value === 'local')
/**
 * java 模式：资产清单与模型文件都来自 Java API（VITE_SECTION_SOURCE=java）。
 * 该模式下即使路由是 /workspace/local 也没有 Python 项目上下文，
 * 不能再走 workspaceApi.listModels（会得到 0 个资产），改为读 Java 版本资产。
 */
const javaMode = computed(() => workContext.isJava)
const javaVersion = ref<JavaVersionInfo | null>(null)
const javaError = ref('')
const selectedLayer = computed(() => stratumLayers.value.find(item => item.key === selectedLayerKey.value) || null)

// ==================== 资源分组 ====================

/** 把后端 model_type + metadata 归一化到资源树分组 */
function groupOf(asset: ModelAssetRecord): AssetGroupKey {
    if (asset.model_type === 'roadway') return 'roadway'
    if (asset.model_type === 'working_face') return 'workingface'
    return asset.metadata_json?.combined ? 'combined' : 'strata'
}

/** 三维场景中的渲染类型 */
function renderType(asset: ModelAssetRecord): RenderType {
    const group = groupOf(asset)
    return group === 'workingface' || group === 'roadway' ? group : 'stratum'
}

const modelGroups = computed(() => ASSET_GROUPS.map(def => ({
    ...def,
    items: models.value
        .filter(asset => groupOf(asset) === def.key)
        // 分层按 catalog 层序自浅至深排列,其余按名称稳定排序
        .sort(def.key === 'strata' ? byLayerIndex : byName),
})))

function byLayerIndex(a: ModelAssetRecord, b: ModelAssetRecord) {
    return (a.metadata_json?.layer_index ?? 0) - (b.metadata_json?.layer_index ?? 0)
}

function byName(a: ModelAssetRecord, b: ModelAssetRecord) {
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
}

function toggleGroup(key: string) {
    collapsed[key] = !collapsed[key]
}

/** 折叠面板 key 加作用域前缀,避免“场景/资源”两个页签里同名分组互相干扰 */
function panelKey(scope: 'scene' | 'asset', key: string) {
    return `${scope}:${key}`
}

// ==================== 图层整体透明度 ====================

function opacityPercent(type: SceneType) {
    return Math.round((groupOpacity.value[type] ?? 1) * 100)
}

function onOpacityInput(type: SceneType, value: number | number[]) {
    if (typeof value === 'number') sceneStore.setGroupOpacity(type, value / 100)
}

function subtitle(asset: ModelAssetRecord) {
    const meta = asset.metadata_json || {}
    const file = String(meta.source_file || '').split('/').pop()
    if (meta.java_asset) {
        // Java 资产面板要求直接看到 code / 层序 / 轨道文件名
        const layer = meta.layer_index != null ? `层序 ${meta.layer_index}` : ''
        return [meta.code, layer, file].filter(Boolean).join(' · ')
    }
    // 双轨说明由行内的「含壁/空心壳」分段控件承载,副标题不再重复
    if (meta.combined) return `全层位合并${file ? ` · ${file}` : ''}`
    if (meta.layer_index != null) return `层序 ${meta.layer_index}${file ? ` · ${file}` : ''}`
    return `${file || asset.model_type}`
}

/** 分层模型用 catalog 配色作为符号色,便于与三维地层对应 */
function symbolStyle(asset: ModelAssetRecord) {
    const color = asset.metadata_json?.color_hex
    if (!color) return {}
    const readable = readableOnDark(color)
    return { borderColor: readable, color: readable }
}

/** catalog 中煤层的近黑配色在深色面板上不可见,按亮度抬升一档 */
function readableOnDark(hex: string) {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex)
    if (!match) return hex
    const value = parseInt(match[1], 16)
    const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255]
    const luminance = (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) / 255
    if (luminance >= 0.35) return hex
    const lift = (channel: number) => Math.round(channel + (255 - channel) * 0.45)
    return `#${channels.map(c => lift(c).toString(16).padStart(2, '0')).join('')}`
}

// ==================== 模型加载(双轨几何) ====================

/** 几何轨:render = 渲染轨（对象表面）;shell = 闭合壳（分析用；12-04 与渲染轨逐字节相同） */
type GeometryVariant = 'render' | 'shell'

/** 壳版本在场景/加载状态表中用独立 id,避免与含壁版本互相覆盖 */
function variantIdOf(asset: ModelAssetRecord, variant: GeometryVariant) {
    return variant === 'shell' ? `${asset.id}::shell` : asset.id
}

/** catalog 是否提供了闭合壳(旧交付包没有) */
function hasShell(asset: ModelAssetRecord) {
    return Boolean(asset.metadata_json?.shell_file)
}

function variantStatus(asset: ModelAssetRecord, variant: GeometryVariant) {
    return sceneStore.getModelLoadStatus(renderType(asset), variantIdOf(asset, variant))
}

/** 任一几何轨在加载中 → 分段两格与主按钮都禁用,避免加载途中来回切换 */
function variantBusy(asset: ModelAssetRecord) {
    return variantStatus(asset, 'render').loading || variantStatus(asset, 'shell').loading
}

function loadModelVariant(asset: ModelAssetRecord, variant: GeometryVariant) {
    const type = renderType(asset)
    const id = variantIdOf(asset, variant)
    const isShell = variant === 'shell'
    // Java 资产版本号来自 JavaVersionInfo；catalog 交付包不走资产接口
    const versionId = String(asset.current_version_id || javaVersion.value?.id || '')
    const model: ModelItem = {
        id,
        name: isShell ? `${asset.name}（闭合壳）` : asset.name,
        type,
        version: 'current',
        format: 'glb',
        description: isShell
            ? '闭合壳：供剖面求交/体积分析（12-04 正式包与渲染轨逐字节相同）'
            : '渲染轨（对象表面）：轴向剖切封口面在平面处实时生成',
        fileName: isShell ? `${asset.name}_shell.glb` : `${asset.name}.glb`,
        // Java 模式必须走带 Bearer 的资产下载接口；Python 交付包走模型文件接口
        fileUrl: javaMode.value
            ? javaAssetFileUrl(asset.id, versionId)
            : workspaceApi.modelFileUrl(asset.id, variant),
        // geometry_variant 供加载器/图层树区分两套几何(文件名与图层名后缀、跳过 LOD)
        metadata: { ...asset.metadata_json, geometry_variant: variant },
    }
    if (javaMode.value) {
        // 三维侧据此走 fetch + GLTFLoader.parse（Java 资产接口需要 Bearer）
        model.javaAsset = { assetId: asset.id, versionId, variant: isShell ? 'shell' : 'render' }
    }
    sceneStore.requestLoadModel({ type, id: model.id, name: model.name, model })
}

/**
 * 切换某个模型的几何轨:点击已加载的轨→移除;否则先卸载另一轨(两套几何重合,同时加载会重叠)。
 * 旧交付包无 shell_file 时只有含壁版可用。
 */
function toggleVariant(asset: ModelAssetRecord, variant: GeometryVariant) {
    const current = variantStatus(asset, variant)
    if (current.loaded || current.loading) {
        sceneStore.requestUnloadModel({ type: renderType(asset), id: variantIdOf(asset, variant) })
        return
    }
    // 轴向三轴剖切与几何轨无关：封口面由 SceneCanvas 在剖切平面处生成。
    // 正式 12-04 包的渲染轨与闭合壳逐字节相同，切换只影响加载的文件。
    const other: GeometryVariant = variant === 'shell' ? 'render' : 'shell'
    if (variantStatus(asset, other).loaded) {
        sceneStore.requestUnloadModel({ type: renderType(asset), id: variantIdOf(asset, other) })
    }
    loadModelVariant(asset, variant)
}

// ==================== 辅助模型（合并地层 / 巷道 / 工作面） ====================

type AuxiliaryKey = 'combined' | 'roadway' | 'workingface'

interface AuxiliaryRow {
    key: AuxiliaryKey
    label: string
    /** 该分组下的全部资产（合并组可能同时有含壁壳与 z20 预缩放副本） */
    assets: ModelAssetRecord[]
    /** 一键加载优先使用的资产（合并组优先非 z20 版本） */
    asset: ModelAssetRecord | null
    count: number
    loaded: boolean
    busy: boolean
    visible: boolean
}

const AUXILIARY_DEFS: Array<{ key: AuxiliaryKey; label: string }> = [
    { key: 'combined', label: '合并地层模型' },
    { key: 'roadway', label: '巷道模型' },
    { key: 'workingface', label: '工作面模型' },
]

/** 合并组优先真实比例版本；z20 只有几何预缩放、没有信息增量，放在后面备选 */
function auxiliaryAssets(key: AuxiliaryKey) {
    return models.value
        .filter(asset => groupOf(asset) === key)
        .sort((a, b) => Number(Boolean(a.metadata_json?.z20)) - Number(Boolean(b.metadata_json?.z20)))
}

const auxiliaryRows = computed<AuxiliaryRow[]>(() => AUXILIARY_DEFS.map(def => {
    const assets = auxiliaryAssets(def.key)
    const variants = assets.flatMap(asset => (['render', 'shell'] as GeometryVariant[])
        .map(variant => ({ asset, variant, status: variantStatus(asset, variant) })))
    const loaded = variants.some(item => item.status.loaded)
    return {
        ...def,
        assets,
        asset: assets[0] ?? null,
        count: assets.length,
        loaded,
        busy: variants.some(item => item.status.loading),
        // 模型级开关同时作用于含壁/空心壳与 z20 副本，避免切换几何轨时“偷偷又显示”
        visible: !loaded || assets.every(asset =>
            sceneStore.isModelVisible(asset.id) && sceneStore.isModelVisible(variantIdOf(asset, 'shell'))),
    }
}))

const auxiliaryLoading = ref(false)

/**
 * 一键加载：对尚未加载的分组各加载一个首选资产（已加载的保持不动）。
 *
 * sceneStore.loadRequest 是单槽位：同时发三个请求只有最后一个会被 SceneCanvas
 * 消费，前两个会永远停在“加载中”。因此这里按组串行，等上一组真正 settled 再发下一组。
 */
async function loadAllAuxiliary() {
    if (auxiliaryLoading.value) return
    auxiliaryLoading.value = true
    try {
        for (const row of auxiliaryRows.value) {
            if (!row.asset || row.loaded || row.busy) continue
            loadModelVariant(row.asset, 'render')
            await waitVariantSettled(row.asset, 'render')
        }
    } finally {
        auxiliaryLoading.value = false
    }
}

/** 轮询等待某资产某几何轨离开 loading 状态（成功或失败都返回，失败由 UI 状态体现） */
function waitVariantSettled(asset: ModelAssetRecord, variant: GeometryVariant, timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs
    return new Promise<void>((resolve) => {
        const tick = () => {
            const status = variantStatus(asset, variant)
            // loading 结束即视为“已结算”：成功时 loaded=true，失败时 loaded=false，
            // 都不能把一键加载继续堵在上一组。
            if (!status.loading || Date.now() > deadline) {
                resolve()
                return
            }
            window.setTimeout(tick, 200)
        }
        window.setTimeout(tick, 200)
    })
}

/** 单组加载/移除：加载用首选资产；移除会清掉该组已加载的全部几何轨 */
function toggleAuxiliary(row: AuxiliaryRow) {
    if (row.loaded) {
        for (const asset of row.assets) {
            for (const variant of ['render', 'shell'] as GeometryVariant[]) {
                if (variantStatus(asset, variant).loaded || variantStatus(asset, variant).loading) {
                    sceneStore.requestUnloadModel({ type: renderType(asset), id: variantIdOf(asset, variant) })
                }
            }
        }
        return
    }
    if (row.asset) loadModelVariant(row.asset, 'render')
}

/** 三个开关独立显隐：写模型级可见性，含壁/空心壳两个 id 都写，几何轨切换后状态仍成立 */
function setAuxiliaryVisible(row: AuxiliaryRow, visible: boolean) {
    for (const asset of row.assets) {
        sceneStore.setModelVisible(asset.id, visible)
        sceneStore.setModelVisible(variantIdOf(asset, 'shell'), visible)
    }
}

async function loadResources() {
    if (javaMode.value) {
        await loadJavaResources()
        return
    }
    if (localMode.value) return
    loading.value = true
    try {
        [models.value, boreholes.value] = await Promise.all([
            workspaceApi.listModels(projectId.value),
            workspaceApi.listBoreholes(projectId.value),
        ])
    } finally { loading.value = false }
}

/**
 * java 模式：从 Java 版本资产接口读取 8 个对象。
 *
 * 资产元数据只有 code/layerIndex/name/colorHex，坐标系约定来自导入包
 * catalog（局部米制、Z-up、真实竖向比例），显示倍率取版本 displayZScale，
 * 因此这里补成与 fixture 相同的 metadata_json 形状，三维加载路径无需分叉。
 */
async function loadJavaResources() {
    loading.value = true
    javaError.value = ''
    try {
        const { version, assets } = await listJavaAssets()
        javaVersion.value = version
        models.value = assets
            .map(asset => toJavaAssetRecord(asset, version))
            // 资产面板按层序自浅至深排列
            .sort(byLayerIndex)
        // Java 模式暂不接 Python 钻孔表；钻孔随剖面分析接口按走廊返回，面板留空。
        boreholes.value = []
    } catch (err) {
        models.value = []
        boreholes.value = []
        javaError.value = err instanceof Error ? err.message : String(err)
    } finally { loading.value = false }
}

/** Java AssetView → 资源面板记录（保持与 Python ModelAssetRecord 同形） */
function toJavaAssetRecord(asset: JavaAssetView, version: JavaVersionInfo): ModelAssetRecord {
    return {
        id: asset.id,
        project_id: workContext.projectId,
        name: asset.name,
        // Java 资产都是地层单元（12-04 包 8 对象），归入“分层地层模型”
        model_type: 'stratum',
        status: 'ready',
        current_version_id: String(version.id),
        metadata_json: {
            code: asset.code,
            layer_index: asset.layerIndex,
            color_hex: asset.colorHex || undefined,
            // 导入包约定：GLB 为局部米制、Z-up、真实竖向比例；仅显示层乘 20×
            local_coordinates: true,
            vertical_scale: version.displayZScale ?? 20,
            source_file: `${asset.code}.glb`,
            kind: asset.kind,
            shared_geometry: asset.sharedGeometry,
            java_asset: true,
            java_variant: 'render',
            origin_m: version.originM ?? null,
        },
    }
}

// ==================== 钻孔 ====================

const filteredBoreholes = computed(() => {
    const keyword = boreholeKeyword.value.trim().toLowerCase()
    if (!keyword) return boreholes.value
    return boreholes.value.filter(item => `${item.name} ${item.code}`.toLowerCase().includes(keyword))
})

const loadedBoreholeCount = computed(() => boreholes.value.filter(item => isBoreholeLoaded(item.id)).length)

// 任一钻孔在场景中即视为"已加载"，此时整组按钮切换为移除全部
const boreholesLoaded = computed(() => loadedBoreholeCount.value > 0)

function isBoreholeLoaded(id: string) {
    return sceneStore.getModelLoadStatus('borehole', id).loaded
}

function loadBorehole(item: BoreholeRecord) {
    // 单孔操作后整组标记失效,否则再次点击"加载全部"会被去重拦截
    sceneStore.clearLoadStatus('borehole', '__all__')
    sceneStore.requestLoadModel({ type: 'borehole', id: item.id, name: item.name || item.code, boreholeList: [toBoreholeDetail(item)] })
}

function removeBorehole(id: string) {
    sceneStore.clearLoadStatus('borehole', '__all__')
    sceneStore.requestUnloadModel({ type: 'borehole', id })
}

function removeAllBoreholes() {
    sceneStore.requestUnloadModel({ type: 'borehole', id: '__all__' })
}

function loadAllBoreholes() {
    const items: BoreholeItem[] = boreholes.value.map(toBoreholeDetail)
    sceneStore.requestLoadModel({ type: 'borehole', id: '__all__', name: '全部钻孔', boreholeList: items })
}

// ==================== 场景树 ====================

interface SceneChild {
    key: string
    label: string
    color: string
    remove: () => void
}

const DEFAULT_CHILD_COLOR: Record<RenderType, string> = {
    stratum: '#8a6740',
    workingface: '#88614f',
    roadway: '#6b7f8c',
}

/** 已加载到场景中的非地层模型(含钻孔),按类型归组 */
function loadedChildren(type: SceneType): SceneChild[] {
    if (type === 'borehole') {
        return boreholes.value
            .filter(item => isBoreholeLoaded(item.id))
            .map(item => ({
                key: item.id,
                label: item.name || item.code,
                color: '#527b70',
                remove: () => removeBorehole(item.id),
            }))
    }
    return models.value
        .filter(asset => renderType(asset) === type)
        .flatMap(asset => (['render', 'shell'] as GeometryVariant[])
            .filter(variant => variantStatus(asset, variant).loaded)
            .map((variant): SceneChild => ({
                key: variantIdOf(asset, variant),
                label: variant === 'shell' ? `${asset.name}（闭合壳）` : asset.name,
                color: asset.metadata_json?.color_hex || DEFAULT_CHILD_COLOR[type],
                remove: () => toggleVariant(asset, variant),
            })))
}

const SCENE_GROUPS: { type: SceneType; label: string }[] = [
    { type: 'stratum', label: '地层模型' },
    { type: 'borehole', label: '钻孔' },
    { type: 'workingface', label: '工作面' },
    { type: 'roadway', label: '巷道' },
]

const sceneGroups = computed(() => SCENE_GROUPS.map(group => {
    const items = group.type === 'stratum' ? [] : loadedChildren(group.type)
    return {
        ...group,
        items,
        count: group.type === 'stratum' ? stratumLayers.value.length : items.length,
    }
}))

const sceneTotal = computed(() => sceneGroups.value.reduce((sum, group) => sum + group.count, 0))

// ==================== 地层单元材质 ====================

function setSelectedLayerColor(value: string | null) {
    if (selectedLayer.value && value) sceneStore.updateStratumLayer(selectedLayer.value.key, { color: value })
}

function setSelectedLayerOpacity(value: number | number[]) {
    if (selectedLayer.value && typeof value === 'number') {
        sceneStore.updateStratumLayer(selectedLayer.value.key, { opacity: value / 100 })
    }
}

onMounted(loadResources)
</script>

<style scoped>
.resource-explorer {
    height: 100%;
    display: flex;
    flex-direction: column;
    background: #121714;
    border-right: 1px solid var(--studio-border);
}

.panel-heading {
    height: 70px;
    padding: 15px 16px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--studio-border);
}

.panel-kicker {
    font: 9px Bahnschrift, sans-serif;
    letter-spacing: .18em;
    color: var(--studio-copper);
}

.panel-heading h2 {
    font-size: 15px;
    margin-top: 3px;
}

.icon-button {
    width: 30px;
    height: 30px;
    border: 1px solid var(--studio-border);
    background: #191f1b;
    color: #9da69e;
    cursor: pointer;
}

.panel-tabs {
    height: 38px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-bottom: 1px solid var(--studio-border);
}

.panel-tabs button {
    border: 0;
    background: transparent;
    color: #6f7971;
    font-size: 12px;
    cursor: pointer;
    position: relative;
}

.panel-tabs button.active {
    color: #e1ded2;
}

.panel-tabs button.active::after {
    content: "";
    position: absolute;
    left: 25%;
    right: 25%;
    bottom: -1px;
    height: 2px;
    background: var(--studio-copper);
}

.panel-body {
    flex: 1;
    overflow: auto;
    padding: 12px;
}

/* ---------- 场景树 ---------- */
.tree-root {
    height: 34px;
    display: flex;
    align-items: center;
    gap: 7px;
    color: #d4d4cc;
    border-bottom: 1px solid #29302a;
}

.tree-root small {
    margin-left: auto;
    color: #5f685f;
    font-size: 9px;
}

.tree-caret {
    color: #956b3d;
}

.tree-group {
    border-bottom: 1px solid #232923;
}

.tree-group .tree-layer {
    border-bottom: 0;
}

.tree-layer {
    height: 39px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid #252b26;
    color: #aab1aa;
    font-size: 11px;
}

.group-toggle {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: inherit;
    text-align: left;
    cursor: pointer;
}

.group-toggle:hover {
    color: #c3c8c1;
}

.tree-layer b {
    margin-left: auto;
    color: #59625b;
    font: 9px Bahnschrift;
}

.eye-button {
    width: 24px;
    border: 0;
    background: transparent;
    color: #485149;
    cursor: pointer;
}

.eye-button.visible {
    color: #b98a52;
}

.layer-dot {
    width: 7px;
    height: 7px;
    background: #8a6740;
    flex: none;
}

.layer-dot.borehole {
    background: #527b70;
}

.layer-dot.workingface {
    background: #88614f;
}

.layer-dot.roadway {
    background: #6b7f8c;
}

.scene-children {
    margin: 2px 0 8px 34px;
    border-left: 1px solid #343b35;
}

.scene-child {
    height: 29px;
    display: flex;
    align-items: center;
    gap: 7px;
    padding-right: 6px;
    border-bottom: 1px solid #232923;
    color: #8d958e;
    font-size: 10px;
}

.scene-child i {
    width: 7px;
    height: 7px;
    margin-left: -4px;
    border: 1px solid #111;
    flex: none;
}

.scene-child span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.scene-child-remove {
    flex: none;
    border: 0;
    background: transparent;
    color: #7d5743;
    font-size: 10px;
    cursor: pointer;
}

.scene-child-remove:hover {
    color: #ff8a5c;
}

.strata-tree {
    margin: 4px 0 12px 34px;
    border-left: 1px solid #343b35;
}

.strata-row {
    display: flex;
    border-bottom: 1px solid #252b26;
}

.strata-row.active {
    background: #1b211c;
}

.strata-row button {
    height: 31px;
    display: flex;
    align-items: center;
    border: 0;
    background: transparent;
    color: #7d867e;
    font-size: 10px;
    cursor: pointer;
}

.strata-row button:hover {
    color: #d5d4cc;
}

.layer-eye {
    width: 28px;
    justify-content: center;
}

.layer-select {
    min-width: 0;
    flex: 1;
    gap: 7px;
    text-align: left;
}

.layer-select i {
    width: 7px;
    height: 7px;
    margin-left: -4px;
    border: 1px solid #111;
    flex: none;
}

.layer-select span {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.layer-select small {
    padding-right: 7px;
    font: 8px Bahnschrift;
    color: #525a53;
}

.layer-editor {
    margin: 8px 0 12px;
    padding: 10px;
    border: 1px solid #3a413b;
    background: #171c18;
}

.editor-heading {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 9px;
    color: #c6c9c1;
    font-size: 10px;
}

.editor-heading span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.editor-heading small {
    color: #6c756d;
    white-space: nowrap;
}

.layer-editor label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 7px 0;
    color: #858e86;
    font-size: 10px;
}

.layer-editor label b {
    font: 9px Bahnschrift;
    color: #bd8950;
}

.scene-options {
    padding-top: 12px;
    border-top: 1px solid #303731;
}

.scene-options label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    color: #818a82;
    margin: 7px 0;
}

/* ---------- 资源树 ---------- */
.source-note {
    margin-bottom: 14px;
    padding: 10px;
    border-left: 2px solid #8b6337;
    background: #181d19;
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.source-note b {
    font: 9px Bahnschrift;
    color: #bc8950;
    letter-spacing: .09em;
}

.source-note span {
    font-size: 9px;
    color: #687169;
}

/* ---------- 辅助模型一键加载 ---------- */
.auxiliary-bar {
    margin: 10px 0 12px;
    padding: 9px 10px 8px;
    border: 1px solid #2c332d;
    background: #151b16;
}

.aux-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 7px;
    font: 9px Bahnschrift, sans-serif;
    letter-spacing: .16em;
    color: var(--studio-copper);
    text-transform: uppercase;
}

.aux-head .ghost-button {
    height: 22px;
    padding: 0 8px;
}

.aux-row {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 26px;
}

.aux-row + .aux-row {
    border-top: 1px solid #232923;
}

.aux-label {
    flex: none;
    font-size: 11px;
    color: #c9cec7;
}

.aux-count {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 9px;
    color: #6f7971;
}

.aux-load {
    flex: none;
    height: 20px;
    padding: 0 7px;
    border: 1px solid #3a443b;
    background: #1b221c;
    color: #aab4ab;
    font-size: 9px;
    cursor: pointer;
}

.aux-load:hover:not(:disabled) {
    border-color: var(--studio-copper);
    color: #e5dcc9;
}

.aux-load:disabled {
    opacity: .4;
    cursor: default;
}

.aux-note {
    margin: 7px 0 0;
    font-size: 9px;
    line-height: 1.6;
    color: #626c64;
}

.resource-group {
    margin-bottom: 10px;
    border: 1px solid #262d27;
    background: #151a16;
}

.group-title {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 9px 9px 7px;
    border: 0;
    border-bottom: 1px solid #2b322c;
    background: transparent;
    color: #879088;
    font-size: 11px;
    letter-spacing: .08em;
    text-align: left;
    cursor: pointer;
}

.group-title:hover {
    color: #c3c8c1;
}

.group-title b {
    margin-left: auto;
    color: #655d4e;
    font: 10px Bahnschrift, sans-serif;
}

.group-caret {
    width: 10px;
    color: #956b3d;
    transition: transform .15s ease;
}

.group-caret.collapsed {
    transform: rotate(-90deg);
}

.group-dot {
    width: 7px;
    height: 7px;
    flex: none;
}

.group-dot.roadway {
    background: #6b7f8c;
}

.group-dot.workingface {
    background: #88614f;
}

.group-dot.combined {
    background: #c49154;
}

.group-dot.strata {
    background: #8a6740;
}

.group-dot.borehole {
    background: #527b70;
}

.group-label {
    flex: 1;
}

.group-body {
    padding: 2px 8px 8px;
}

/* ---------- 一级分组的整体透明度滑块 ---------- */
.group-opacity {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 0 3px;
    color: #6f7971;
    font-size: 10px;
}

.group-opacity>span {
    flex: none;
    letter-spacing: .05em;
}

.group-opacity>b {
    flex: none;
    min-width: 30px;
    text-align: right;
    font: 9px Bahnschrift, sans-serif;
    color: #bd8950;
}

.opacity-slider {
    flex: 1;
    min-width: 0;
}

.opacity-slider :deep(.el-slider__runway) {
    height: 3px;
    margin: 6px 0;
    background: #2c332d;
}

.opacity-slider :deep(.el-slider__bar) {
    height: 3px;
    background: #a9764a;
}

.opacity-slider :deep(.el-slider__button-wrapper) {
    top: -16px;
}

.opacity-slider :deep(.el-slider__button) {
    width: 10px;
    height: 10px;
    border-color: #c49154;
    background: #1b201c;
}

.group-toolbar {
    display: flex;
    gap: 6px;
    padding: 8px 0 6px;
}

.group-search {
    flex: 1;
    min-width: 0;
    height: 26px;
    padding: 0 8px;
    border: 1px solid #303832;
    background: #171c18;
    color: #c3c8c1;
    font-size: 10px;
}

.group-search::placeholder {
    color: #586158;
}

.ghost-button {
    flex: none;
    padding: 0 9px;
    height: 26px;
    border: 1px solid #3a413b;
    background: #191f1b;
    color: #9aa29a;
    font-size: 10px;
    cursor: pointer;
}

.ghost-button:hover {
    color: #d7d4ca;
    border-color: #4d564d;
}

.resource-row {
    width: 100%;
    display: flex;
    align-items: center;
    border: 0;
    border-top: 1px solid #272d28;
    background: transparent;
    color: #bfc5bd;
    font: inherit;
    text-align: left;
}

.resource-row:hover {
    background: #1b211d;
    color: #eee8db;
}

.resource-row:disabled {
    cursor: default;
    opacity: .62;
}

.resource-row.is-disabled .resource-main {
    cursor: default;
    opacity: .62;
}

.resource-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 7px;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
}

.resource-main:disabled {
    cursor: default;
}

.resource-row.is-loaded .resource-main {
    cursor: default;
    opacity: .62;
}

.remove-state {
    flex: none;
    padding: 9px 10px;
    border: 0;
    background: transparent;
    color: #b06a4a;
    font: 10px Bahnschrift, sans-serif;
    cursor: pointer;
}

.remove-state:hover {
    color: #ff8a5c;
}

/* 双轨几何分段切换(“含壁”为主轨,“空心壳”为闭合壳版;点生效段=移除,点另一段=切换) */
.variant-seg {
    flex: none;
    display: flex;
    margin-right: 4px;
    border: 1px solid #333c34;
    border-radius: 4px;
    overflow: hidden;
}

.variant-seg button {
    padding: 5px 8px;
    border: 0;
    background: #151a16;
    color: #8a938b;
    font: 10px Bahnschrift, sans-serif;
    white-space: nowrap;
    cursor: pointer;
}

.variant-seg button+button {
    border-left: 1px solid #333c34;
}

.variant-seg button:hover:not(:disabled):not(.on) {
    color: #dfd9ca;
}

.variant-seg button.on {
    background: #1d1a13;
    color: #d5a468;
}

.variant-seg button:disabled {
    opacity: .55;
    cursor: default;
}

.variant-seg button.loading:disabled {
    opacity: 1;
    color: #c49154;
    animation: variant-loading 1.1s ease-in-out infinite;
}

@keyframes variant-loading {

    0%,
    100% {
        opacity: .55
    }

    50% {
        opacity: 1
    }
}

/* 空心壳生效时的行级标识 */
.resource-row.is-shell-loaded {
    box-shadow: inset 2px 0 0 var(--studio-copper, #b57d3d);
    background: rgba(181, 125, 61, .05);
}

.resource-symbol {
    width: 25px;
    height: 25px;
    flex: none;
    display: grid;
    place-items: center;
    border: 1px solid #765a36;
    color: #c49154;
    font: 10px Bahnschrift, sans-serif;
}

.resource-symbol.borehole {
    border-color: #47645d;
    color: #79a395;
}

.resource-symbol.roadway {
    border-color: #51636e;
    color: #8aa6b5;
}

.resource-symbol.workingface {
    border-color: #6d4f41;
    color: #b08a76;
}

.resource-symbol.combined {
    border-color: #8b6a3c;
    color: #d3a462;
}

.resource-name {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    
}

.resource-name strong {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.resource-name small {
    font-size: 9px;
    color: #687169;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.load-state {
    font: 9px Bahnschrift;
    color: #9a7549;
    white-space: nowrap;
}

.empty-copy {
    padding: 12px 6px;
    color: #59625b;
    font-size: 11px;
}

.java-error {
    padding: 9px 8px;
    border-left: 2px solid #a4583b;
    background: #1d1512;
    color: #d08a6b;
}

.local-note {
    min-height: 210px;
    padding: 18px;
    border: 1px dashed #3c453e;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 9px;
    color: #747e76;
}

.local-note .el-icon {
    font-size: 28px;
    color: #aa7a43;
}

.local-note strong {
    color: #c5c7bf;
}

.local-note span {
    font-size: 11px;
    max-width: 200px;
    line-height: 1.6;
}

.local-note button {
    margin-top: 4px;
    padding: 7px 11px;
    border: 1px solid #725534;
    background: #1b201c;
    color: #c6965c;
    cursor: pointer;
}
</style>
