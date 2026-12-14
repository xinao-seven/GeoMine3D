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

                <!-- ============ P5-3a 标量着色 ============ -->
                <template v-else-if="activeGroup === 'scalarColoring'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>标量着色</b><span>轨迹：preferences.scalarColoring；对象覆盖优先于类别</span>
                        </div>
                        <div class="ws-row">
                            <label>作用目标</label>
                            <el-select :model-value="coloringTarget" size="small" popper-class="ws-dark-popper"
                                @update:model-value="onTarget">
                                <el-option label="地层 · 类别默认" value="" />
                                <el-option v-for="row in stratumTargets" :key="row.key"
                                    :label="`${row.code} · ${row.name}`" :value="row.key" />
                                <el-option v-if="combinedTarget" :label="'合并地层 · 八对象表面'"
                                    :value="combinedTarget.key" />
                            </el-select>
                        </div>
                        <div class="ws-row">
                            <label>着色属性</label>
                            <el-select :model-value="scalarRule.attribute" size="small" popper-class="ws-dark-popper"
                                @update:model-value="onScalarAttribute">
                                <el-option v-for="item in scalarAttributes" :key="item"
                                    :label="scalarAttributeLabels[item]" :value="item" />
                            </el-select>
                        </div>
                        <div class="ws-row">
                            <label>色带</label>
                            <div class="ws-control">
                                <span class="ws-ramp-preview" :style="{ background: scalarRampCss }"></span>
                                <el-select :model-value="scalarRule.ramp" size="small" popper-class="ws-dark-popper"
                                    :disabled="scalarRule.attribute === 'off'"
                                    @update:model-value="onScalarRamp">
                                    <el-option v-for="item in scalarRamps" :key="item"
                                        :label="scalarRampLabels[item]" :value="item" />
                                </el-select>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>数值范围</label>
                            <div class="ws-control">
                                <el-radio-group :model-value="scalarRule.rangeMode" size="small"
                                    :disabled="scalarRule.attribute === 'off'"
                                    @update:model-value="onScalarRangeMode">
                                    <el-radio-button value="auto">自动</el-radio-button>
                                    <el-radio-button value="locked">锁定</el-radio-button>
                                </el-radio-group>
                                <template v-if="scalarRule.rangeMode === 'locked'">
                                    <el-input-number :model-value="scalarRule.min" size="small" controls-position="right"
                                        :step="1" @change="(v: number | undefined) => onScalarNumber('min', v)" />
                                    <span class="ws-dash">–</span>
                                    <el-input-number :model-value="scalarRule.max" size="small" controls-position="right"
                                        :step="1" @change="(v: number | undefined) => onScalarNumber('max', v)" />
                                </template>
                                <code v-else>{{ autoRangeHint }}</code>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>分级</label>
                            <div class="ws-control">
                                <el-input-number :model-value="scalarRule.bins" :min="0" :max="16" :step="1"
                                    size="small" controls-position="right"
                                    :disabled="scalarRule.attribute === 'off'"
                                    @change="(v: number | undefined) => onScalarNumber('bins', v)" />
                                <small class="ws-inline-hint">0 = 连续色带；2–16 = 离散档位</small>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>单位</label>
                            <el-input :model-value="scalarRule.unit" size="small" maxlength="8"
                                style="width: 120px" :disabled="scalarRule.attribute === 'off'"
                                @update:model-value="onScalarUnit" />
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetScalarRule(coloringTarget || null)">
                                重置{{ coloringTarget ? '对象覆盖' : '类别默认' }}
                            </el-button>
                        </div>
                        <p class="ws-hint">
                            高程/埋深按顶点计算；层厚按对象包围盒高度换算为工程米；|dz| 使用沉陷场当前阶段逐对象最大位移。
                            沉陷对比开启时由 P4 色带接管，退出后自动恢复。
                        </p>
                    </div>
                </template>

                <!-- ============ P5-3a 透明度映射 ============ -->
                <template v-else-if="activeGroup === 'opacityMapping'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>透明度映射</b><span>一维传递函数 × 逐对象透明度</span>
                        </div>
                        <div class="ws-row">
                            <label>作用目标</label>
                            <el-select :model-value="coloringTarget" size="small" popper-class="ws-dark-popper"
                                @update:model-value="onTarget">
                                <el-option label="地层 · 类别默认" value="" />
                                <el-option v-for="row in stratumTargets" :key="row.key"
                                    :label="`${row.code} · ${row.name}`" :value="row.key" />
                                <el-option v-if="combinedTarget" :label="'合并地层 · 八对象表面'"
                                    :value="combinedTarget.key" />
                            </el-select>
                        </div>
                        <div class="ws-row">
                            <label>启用映射</label>
                            <el-switch :model-value="opacityRule.enabled"
                                @update:model-value="onOpacityEnabled" />
                        </div>
                        <div class="ws-row">
                            <label>映射属性</label>
                            <el-select :model-value="opacityRule.attribute" size="small" popper-class="ws-dark-popper"
                                :disabled="!opacityRule.enabled" @update:model-value="onOpacityAttribute">
                                <el-option v-for="item in opacityAttributes" :key="item"
                                    :label="scalarAttributeLabels[item]" :value="item" />
                            </el-select>
                        </div>
                        <div class="ws-row">
                            <label>映射区间 / m</label>
                            <div class="ws-control">
                                <el-input-number :model-value="opacityRule.min" size="small" controls-position="right"
                                    :step="1" :disabled="!opacityRule.enabled"
                                    @change="(v: number | undefined) => onOpacityNumber('min', v)" />
                                <span class="ws-dash">–</span>
                                <el-input-number :model-value="opacityRule.max" size="small" controls-position="right"
                                    :step="1" :disabled="!opacityRule.enabled"
                                    @change="(v: number | undefined) => onOpacityNumber('max', v)" />
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>低值透明度</label>
                            <div class="ws-control ws-opacity-slider">
                                <el-slider :model-value="Math.round(opacityRule.lowOpacity * 100)" :min="0" :max="100"
                                    :show-tooltip="false" :disabled="!opacityRule.enabled"
                                    @update:model-value="(v: number | number[]) => onOpacityNumber('lowOpacity', Number(v) / 100)" />
                                <b>{{ Math.round(opacityRule.lowOpacity * 100) }}%</b>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>高值透明度</label>
                            <div class="ws-control ws-opacity-slider">
                                <el-slider :model-value="Math.round(opacityRule.highOpacity * 100)" :min="0" :max="100"
                                    :show-tooltip="false" :disabled="!opacityRule.enabled"
                                    @update:model-value="(v: number | number[]) => onOpacityNumber('highOpacity', Number(v) / 100)" />
                                <b>{{ Math.round(opacityRule.highOpacity * 100) }}%</b>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>方向</label>
                            <el-radio-group :model-value="opacityRule.mode" size="small"
                                :disabled="!opacityRule.enabled" @update:model-value="onOpacityMode">
                                <el-radio-button value="linear">低值透明</el-radio-button>
                                <el-radio-button value="inverse">高值透明</el-radio-button>
                            </el-radio-group>
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetOpacityRule(coloringTarget || null)">
                                重置{{ coloringTarget ? '对象覆盖' : '类别默认' }}
                            </el-button>
                        </div>
                        <p class="ws-hint">
                            映射透明度与类别/对象不透明度相乘；半透明地层按相机距离重排，避免层序错乱。
                        </p>
                    </div>
                </template>

                <!-- ============ P5-3a 色带图例 ============ -->
                <template v-else-if="activeGroup === 'legend'">
                    <div class="ws-section">
                        <div class="ws-section-head"><b>色带图例</b><span>场景内右下角，避让右侧分析面板</span></div>
                        <div class="ws-row">
                            <label>显示标量色带</label>
                            <el-switch :model-value="legendSettings.enabled"
                                @update:model-value="onLegendEnabled" />
                        </div>
                        <div class="ws-row">
                            <label>位置</label>
                            <el-select :model-value="legendSettings.position" size="small" popper-class="ws-dark-popper"
                                @update:model-value="onLegendPosition">
                                <el-option label="右下角（默认）" value="bottom-right" />
                                <el-option label="左下角" value="bottom-left" />
                                <el-option label="右上角" value="top-right" />
                            </el-select>
                        </div>
                        <div class="ws-row">
                            <label>刻度小数位</label>
                            <el-input-number :model-value="legendSettings.decimals" :min="0" :max="4" :step="1"
                                size="small" controls-position="right" @change="onLegendDecimals" />
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetLegend()">重置图例</el-button>
                        </div>
                        <p class="ws-hint">
                            图例以 SVG 绘制渐变条、最小/最大刻度、单位与属性名；P6 白底出图可直接复用同一 SVG。
                        </p>
                    </div>
                </template>

                <!-- ============ P5-3a 三维标签 ============ -->
                <template v-else-if="activeGroup === 'labels'">
                    <div class="ws-section">
                        <div class="ws-section-head"><b>三维标签</b><span>钻孔名 / 地层名；按距离裁剪并限制数量</span></div>
                        <div class="ws-row">
                            <label>显示三维标签</label>
                            <el-switch :model-value="labelSettings.enabled"
                                @update:model-value="onLabelEnabled" />
                        </div>
                        <div class="ws-row">
                            <label>显示地层名</label>
                            <el-switch :model-value="labelSettings.showStratum"
                                :disabled="!labelSettings.enabled" @update:model-value="onLabelStratum" />
                        </div>
                        <div class="ws-row">
                            <label>显示钻孔名</label>
                            <el-switch :model-value="labelSettings.showBorehole"
                                :disabled="!labelSettings.enabled" @update:model-value="onLabelBorehole" />
                        </div>
                        <div class="ws-row">
                            <label>最大数量</label>
                            <div class="ws-control">
                                <el-input-number :model-value="labelSettings.maxCount" :min="1" :max="200" :step="1"
                                    size="small" controls-position="right" :disabled="!labelSettings.enabled"
                                    @change="(v: number | undefined) => onLabelNumber('maxCount', v)" />
                                <small class="ws-inline-hint">按相机距离从近到远取前 N 个</small>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>距离裁剪 / m</label>
                            <div class="ws-control">
                                <el-input-number :model-value="labelSettings.distanceM" :min="100" :max="100000"
                                    :step="500" size="small" controls-position="right"
                                    :disabled="!labelSettings.enabled"
                                    @change="(v: number | undefined) => onLabelNumber('distanceM', v)" />
                                <small class="ws-inline-hint">超过距离的标签不投影</small>
                            </div>
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetLabels()">重置标签</el-button>
                        </div>
                        <p class="ws-hint">
                            悬停信息卡始终按「显示与标签」中的悬停开关工作；此处控制场景中常驻的三维标签。
                        </p>
                    </div>
                </template>
                <!-- ============ P5-3b 视图与投影 ============ -->
                <template v-else-if="activeGroup === 'viewport'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>视图与投影</b><span>投影模式、比例尺/指北针/工程坐标轴与地面网格</span>
                        </div>
                        <div class="ws-row">
                            <label>投影方式</label>
                            <el-radio-group :model-value="viewportSettings.projection" size="small"
                                @update:model-value="onProjection">
                                <el-radio-button value="perspective">透视</el-radio-button>
                                <el-radio-button value="orthographic">正交</el-radio-button>
                            </el-radio-group>
                        </div>
                        <div class="ws-row">
                            <label>显示比例尺</label>
                            <el-switch :model-value="viewportSettings.scaleBar"
                                @update:model-value="onViewportFlag('scaleBar', $event)" />
                        </div>
                        <div class="ws-row">
                            <label>显示指北针</label>
                            <el-switch :model-value="viewportSettings.compass"
                                @update:model-value="onViewportFlag('compass', $event)" />
                        </div>
                        <div class="ws-row">
                            <label>显示工程坐标轴 / 刻度</label>
                            <el-switch :model-value="viewportSettings.axes"
                                @update:model-value="onViewportFlag('axes', $event)" />
                        </div>
                        <div class="ws-row">
                            <label>显示地面网格</label>
                            <el-switch :model-value="store.preferences.grid.enabled"
                                @update:model-value="onGridEnabled" />
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetViewport()">重置视图偏好</el-button>
                        </div>
                        <p class="ws-hint">
                            工程坐标映射：工程 X（东）→ Three X，工程 Y（北）→ Three −Z，工程 Z（高程）→ Three Y。
                            正交与透视切换保持目标点与目标平面可视范围一致；比例尺在正交下精确、透视下按目标平面换算。
                        </p>
                    </div>
                </template>

                <!-- ============ P5-3b 动画 ============ -->
                <template v-else-if="activeGroup === 'animation'">
                    <div class="ws-section">
                        <div class="ws-section-head">
                            <b>动画</b><span>沉陷阶段播放与剖面/剖切扫掠共用速度</span>
                        </div>
                        <div class="ws-row">
                            <label>动画速度</label>
                            <div class="ws-control ws-zscale">
                                <el-slider :model-value="animationSettings.speed" :min="0.25" :max="4"
                                    :step="0.25" :show-tooltip="false" @update:model-value="onAnimationSpeed" />
                                <el-input-number :model-value="animationSettings.speed" :min="0.25" :max="4"
                                    :step="0.25" size="small" controls-position="right" @change="onAnimationSpeed" />
                                <code>{{ animationSettings.speed.toFixed(2) }}×</code>
                            </div>
                        </div>
                        <div class="ws-row">
                            <label>预设视图动画</label>
                            <el-switch :model-value="animationSettings.viewTransition"
                                @update:model-value="onViewTransition" />
                        </div>
                        <div class="ws-actions">
                            <el-button link size="small" @click="store.resetAnimation()">重置动画偏好</el-button>
                        </div>
                        <p class="ws-hint">
                            沉陷阶段动画仅在沉陷对比开启时可用（0/3/6/12 月循环）；关闭工具或切换版本立即停止。
                            扫掠动画通过 requestAnimationFrame 节流推进剖切线/三轴剖切面，只更新相机/裁剪平面，不重建几何。
                        </p>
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
import { useResourceStore } from '@/stores/resourceStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import {
    DEFAULT_ANIMATION,
    DEFAULT_SCALAR_LEGEND,
    DEFAULT_SCENE_LABELS,
    DEFAULT_VIEWPORT,
    opacityAttributes,
    resolveOpacityRule,
    resolveScalarRule,
    scalarAttributeLabels,
    scalarAttributes,
    scalarAttributeUnits,
    scalarRampLabels,
    scalarRamps,
    type HoverLabelContent,
    type AnimationSettings,
    type OpacityRule,
    type ScalarAttribute,
    type ScalarRamp,
    type ScalarRule,
    type ViewportSettings,
} from '@/api/visualPreferences'
import { rampCss } from '@/three/colorRamps'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>()

