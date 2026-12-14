<template>
    <el-dialog v-model="visible" class="workspace-settings" width="780px" top="7vh"
        :close-on-click-modal="false" append-to-body destroy-on-close @open="onOpen" @close="onClose">
        <template #header>
            <div class="ws-head">
                <div>
                    <span class="ws-kicker">WORKSPACE SETTINGS</span>
                    <h2>工作台设置</h2>
                </div>
                <div class="ws-head-meta">
                    <span v-if="store.loading">读取中…</span>
                    <span v-else>revision {{ store.revision }}</span>
                    <i v-if="store.hasUnsavedChanges" class="ws-dirty">未保存</i>
                </div>
            </div>
        </template>

        <div class="ws-body">
            <nav class="ws-nav" aria-label="设置分组">
                <button v-for="item in GROUPS" :key="item.id" type="button"
                    :class="{ on: activeGroup === item.id, reserved: item.reserved }"
                    @click="activeGroup = item.id">
                    <el-icon><component :is="item.icon" /></el-icon>
                    <span>{{ item.label }}</span>
                    <small v-if="item.reserved">预留</small>
                </button>
                <div class="ws-nav-note">
                    设置按「用户 + 版本」保存；切换账号或模型版本后各自恢复。
                </div>
            </nav>

            <section class="ws-content">
                <el-alert v-if="store.conflict" class="ws-alert" type="warning" :closable="false" show-icon
                    title="设置已在其他窗口更新">
                    <template #default>
                        当前草稿基于旧 revision，保存会被拒绝。请重新加载后再次修改。
                        <el-button size="small" class="ws-reload" :loading="store.loading" @click="reload">
                            重新加载
                        </el-button>
                    </template>
                </el-alert>
                <el-alert v-else-if="store.error" class="ws-alert" type="error" :closable="false" show-icon
                    :title="store.error" />

                <!-- ============ 显示与场景（第一版） ============ -->
                <template v-if="activeGroup === 'display'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>显示倍率</b>
                            <span>仅影响场景显示，不参与任何几何/分析计算</span>
                        </div>
                        <div class="ws-row">
                            <label>Z 轴缩放倍数</label>
                            <div class="ws-control ws-zscale">
                                <el-slider :model-value="store.preferences.displayZScale" :min="1" :max="200"
                                    :step="1" :show-tooltip="false" @update:model-value="onZScale" />
                                <el-input-number :model-value="store.preferences.displayZScale" :min="1" :max="200"
                                    :step="1" size="small" controls-position="right" @change="onZScale" />
                            </div>
                        </div>
                        <p class="ws-hint">当前场景竖向倍率 {{ sceneStore.verticalScale }}×；正式包基准通常为 20×。</p>
                    </div>

                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>悬停标签</b>
                            <span>鼠标停在对象上时显示的提示</span>
                        </div>
                        <div class="ws-row">
                            <label>显示悬停标签</label>
                            <el-switch :model-value="store.preferences.hoverLabel.enabled"
                                @update:model-value="onHoverEnabled" />
                        </div>
                        <div class="ws-row">
                            <label>标签内容</label>
                            <el-select :model-value="store.preferences.hoverLabel.content" size="small"
                                popper-class="ws-dark-popper"
                                :disabled="!store.preferences.hoverLabel.enabled" @update:model-value="onHoverContent">
                                <el-option label="仅对象名称" value="name" />
                                <el-option label="名称 + 对象类型" value="nameType" />
                                <el-option label="名称 + 类型 + 高程" value="nameTypeElevation" />
                            </el-select>
                        </div>
                    </div>
                </template>

                <template v-else-if="activeGroup === 'scene'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>背景</b>
                            <span>关闭后保留颜色，再次开启直接恢复</span>
                        </div>
                        <div class="ws-row">
                            <label>绘制场景背景</label>
                            <el-switch :model-value="store.preferences.background.enabled"
                                @update:model-value="onBackgroundEnabled" />
                        </div>
                        <div class="ws-row">
                            <label>背景色</label>
                            <div class="ws-control">
                                <el-color-picker :model-value="store.preferences.background.color"
                                    :predefine="PRESET_COLORS" @change="onBackgroundColor" />
                                <code>{{ store.preferences.background.color }}</code>
                            </div>
                        </div>
                    </div>

                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>参照网格</b>
                            <span>地面网格只提供尺度与方向参照</span>
                        </div>
                        <div class="ws-row">
                            <label>显示地面网格</label>
                            <el-switch :model-value="store.preferences.grid.enabled"
                                @update:model-value="onGridEnabled" />
                        </div>
                    </div>
                </template>

                <template v-else-if="activeGroup === 'representation' || activeGroup === 'featureAngle'">
                    <p v-if="activeGroup === 'featureAngle'" class="ws-hint">
                        特征角默认 30°。选择 Feature Edges 或 Surface With Edges，可按相邻面夹角筛选边线。
                    </p>
                    <div class="ws-section-head"><b>显示 / Representation</b><span>类别默认与对象覆盖</span></div>
                    <StyleEditor dialog />
                    <div class="ws-section">
                        <div class="ws-section-head"><b>一键加载</b>
                            <el-button link size="small" @click="store.setRepresentation({})">重置全部显示及组合</el-button>
                        </div>
                        <QuickLoadOptions />
                    </div>
                </template>
                <div v-else class="ws-section ws-reserved">
                    <div class="ws-section-head">
                        <b>{{ activeGroupDef?.label }}</b>
                        <span>此功能尚未开放</span>
                    </div>
                    <p class="ws-hint">{{ activeGroupDef?.description }}</p>
                    <div class="ws-placeholder">
                        <el-icon><component :is="activeGroupDef?.icon" /></el-icon>
                        <span>数据结构：<code>preferences.{{ activeGroup }}</code>（JSON 对象，随个人配置一起保存）</span>
                    </div>
                </div>
            </section>
        </div>

        <template #footer>
            <div class="ws-footer">
                <span class="ws-footer-note">
                    {{ store.updatedAt ? `上次保存 ${formatTime(store.updatedAt)}` : '尚未保存过（使用默认值）' }}
                </span>
                <el-button :disabled="store.saving || store.loading" @click="reload">重新加载</el-button>
                <el-button :disabled="store.saving" @click="cancel">取消</el-button>
                <el-button type="primary" :loading="store.saving" :disabled="!store.hasUnsavedChanges"
                    @click="save">保存</el-button>
            </div>
        </template>
    </el-dialog>
