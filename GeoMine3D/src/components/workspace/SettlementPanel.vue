<template>
    <section class="settlement-panel">
        <header class="sp-head">
            <div>
                <span class="sp-kicker">ANALYSIS / SETTLEMENT</span>
                <h2>沉陷对比</h2>
            </div>
            <span class="sp-state" :class="stateTone"><i></i>{{ stateText }}</span>
        </header>

        <div class="sp-body">
            <!-- 能力状态：入口按 Java 清单与 GPU 能力真实启用 -->
            <div v-if="store.capability === 'loading'" class="sp-loading">
                <el-skeleton :rows="3" animated />
            </div>

            <template v-else-if="store.capability === 'missing'">
                <el-alert type="info" :closable="false" show-icon
                    title="当前版本未登记模拟沉陷场" :description="missingCopy" />
                <div class="sp-actions">
                    <el-button size="small" @click="retry">重新检测</el-button>
                </div>
            </template>

            <template v-else-if="store.capability === 'error'">
                <el-alert type="error" :closable="false" show-icon title="沉陷场读取失败"
                    :description="store.capabilityError || '未知错误'" />
                <div class="sp-actions">
                    <el-button size="small" @click="retry">同源重试</el-button>
                </div>
            </template>

            <template v-else-if="store.capability === 'ready'">
                <div class="sp-watermark">
                    <el-tag type="warning" effect="dark" size="small">模拟数据 · 非实测</el-tag>
                    <span>数据源：Java 版本 {{ contextVersion }} · {{ store.fields.length }} 份场</span>
                </div>

                <label v-if="store.fields.length > 1" class="sp-field">
                    <span>沉陷场</span>
                    <el-select :model-value="store.activeFieldId" size="small"
                        @update:model-value="store.selectField(String($event))">
                        <el-option v-for="field in store.fields" :key="field.id"
                            :label="`${field.fieldName} · ${field.stageCount} 期`" :value="field.id" />
                    </el-select>
                </label>

                <div class="sp-toggle">
                    <div class="sp-toggle-main">
                        <b>启用沉陷对比</b>
                        <small>{{ enableHint }}</small>
                    </div>
                    <el-switch :model-value="store.enabled" :disabled="!store.canEnable || store.fieldLoading"
                        @change="toggleEnabled(Boolean($event))" />
                </div>

                <el-alert v-if="store.gpuState === 'unsupported'" type="warning" :closable="false" show-icon
                    title="当前设备不支持沉陷 GPU 着色" :description="store.gpuReason" />
                <el-alert v-else-if="store.loadError" type="error" :closable="false" show-icon
                    title="沉陷场加载失败" :description="store.loadError" />

                <div class="sp-group sp-playback" :class="{ off: !store.enabled }">
                    <div class="sp-group-head">
                        <span>阶段动画</span>
                        <b>{{ store.playing ? '播放中' : '已暂停' }}</b>
                    </div>
                    <div class="sp-play-row">
                        <el-button size="small" type="primary" plain data-testid="settlement-play-btn"
                            :disabled="!store.enabled || store.stages.length < 2"
                            @click="store.togglePlayback()">
                            {{ store.playing ? '暂停' : '播放 0/3/6/12 月' }}
                        </el-button>
                        <div class="sp-speed">
                            <span>速度</span>
                            <el-slider :model-value="speed" :min="0.25" :max="4" :step="0.25"
                                :show-tooltip="false" :disabled="!store.enabled"
                                @update:model-value="onSpeed" />
                            <b>{{ speed.toFixed(2) }}×</b>
                        </div>
                    </div>
                    <div class="sp-actions">
                        <el-button size="small" data-testid="settlement-export-frames" :loading="exportingFrames"
                            :disabled="!store.enabled || store.stages.length < 2" @click="exportStageFrames">
                            导出 0/3/6/12 月帧序列
                        </el-button>
                    </div>
                    <small class="sp-hint">
                        只在沉陷对比开启时可用；关闭沉陷或切版本立即停止。画面持续标注“模拟数据 · 非实测”。
                    </small>
                </div>

                <div class="sp-group" :class="{ off: !store.enabled }">
                    <div class="sp-group-head">
                        <span>阶段</span>
                        <b>{{ store.stageLabel || '—' }}</b>
                    </div>
                    <el-radio-group :model-value="store.stageIndex" size="small" class="sp-stage"
                        @update:model-value="onStage">
                        <el-radio-button v-for="stage in store.stages" :key="stage.index"
                            :value="stage.index">{{ stageShort(stage) }}</el-radio-button>
                    </el-radio-group>
                    <div class="sp-kv">
                        <span>阶段最大 |dz|</span>
                        <b data-testid="settlement-stage-max">{{ store.stageMaxSubsidenceM.toFixed(3) }} m</b>
                    </div>
                    <div class="sp-kv">
                        <span>曲线当前层</span>
                        <el-select v-if="store.availableLayers.length > 1" :model-value="store.layerCode"
                            size="small" class="sp-layer-select" data-testid="settlement-layer-select"
                            @update:model-value="(value: string) => store.setLayer(value)">
                            <el-option v-for="layer in store.availableLayers" :key="layer"
                                :label="layer" :value="layer" />
                        </el-select>
                        <b v-else data-testid="settlement-layer-value">{{ store.layerCode }}</b>
                    </div>
                    <div class="sp-kv">
                        <span>基线对比</span>
                        <el-switch :model-value="store.baselineCompare" size="small"
                            :disabled="!store.enabled" @change="store.setBaselineCompare(Boolean($event))" />
                    </div>
                    <small class="sp-hint">
                        基线开关只把位移与着色 uniform 置零，几何、机位与阶段选择都保持不变。
                    </small>
                </div>

                <div class="sp-group" :class="{ off: !store.enabled }">
                    <div class="sp-group-head">
                        <span>显示</span>
                        <b>{{ store.exaggeration }}× 夸大</b>
                    </div>
                    <el-slider :model-value="store.exaggeration" :min="1" :max="30" :step="1"
                        :disabled="!store.enabled" show-stops @update:model-value="onExaggeration" />
                    <div class="sp-color">
                        <span>着色</span>
                        <el-radio-group :model-value="store.colorMode" size="small"
                            :disabled="!store.enabled" @update:model-value="store.setColorMode($event)">
                            <el-radio-button value="dz">|dz| 真实米</el-radio-button>
                            <el-radio-button value="magnitude">合位移</el-radio-button>
                            <el-radio-button value="original">地层原色</el-radio-button>
                        </el-radio-group>
                    </div>
                    <div class="sp-ramp">
                        <i></i>
                        <div><span>0</span><span>{{ store.stageMaxSubsidenceM.toFixed(3) }} m</span></div>
                    </div>
                    <small class="sp-hint">
                        色带与读数按真实米归一化；竖向 {{ verticalScale }}× 仅作用于场景显示。
                    </small>
                </div>

                <div class="sp-kv-list">
                    <div class="sp-kv"><span>对象 / 顶点</span><b>{{ store.activeField?.layerCount ?? 0 }} / {{ fmt(store.activeField?.vertexCount ?? 0) }}</b></div>
                    <div class="sp-kv"><span>绑定层 / 顶点</span><b>{{ store.boundLayers }} / {{ fmt(store.boundVertices) }}</b></div>
                    <div class="sp-kv"><span>最终最大 |dz|</span><b>{{ store.maxSubsidenceM.toFixed(3) }} m</b></div>
                    <div class="sp-kv"><span>数据哈希</span><b class="mono">{{ shortHash(store.dataSha256) }}</b></div>
                    <div class="sp-kv"><span>几何基准</span><b>基线网格（拾取/剖切）</b></div>
                </div>

                <el-alert v-if="store.enabled && store.boundLayers === 0" type="warning" :closable="false"
                    show-icon title="尚未绑定到地层"
                    :description="store.bindIssues.length ? store.bindIssues.map((i: SettlementBindIssue) => `${i.label}：${i.detail}`).join('；') : '请先加载 8 个正式地层对象。'" />
                <el-alert v-else-if="store.bindIssues.length" type="warning" :closable="false" show-icon
                    title="部分对象未绑定" :description="store.bindIssues.map((i: SettlementBindIssue) => `${i.label}：${i.detail}`).join('；')" />

                <div class="sp-group" :class="{ off: !store.enabled }">
                    <div class="sp-group-head">
                        <span>沉陷曲线</span>
                        <b>{{ lineLengthM.toFixed(1) }} m · {{ store.layerCode }}</b>
                    </div>
                    <small class="sp-hint">
                        开启后按有效 A/B（无编辑即 B—B′）自动按当前层采样；曲线按场哈希/线/层/期缓存，
                        当前期优先、空闲预取其余三期。曲线在底部结果区显示，沿线悬停与三维共用 s。
                    </small>
                    <div class="sp-actions">
                        <el-button size="small" type="primary" plain :loading="store.profileLoading"
                            :disabled="!store.enabled || lineLengthM <= 0" @click="sampleProfile">
                            沿当前勘探线采样
                        </el-button>
                        <el-button v-if="store.profile" size="small" text @click="store.clearProfile()">清除曲线</el-button>
                    </div>
                    <el-alert v-if="store.profileError" type="error" :closable="false" show-icon
                        title="曲线采样失败" :description="store.profileError" />
                    <div class="sp-cache-brief" data-testid="settlement-profile-cache">
                        <span>四期缓存 {{ store.profileCacheInfo.entries }} 条 · 命中 {{ store.profileCacheInfo.hits }}
                            · 预取 {{ store.profileCacheInfo.prefetchRequests }}</span>
                        <span v-if="store.profileLoading">本期采样中…</span>
                        <span v-else-if="!store.profile">当前线/层/期暂无匹配曲线</span>
                    </div>
                    <div v-if="store.profile" class="sp-profile-brief">
                        <div class="sp-kv"><span>当前层</span><b>{{ store.profile.layer }}</b></div>
                        <div class="sp-kv"><span>下沉方向</span><b>{{ store.profile.directionLabel }}</b></div>
                        <div class="sp-kv"><span>阶段</span><b>{{ store.profile.stageLabel }}</b></div>
                        <div class="sp-kv"><span>里程范围</span><b>0 ~ {{ store.profile.lengthM.toFixed(1) }} m</b></div>
                        <div class="sp-kv"><span>沿线最小 dz</span><b>{{ store.profile.minDzM.toFixed(3) }} m</b></div>
                        <div class="sp-kv"><span>来源</span><b class="sp-source">{{ store.profile.source }}</b></div>
                    </div>
                </div>

                <p class="sp-declaration">{{ store.declaration }}</p>
            </template>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 沉陷对比右侧面板（P4）。
 *
 * 入口状态、阶段、夸大、着色、基线与剖面采样都从 `settlementStore` 读写；
 * 三维侧只在 store.enabled 时把 Java float32 位移场挂到 GPU，退出即释放。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { storeToRefs } from 'pinia'
import { useSceneStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'
import { useSettlementStore, type SettlementColorMode, type SettlementBindIssue } from '@/stores/settlementStore'
import { useAnimationStore } from '@/stores/animationStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import { DEFAULT_ANIMATION } from '@/api/visualPreferences'
import type { SettlementStageInfo } from '@/api/settlement'

const store = useSettlementStore()
const animationStore = useAnimationStore()
const exportingFrames = ref(false)
async function exportStageFrames() {
    if (exportingFrames.value) return
    exportingFrames.value = true
    try {
        const result = await animationStore.exportFrames({ mode: 'settlement' }) as any
        if (result?.supported) ElMessage.success(`已导出 ${result.frameCount} 帧阶段 PNG + manifest`)
        else ElMessage.warning(result?.error || '当前无法导出阶段帧序列')
    } catch (err) {
        ElMessage.error(err instanceof Error ? err.message : String(err))
    } finally {
        exportingFrames.value = false
    }
}
const sectionStore = useSectionStore()
const visualPreferences = useVisualPreferencesStore()
const speed = computed(() => visualPreferences.preferences.animation?.speed ?? DEFAULT_ANIMATION.speed)
const { verticalScale } = storeToRefs(useSceneStore())

const contextVersion = computed(() => store.context?.versionId ?? '—')
const stateText = computed(() => {
    if (store.capability === 'ready') return store.enabled ? '运行中' : '可用'
    if (store.capability === 'loading') return '检测中'
    if (store.capability === 'missing') return '未登记'
    if (store.capability === 'error') return '失败'
    return '待检测'
})
const stateTone = computed(() => {
    const tones: Record<string, string> = {
        ready: 'ok', loading: 'wait', missing: 'idle', error: 'bad', unknown: 'idle',
    }
    return tones[String(store.capability)] ?? 'idle'
})
const missingCopy = computed(() => store.capabilityError
    || '需要管理员把生成工具产出的 manifest/data/npz 登记到当前版本（POST /settlement-fields），'
    + '浏览器不会回退到静态沉陷目录。')
const enableHint = computed(() => {
    if (store.gpuState === 'unsupported') return '设备不支持浮点纹理，入口已禁用'
    if (!store.canEnable) return '沉陷场未就绪'
    return store.enabled ? '同机位切换阶段/基线，退出时恢复材质' : '启用后按阶段切换位移场'
})
const lineLengthM = computed(() => {
    const line = sectionStore.line
    return Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y)
})