const store = useVisualPreferencesStore()
const sceneStore = useSceneStore()
const resourceStore = useResourceStore()

const stratumTargets = computed(() => resourceStore.rows.stratum ?? [])
const combinedTarget = computed(() => resourceStore.combined)
/** '' 表示类别默认；否则是 stratum:L01 / stratum:@combined。 */
const coloringTarget = ref('')
const scalarRule = computed<ScalarRule>(() =>
    resolveScalarRule(store.preferences.scalarColoring, coloringTarget.value || undefined))
const opacityRule = computed<OpacityRule>(() =>
    resolveOpacityRule(store.preferences.opacityMapping, coloringTarget.value || undefined))
const labelSettings = computed(() => store.preferences.labels ?? DEFAULT_SCENE_LABELS)
const legendSettings = computed(() => store.preferences.scalarLegend ?? DEFAULT_SCALAR_LEGEND)
const viewportSettings = computed(() => store.preferences.viewport ?? DEFAULT_VIEWPORT)
const animationSettings = computed(() => store.preferences.animation ?? DEFAULT_ANIMATION)
const scalarRampCss = computed(() => rampCss(scalarRule.value.ramp, scalarRule.value.bins))
const autoRangeHint = computed(() => scalarRule.value.attribute === 'off'
    ? '纯色模式不显示色带'
    : `按当前已加载数据自动求范围（${scalarAttributeUnits[scalarRule.value.attribute] || scalarRule.value.unit || '—'}）`)