</template>

<script setup lang="ts">
/**
 * 统一设置与检查器共享个人草稿。关闭只撤销本次对话框内的预览。
 */
import { computed, ref, watch } from 'vue'
import StyleEditor from './StyleEditor.vue'
import QuickLoadOptions from './QuickLoadOptions.vue'
import { ElMessage } from 'element-plus'
import { useSceneStore } from '@/stores'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import type { HoverLabelContent } from '@/api/visualPreferences'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>()

const store = useVisualPreferencesStore()
const sceneStore = useSceneStore()

const visible = computed({
    get: () => props.modelValue,
    set: (value: boolean) => emit('update:modelValue', value),
})

interface SettingsGroup {
    id: 'display' | 'scene' | 'representation' | 'scalarColoring' | 'opacityMapping' | 'featureAngle'
    label: string
    icon: string
    reserved?: boolean
    description?: string
}

const GROUPS: SettingsGroup[] = [
    { id: 'display', label: '显示与标签', icon: 'View' },
    { id: 'scene', label: '背景与网格', icon: 'Monitor' },
    {
        id: 'representation', label: '显示 / 表示方式', icon: 'Box',
        description: '点/线/面、阴影与线框等对象表示方式；结构位于 preferences.representation。',
    },
    {
        id: 'scalarColoring', label: '标量着色', icon: 'Brush', reserved: true,
        description: '按属性/标量场着色与色带；结构位于 preferences.scalarColoring。',
    },
    {
        id: 'opacityMapping', label: '透明度映射', icon: 'Odometer', reserved: true,
        description: '按数值区间映射对象透明度；结构位于 preferences.opacityMapping。',
    },
    {
        id: 'featureAngle', label: '特征角', icon: 'Aim',
        description: '控制锐边/平滑法线的特征角阈值；结构位于 preferences.featureAngle。',
    },
]

const activeGroup = ref<SettingsGroup['id']>('display')
const activeGroupDef = computed(() => GROUPS.find(item => item.id === activeGroup.value))
const PRESET_COLORS = ['#070c15', '#0d1726', '#101512', '#1b2430', '#f4f7fb']