function stageShort(stage: SettlementStageInfo) {
    return stage.months === 0 ? '0 月' : `${stage.months} 月`
}

function fmt(value: number) {
    return new Intl.NumberFormat('en').format(value || 0)
}

function shortHash(hash: string) {
    return hash ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : '—'
}

function retry() {
    void store.refreshCapability()
}

function toggleEnabled(value: boolean) {
    if (value) store.enable()
    else store.disable()
}

function onSpeed(value: number | number[]) {
    const next = Number(Array.isArray(value) ? value[0] : value)
    if (!Number.isFinite(next)) return
    visualPreferences.updateAnimation({ speed: Math.min(4, Math.max(0.25, Math.round(next * 100) / 100)) })
}

function onStage(value: number | string | boolean | undefined) {
    store.setStage(Number(value))
}

function onExaggeration(value: number | number[]) {
    store.setExaggeration(Array.isArray(value) ? value[0] : value)
}

function sampleProfile() {
    const line = sectionStore.line
    void store.requestProfile({ a: { x: line.a.x, y: line.a.y }, b: { x: line.b.x, y: line.b.y } })
}

watch(() => store.enabled, (on) => { if (on && !store.context) void store.refreshCapability() })

onMounted(() => {
    if (store.capability === 'unknown') void store.refreshCapability()
})
</script>