function onTarget(value: string) {
    coloringTarget.value = value || ''
}

function patchScalar(patch: Partial<ScalarRule>) {
    store.updateScalarRule(coloringTarget.value || null, patch)
}

function onScalarAttribute(value: string) {
    if (!scalarAttributes.includes(value as ScalarAttribute)) return
    const attribute = value as ScalarAttribute
    patchScalar({ attribute, unit: scalarAttributeUnits[attribute] })
}

function onScalarRamp(value: string) {
    if (!scalarRamps.includes(value as ScalarRamp)) return
    patchScalar({ ramp: value as ScalarRamp })
}

function onScalarRangeMode(value: string | number | boolean) {
    const mode = value === 'locked' ? 'locked' : 'auto'
    const patch: Partial<ScalarRule> = { rangeMode: mode }
    if (mode === 'locked' && scalarRule.value.max <= scalarRule.value.min) {
        patch.min = 0
        patch.max = 100
    }
    patchScalar(patch)
}

function onScalarNumber(field: 'min' | 'max' | 'bins', value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    if (field === 'bins') patchScalar({ bins: Math.min(16, Math.max(0, Math.round(value))) })
    else patchScalar({ [field]: value })
}

function onScalarUnit(value: string) {
    patchScalar({ unit: String(value ?? '').slice(0, 8) })
}