let before = ''
// 版本或项目切换时，旧对话框的预览不得回写到新上下文。
watch(() => store.loading, loading => {
    if (loading) before = ''
    else if (visible.value) before = JSON.stringify(store.preferences)
})
function onOpen() {
    before = JSON.stringify(store.preferences)
    // 已按当前上下文加载过则不会重复请求；失败时也允许查看默认值。
    if (!store.loading) void store.loadForContext()
}

function onClose() {
    // 关闭时放弃未保存的预览，避免界面与已保存值悄悄不一致。
    if (store.hasUnsavedChanges && before) store.update(JSON.parse(before))
}

function onZScale(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    store.update({ displayZScale: Math.min(200, Math.max(1, Math.round(value))) })
}

function onHoverEnabled(value: string | number | boolean) {
    store.update({ hoverLabel: { ...store.preferences.hoverLabel, enabled: Boolean(value) } })
}

function onHoverContent(value: string) {
    if (value !== 'name' && value !== 'nameType' && value !== 'nameTypeElevation') return
    store.update({ hoverLabel: { ...store.preferences.hoverLabel, content: value as HoverLabelContent } })
}

function onBackgroundEnabled(value: string | number | boolean) {
    store.update({ background: { ...store.preferences.background, enabled: Boolean(value) } })
}

function onBackgroundColor(value: string | null) {
    if (!value || !/^#[0-9a-fA-F]{6}$/.test(value)) return
    store.update({ background: { ...store.preferences.background, color: value.toLowerCase() } })
}

function onGridEnabled(value: string | number | boolean) {
    store.update({ grid: { enabled: Boolean(value) } })
}

async function save() {
    const ok = await store.save()
    if (ok) { before = JSON.stringify(store.preferences); ElMessage.success('设置已保存到当前版本') }
    else if (!store.conflict && store.error) ElMessage.error(store.error)
}

async function reload() {
    await store.reload()
    before = JSON.stringify(store.preferences)
    if (!store.error) ElMessage.success('已重新加载当前版本的设置')
}

function cancel() {
    visible.value = false
}

function formatTime(value: string) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}
</script>