<style scoped>
.settlement-panel { height: 100%; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; }
.sp-head { padding: 12px 14px 10px; border-bottom: 1px solid #1e3149; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.sp-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.sp-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.sp-state { display: inline-flex; align-items: center; gap: 5px; font-size: 9px; color: #8fa6bd; white-space: nowrap; }
.sp-state i { width: 6px; height: 6px; border-radius: 50%; background: #55708c; }
.sp-state.ok i { background: #60d5a2; box-shadow: 0 0 7px rgba(96, 213, 162, .6); }
.sp-state.wait i { background: #f4c46b; }
.sp-state.bad i { background: #ff8d7a; }
.sp-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 11px; }
.sp-loading { padding-top: 6px; }
.sp-watermark { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sp-watermark > span { color: #7c93ab; font-size: 9px; }
.sp-field { display: flex; flex-direction: column; gap: 4px; font-size: 10px; color: #7c93ab; }
.sp-toggle { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 10px; border: 1px solid #304760; background: #111d2e; }
.sp-toggle-main { display: flex; flex-direction: column; gap: 3px; }
.sp-toggle-main b { font-size: 12px; }
.sp-toggle-main small { font-size: 9px; color: #6f8aa6; }
.sp-group { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid #1e3149; background: #0f1a2a; }
.sp-group.off { opacity: .55; }
.sp-group-head { display: flex; align-items: baseline; justify-content: space-between; }
.sp-group-head span { font: 9px Bahnschrift, sans-serif; letter-spacing: .12em; color: #7c93ab; }
.sp-group-head b { font-size: 11px; color: #cfe0ef; font-weight: 500; }
.sp-stage { width: 100%; }
.sp-stage :deep(.el-radio-button) { flex: 1; }
.sp-stage :deep(.el-radio-button__inner) { width: 100%; padding: 5px 4px; font-size: 10px; }
.sp-kv { display: flex; justify-content: space-between; gap: 10px; font-size: 10px; }
.sp-kv span { color: #7c93ab; }
.sp-kv b { color: #cfe0ef; font-weight: 500; text-align: right; }
.sp-kv b.mono { font-family: Consolas, monospace; font-size: 9px; }
.sp-kv b.sp-source { max-width: 190px; white-space: normal; color: #f4c46b; font-size: 9px; }
.sp-hint { color: #6f8aa6; font-size: 9px; line-height: 1.55; }
.sp-color { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10px; color: #7c93ab; }
.sp-ramp { display: flex; flex-direction: column; gap: 3px; }
.sp-ramp i { display: block; height: 8px; border-radius: 2px; background: linear-gradient(90deg, hsl(223, 72%, 30%), hsl(60, 72%, 46%), hsl(20, 72%, 55%)); }
.sp-ramp > div { display: flex; justify-content: space-between; font-size: 9px; color: #7c93ab; }
.sp-kv-list { display: flex; flex-direction: column; border-top: 1px solid #1e3149; }
.sp-kv-list .sp-kv { padding: 6px 1px; border-bottom: 1px dashed #1e3149; }
.sp-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sp-profile-brief { display: flex; flex-direction: column; gap: 4px; padding: 8px; border-left: 2px solid #f4c46b; background: #111d2e; }
.sp-cache-brief { display: flex; flex-direction: column; gap: 2px; padding: 5px 7px; border-top: 1px dashed #1e3149; color: #6f8aa6; font-size: 8.5px; line-height: 1.5; }
.sp-cache-brief span:last-child { color: #f4c46b; }
.sp-layer-select { width: 96px; }
.sp-declaration { margin: 0; padding: 8px 10px; border-left: 2px solid #6b5a38; color: #b9a887; font-size: 9.5px; line-height: 1.6; }
.settlement-panel :deep(.el-alert) { padding: 6px 9px; }
.settlement-panel :deep(.el-alert__title) { font-size: 11px; }
.settlement-panel :deep(.el-alert__description) { font-size: 9.5px; line-height: 1.55; margin: 3px 0 0; }
.settlement-panel :deep(.el-slider) { padding: 0 4px; }
.settlement-panel :deep(.el-radio-button__inner) { background: #111d2e; border-color: #304760; color: #a9bed4; }
.settlement-panel :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) { background: rgba(87, 222, 244, .16); border-color: #57def4; color: #e8f0fa; box-shadow: -1px 0 0 0 #57def4; }

.sp-play-row { display: flex; align-items: center; gap: 10px; margin-top: 8px; }
.sp-play-row .el-button { flex: none; }
.sp-speed { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.sp-speed > span { color: #7c93ab; font-size: 9px; flex: none; }
.sp-speed :deep(.el-slider) { flex: 1; min-width: 0; }
.sp-speed b { width: 42px; text-align: right; color: #57def4; font: 10px Bahnschrift, sans-serif; flex: none; }
</style>