function patchOpacity(patch: Partial<OpacityRule>) {
    store.updateOpacityRule(coloringTarget.value || null, patch)
}

function onOpacityEnabled(value: string | number | boolean) {
    patchOpacity({ enabled: Boolean(value) })
}

function onOpacityAttribute(value: string) {
    if (!opacityAttributes.includes(value as OpacityRule['attribute'])) return
    patchOpacity({ attribute: value as OpacityRule['attribute'] })
}

function onOpacityNumber(field: 'min' | 'max' | 'lowOpacity' | 'highOpacity', value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    patchOpacity({ [field]: value })
}

function onOpacityMode(value: string | number | boolean) {
    patchOpacity({ mode: value === 'inverse' ? 'inverse' : 'linear' })
}

function onLegendEnabled(value: string | number | boolean) {
    store.updateLegend({ enabled: Boolean(value) })
}

function onLegendPosition(value: string) {
    if (value !== 'bottom-right' && value !== 'bottom-left' && value !== 'top-right') return
    store.updateLegend({ position: value })
}

function onLegendDecimals(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    store.updateLegend({ decimals: Math.min(4, Math.max(0, Math.round(value))) })
}

function onLabelEnabled(value: string | number | boolean) {
    store.updateLabels({ enabled: Boolean(value) })
}