<style>
/* 对话框传送到 body，独立声明暗色变量。 */
.el-dialog.workspace-settings {
    --el-dialog-bg-color:#0d1726;
    --el-fill-color-blank:#14253a;
    --el-text-color-regular:#b7cbe2;
    --el-border-color:#304963;
    --el-color-primary:#26bfd8;
    background:#0d1726;
    border:1px solid #23405c;
}
.workspace-settings .ws-footer .el-button--primary,
.inspector-panel .style-editor footer .el-button--primary { background:#126781; border-color:#3388a5; color:#effaff }
</style>
<style scoped>
.workspace-settings {
    --ws-border: #1e3149;
    --ws-panel: #0d1726;
    --ws-panel-2: #111d2e;
    --ws-accent: #57def4;
    --ws-text: #e8f0fa;
    --ws-text-2: #a9bed4;
}

:deep(.el-dialog) {
    background: #0a111d;
    border: 1px solid #1e3149;
    border-radius: 6px;
    box-shadow: 0 24px 80px rgba(0, 0, 0, .55);
}

:deep(.el-dialog__header) {
    margin: 0;
    padding: 14px 18px;
    border-bottom: 1px solid #1e3149;
    background: #0d1726;
}

:deep(.el-dialog__body) { padding: 0; }
:deep(.el-dialog__footer) { padding: 10px 16px; border-top: 1px solid #1e3149; background: #0d1726; }
:deep(.el-dialog__headerbtn .el-dialog__close) { color: #8fa6bd; }
:deep(.el-dialog__headerbtn:hover .el-dialog__close) { color: #e8f0fa; }

.ws-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.ws-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.ws-head h2 { margin-top: 3px; font-size: 16px; font-weight: 600; color: #e8f0fa; }
.ws-head-meta { display: flex; align-items: center; gap: 8px; color: #6f8aa6; font: 10px Bahnschrift, sans-serif; }
.ws-dirty { font-style: normal; color: #f4c46b; border: 1px solid #6b5a38; border-radius: 8px; padding: 1px 6px; }

.ws-body { display: grid; grid-template-columns: 190px minmax(0, 1fr); min-height: 380px; max-height: 66vh; }
.ws-nav { display: flex; flex-direction: column; gap: 4px; padding: 12px 10px; border-right: 1px solid #1e3149; background: #0a111d; }
.ws-nav button {
    display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 8px;
    padding: 8px 9px; border: 1px solid transparent; border-radius: 4px; background: transparent;
    color: #8fa6bd; font-size: 11px; text-align: left; cursor: pointer;
}
.ws-nav button:hover { color: #e8f0fa; background: #111d2e; }
.ws-nav button.on { color: #57def4; background: rgba(87, 222, 244, .1); border-color: rgba(87, 222, 244, .35); }
.ws-nav button.reserved { color: #6f8aa6; }
.ws-nav button small { font-size: 8px; color: #f4c46b; border: 1px solid #6b5a38; border-radius: 8px; padding: 0 4px; }
.ws-nav-note { margin-top: auto; padding: 10px 6px; color: #55708c; font-size: 9px; line-height: 1.6; border-top: 1px dashed #1e3149; }

.ws-content { min-height: 0; overflow: auto; padding: 14px 18px; background: #0d1726; }
.ws-alert { margin-bottom: 12px; }
.ws-reload { margin-top: 8px; }
.ws-section { padding: 12px 14px; margin-bottom: 12px; border: 1px solid #1e3149; border-radius: 4px; background: #0f1a2a; }
.ws-section-head { display: flex; align-items: baseline; gap: 10px; padding-bottom: 8px; border-bottom: 1px solid #16263a; }
.ws-section-head b { font-size: 12px; color: #e8f0fa; }
.ws-section-head span { color: #6f8aa6; font-size: 9px; }
.ws-row { display: grid; grid-template-columns: 150px minmax(0, 1fr); align-items: center; gap: 12px; padding: 10px 0 2px; }
.ws-row label { color: #a9bed4; font-size: 11px; }
.ws-control { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ws-zscale :deep(.el-slider) { flex: 1; }
.ws-control code { color: #57def4; font: 10px Consolas, monospace; }
.ws-hint { margin: 8px 0 0; color: #6f8aa6; font-size: 9.5px; line-height: 1.6; }
.ws-placeholder {
    display: flex; align-items: center; gap: 10px; margin-top: 12px; padding: 16px;
    border: 1px dashed #304760; color: #7c93ab; font-size: 10px;
}
.ws-placeholder code { color: #57def4; font-family: Consolas, monospace; }
.ws-reserved :deep(.el-icon) { color: #57def4; }
.ws-footer { display: flex; align-items: center; gap: 8px; }
.ws-footer-note { flex: 1; color: #6f8aa6; font-size: 9.5px; }
.ws-content :deep(.el-switch.is-checked .el-switch__core) { background-color: #2ec9e6; border-color: #2ec9e6; }
.ws-content :deep(.el-slider__bar) { background-color: #57def4; }
.ws-content :deep(.el-select), .ws-content :deep(.el-input-number) { width: 170px; }

/* Element Plus 表单控件统一到 V2 深色 */
.ws-content :deep(.el-input__wrapper),
.ws-content :deep(.el-select__wrapper) {
    background: #111d2e;
    box-shadow: 0 0 0 1px #304760 inset;
}
.ws-content :deep(.el-input__wrapper.is-focus),
.ws-content :deep(.el-select__wrapper.is-focused) {
    box-shadow: 0 0 0 1px #57def4 inset;
}
.ws-content :deep(.el-input__inner),
.ws-content :deep(.el-select__selected-item) { color: #e8f0fa; }
.ws-content :deep(.el-input-number__decrease),
.ws-content :deep(.el-input-number__increase) {
    background: #16263a;
    color: #a9bed4;
    border-color: #304760;
}
.ws-content :deep(.el-input-number__decrease:hover),
.ws-content :deep(.el-input-number__increase:hover) { color: #57def4; }
.ws-content :deep(.el-alert) { background: #111d2e; border: 1px solid #304760; }
.ws-content :deep(.el-alert__title) { color: #e8f0fa; font-size: 11px; }
.ws-content :deep(.el-alert__description) { color: #a9bed4; font-size: 10px; }
</style>

<style>
/* 下拉面板挂到 body，需非 scoped 样式统一深色 */
.ws-dark-popper.el-popper {
    background: #111d2e;
    border: 1px solid #304760;
}
.ws-dark-popper .el-popper__arrow::before {
    background: #111d2e;
    border-color: #304760;
}
.ws-dark-popper .el-select-dropdown__item { color: #a9bed4; }
.ws-dark-popper .el-select-dropdown__item.is-hovering { background: #16263a; color: #e8f0fa; }
.ws-dark-popper .el-select-dropdown__item.is-selected { color: #57def4; }
</style>