function onLabelStratum(value: string | number | boolean) {
    store.updateLabels({ showStratum: Boolean(value) })
}

function onLabelBorehole(value: string | number | boolean) {
    store.updateLabels({ showBorehole: Boolean(value) })
}

function onLabelNumber(field: 'maxCount' | 'distanceM', value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    if (field === 'maxCount') store.updateLabels({ maxCount: Math.min(200, Math.max(1, Math.round(value))) })
    else store.updateLabels({ distanceM: value })
}

function onProjection(value: string | number | boolean) {
    store.updateViewport({ projection: value === 'orthographic' ? 'orthographic' : 'perspective' })
}

function onViewportFlag(field: 'scaleBar' | 'compass' | 'axes', value: string | number | boolean) {
    store.updateViewport({ [field]: Boolean(value) })
}

function onAnimationSpeed(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    store.updateAnimation({ speed: Math.min(4, Math.max(0.25, Math.round(value * 100) / 100)) })
}

function onViewTransition(value: string | number | boolean) {
    store.updateAnimation({ viewTransition: Boolean(value) })
}

const visible = computed({
    get: () => props.modelValue,
    set: (value: boolean) => emit('update:modelValue', value),
})

interface SettingsGroup {
    id: 'display' | 'scene' | 'representation' | 'scalarColoring' | 'opacityMapping' | 'legend' | 'labels' | 'featureAngle' | 'viewport' | 'animation'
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
        id: 'scalarColoring', label: '标量着色', icon: 'Brush',
        description: '按高程/层厚/|dz|/埋深着色，支持色带、自动或锁定范围与分级。',
    },
    {
        id: 'opacityMapping', label: '透明度映射', icon: 'Odometer',
        description: '按属性的一维透明度传递函数，与逐对象透明度相乘。',
    },
    {
        id: 'legend', label: '色带图例', icon: 'DataLine',
        description: '场景内标量条的位置、刻度与开关；P6 白底出图可复用同一 SVG。',
    },
    {
        id: 'labels', label: '三维标签', icon: 'PriceTag',
        description: '钻孔名 / 地层名的距离裁剪、最大数量与开关。',
    },
    {
        id: 'viewport', label: '视图与投影', icon: 'FullScreen',
        description: '透视/正交切换、比例尺、指北针、工程坐标轴刻度与地面网格。',
    },
    {
        id: 'animation', label: '动画', icon: 'VideoPlay',
        description: '沉陷阶段播放与剖面/剖切扫掠速度、预设视图过渡动画。',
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
    // 对象覆盖需要当前版本的 8 个地层键；目录已缓存时不会重发请求。
    void resourceStore.ensure('stratum')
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
    if (ok) {
        before = JSON.stringify(store.preferences)
        ElMessage.success('设置已保存到当前版本')
        // 业主 P5-3a 走查：保存成功后自动关闭；失败/冲突仍停留在弹窗并保留提示。
        visible.value = false
    } else if (!store.conflict && store.error) {
        ElMessage.error(store.error)
    }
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

/* P5-3a 标量着色 / 透明度 / 标签 */
.ws-ramp-preview {
    width: 84px;
    height: 10px;
    border: 1px solid #304760;
    border-radius: 2px;
    flex-shrink: 0;
}

.ws-dash { color: #6f8aa6; font-size: 11px; }
.ws-inline-hint { color: #6f8aa6; font-size: 9px; line-height: 1.4; }
.ws-opacity-slider :deep(.el-slider) { width: 180px; }
.ws-opacity-slider b { width: 38px; text-align: right; color: #57def4; font: 10px Bahnschrift, sans-serif; }
.ws-actions { display: flex; justify-content: flex-end; margin-top: 8px; }
.ws-content :deep(.el-radio-button__inner) {
    background: #111d2e;
    border-color: #304760;
    color: #a9bed4;
}
.ws-content :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) {
    background: #126781;
    border-color: #3388a5;
    color: #effaff;
    box-shadow: -1px 0 0 0 #3388a5;
}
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
