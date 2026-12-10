<template>
    <section class="upload-panel" data-testid="modeling-upload-form">
        <header class="panel-head">
            <div>
                <span class="panel-index">01</span>
                <b>新建建模任务</b>
                <small>双表上传 · 服务端逐行校验</small>
            </div>
            <span class="contract-chip">{{ contractVersion }}</span>
        </header>

        <div class="panel-body">
            <div class="meta-grid">
                <div class="meta-field">
                    <span>项目</span>
                    <b>{{ projectName || '—' }}</b>
                    <small>project {{ projectId || '—' }}</small>
                </div>
                <div class="meta-field">
                    <span>CRS</span>
                    <b class="mono">{{ crsKey || '—' }}</b>
                    <small>项目值 · 只读</small>
                </div>
                <div class="meta-field">
                    <span>契约版本</span>
                    <b class="mono">{{ contractVersion }}</b>
                    <small>固定 · 旧方言拒绝</small>
                </div>
                <div class="meta-field">
                    <span>深度语义</span>
                    <b class="mono">{{ depthConvention }}</b>
                    <small>随契约 · 只读</small>
                </div>
                <label class="meta-field">
                    <span>版本标签（可选）</span>
                    <input v-model="label" type="text" maxlength="120" placeholder="例如：v8-候选"
                        data-testid="modeling-label" :disabled="disabled" />
                    <small>≤120 字，缺省“建模任务”</small>
                </label>
                <div class="meta-field">
                    <span>当前活动版本</span>
                    <b class="mono">{{ versionText || '—' }}</b>
                    <small>成功后登记新 READY 版本</small>
                </div>
            </div>

            <div class="drop-grid">
                <DualTableDropzone kind="location" :model-value="locationFile" :inspection="locationInspection"
                    :disabled="disabled" :uploading="submitting" :progress="uploadPercent"
                    @update:model-value="onLocation" @inspected="locationInspection = $event" />
                <DualTableDropzone kind="strata" :model-value="strataFile" :inspection="strataInspection"
                    :disabled="disabled" :uploading="submitting" :progress="uploadPercent"
                    @update:model-value="onStrata" @inspected="strataInspection = $event" />
            </div>

            <DualTableDropzone v-if="parameters.externalCorrections === 'on'" kind="support"
                :model-value="supportFile" :inspection="supportInspection" :disabled="disabled"
                :uploading="submitting" :progress="uploadPercent"
                @update:model-value="onSupport" @inspected="supportInspection = $event" />

            <ParameterPanel v-model="parameters" :disabled="disabled" />

            <div class="semantics">
                <el-icon><Warning /></el-icon>
                <div>
                    <b>深度语义 · {{ depthConvention }}：</b>
                    <code>top_depth</code> = 层顶埋深，<code>bottom_depth</code> = 层底埋深，
                    单位为米、自孔口累计。旧的 <code>bottom_thickness</code> / 中文表头方言需先转换；
                    系统不会根据“厚度 ≥ 深度”猜测方言。
                </div>
            </div>

            <div v-if="locate" class="locate-banner" data-testid="diagnostic-locate">
                <span>诊断定位：<b>{{ locate.file }}</b><template v-if="locate.row"> · 第 {{ locate.row }} 行</template></span>
                <button type="button" @click="$emit('clear-locate')">清除</button>
            </div>

            <div v-if="submitError" class="submit-error" data-testid="modeling-submit-error">
                <b>{{ submitError.title }}</b>
                <p>{{ submitError.detail || submitError.message }}</p>
                <small v-if="submitError.traceId">traceId {{ submitError.traceId }}</small>
                <small v-if="errorCount">已拒绝创建任务；具体行见右侧诊断明细（{{ errorCount }} 条）。</small>
            </div>

            <div v-if="submitting" class="upload-progress">
                <span>上传双表</span>
                <div class="bar"><i :style="{ width: `${uploadPercent}%` }"></i></div>
                <b>{{ uploadPercent }}%</b>
            </div>

            <footer class="form-foot">
                <p class="foot-note">
                    提交后先暂存并做表头/行级校验；失败不创建任务行，可修正表格后重新提交。
                    CSV 为 UTF-8；也可直接上传 .xlsx（内容由服务端解析）。单文件上限 64 MB，
                    不支持 .xls / .xlsm（宏）。
                </p>
                <button type="button" class="submit-button" :disabled="!canSubmit"
                    :title="submitDisabledReason" data-testid="modeling-submit" @click="submit">
                    <el-icon><Upload /></el-icon>
                    {{ submitting ? '正在提交…' : '提交建模' }}
                </button>
            </footer>
            <p v-if="!canSubmit && showValidation" class="block-reason" data-testid="submit-block-reason">
                {{ submitDisabledReason }}
            </p>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Upload, Warning } from '@element-plus/icons-vue'
import DualTableDropzone from './DualTableDropzone.vue'
import ParameterPanel from './ParameterPanel.vue'
import type { ModelingParameters, SubmitModelingInput } from '@/types/modeling'
import {
    MODELING_CONTRACT_VERSION,
    MODELING_DEFAULT_PARAMETERS,
    MODELING_DEPTH_CONVENTION,
} from '@/types/modeling'
import type { CsvInspection } from '@/utils/modelingCsv'
import { describeInspectionError } from '@/utils/modelingCsv'
import { validateModelingParameters } from '@/utils/modelingParameters'
import type { ApiErrorPresentation } from '@/api/errors'

/**
 * 新建建模任务表单。
 * 文件选择、表头预校验与参数编辑留在组件内；真正提交交给页面调用 store，
 * 便于“上传进度”和“后台任务进度”严格分开展示。
 */
const props = withDefaults(defineProps<{
    projectId: string
    projectName: string
    crsKey: string
    versionText: string
    disabled?: boolean
    submitting?: boolean
    uploadPercent?: number
    submitError?: ApiErrorPresentation | null
    errorCount?: number
    locate?: { file: string; row: number | null } | null
    initialParameters?: ModelingParameters | null
}>(), {
    disabled: false,
    submitting: false,
    uploadPercent: 0,
    submitError: null,
    errorCount: 0,
    locate: null,
    initialParameters: null,
})

const emit = defineEmits<{
    submit: [input: SubmitModelingInput]
    'clear-locate': []
}>()

const label = ref('')
const locationFile = ref<File | null>(null)
const strataFile = ref<File | null>(null)
const supportFile = ref<File | null>(null)
const locationInspection = ref<CsvInspection | null>(null)
const strataInspection = ref<CsvInspection | null>(null)
const supportInspection = ref<CsvInspection | null>(null)
const parameters = ref<ModelingParameters>({ ...(props.initialParameters ?? MODELING_DEFAULT_PARAMETERS) })
const showValidation = ref(false)

const contractVersion = MODELING_CONTRACT_VERSION
const depthConvention = MODELING_DEPTH_CONVENTION

const locationError = computed(() => {
    if (!locationFile.value) return '请选择钻孔位置表'
    if (!locationInspection.value) return '正在校验表头…'
    return describeInspectionError(locationInspection.value)
})
const strataError = computed(() => {
    if (!strataFile.value) return '请选择层段表'
    if (!strataInspection.value) return '正在校验表头…'
    return describeInspectionError(strataInspection.value)
})
const supportError = computed(() => {
    if (!supportFile.value || parameters.value.externalCorrections !== 'on') return null
    if (!supportInspection.value) return '正在校验表头…'
    return describeInspectionError(supportInspection.value)
})
const parameterErrors = computed(() => validateModelingParameters(parameters.value))

const canSubmit = computed(() =>
    !props.disabled
    && !props.submitting
    && !locationError.value
    && !strataError.value
    && !supportError.value
    && parameterErrors.value.length === 0)

const submitDisabledReason = computed(() => {
    if (props.disabled) return '当前账号或数据源不可提交'
    if (props.submitting) return '正在提交，请稍候'
    if (locationError.value) return `位置表：${locationError.value}`
    if (strataError.value) return `层段表：${strataError.value}`
    if (supportError.value) return `支持表：${supportError.value}`
    if (parameterErrors.value.length) return parameterErrors.value.map(item => item.message).join('；')
    return ''
})

// 关闭外部修正时清空支持表，避免“界面上看起来还上传了”的歧义
watch(() => parameters.value.externalCorrections, value => {
    if (value === 'off') {
        supportFile.value = null
        supportInspection.value = null
    }
})

function onLocation(file: File | null) {
    locationFile.value = file
    if (!file) locationInspection.value = null
}
function onStrata(file: File | null) {
    strataFile.value = file
    if (!file) strataInspection.value = null
}
function onSupport(file: File | null) {
    supportFile.value = file
    if (!file) supportInspection.value = null
}

function submit() {
    showValidation.value = true
    if (!canSubmit.value) return
    emit('submit', {
        locationFile: locationFile.value!,
        strataFile: strataFile.value!,
        supportFile: parameters.value.externalCorrections === 'on' ? supportFile.value : null,
        label: label.value.trim(),
        contractVersion,
        depthConvention,
        parameters: { ...parameters.value },
    })
}

/** 切项目时清空文件与临时错误，参数回到论文默认值。 */
function reset() {
    label.value = ''
    locationFile.value = null
    strataFile.value = null
    supportFile.value = null
    locationInspection.value = null
    strataInspection.value = null
    supportInspection.value = null
    parameters.value = { ...(props.initialParameters ?? MODELING_DEFAULT_PARAMETERS) }
    showValidation.value = false
}

defineExpose({ reset })
</script>

<style scoped>
.upload-panel {
    min-width: 0;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #111d2e;
}

.panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 10px 13px;
    border-bottom: 1px solid #1e3149;
}

.panel-head > div {
    display: flex;
    align-items: baseline;
    gap: 9px;
}

.panel-index {
    color: #57def4;
    font: 700 10px/1 Bahnschrift, sans-serif;
    letter-spacing: .1em;
}

.panel-head b {
    font-size: 12.5px;
    font-weight: 600;
    color: #e8f0fa;
}

.panel-head small {
    color: #55708c;
    font-size: 9.5px;
}

.contract-chip {
    flex: none;
    padding: 2px 6px;
    border: 1px solid rgba(87, 222, 244, .35);
    border-radius: 2px;
    color: #57def4;
    font: 600 9px/1.4 Bahnschrift, monospace;
    letter-spacing: .04em;
}

.panel-body {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 11px 13px 13px;
}

.meta-grid {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 7px;
}

.meta-field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    padding: 7px 8px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #0d1724;
}

.meta-field span {
    color: #7c93ab;
    font-size: 9px;
}

.meta-field b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #e8f0fa;
    font-size: 11px;
    font-weight: 500;
}

.meta-field small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #55708c;
    font-size: 8.5px;
}

.meta-field input {
    width: 100%;
    height: 22px;
    padding: 0 6px;
    border: 1px solid #304760;
    border-radius: 2px;
    background: #111d2e;
    color: #e8f0fa;
    font-size: 10px;
    outline: none;
}

.meta-field input:focus { border-color: #57def4; }

.mono {
    font-family: Bahnschrift, Consolas, monospace;
}

.drop-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.semantics {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 9px;
    border: 1px solid rgba(244, 196, 107, .28);
    border-radius: 3px;
    background: rgba(244, 196, 107, .05);
    color: #a9bed4;
    font-size: 9.5px;
    line-height: 1.65;
}

.semantics .el-icon {
    flex: none;
    margin-top: 1px;
    color: #f4c46b;
}

.semantics b { color: #f4c46b; }

.semantics code {
    color: #d7e6f5;
    font-family: Bahnschrift, Consolas, monospace;
}

.locate-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 9px;
    border: 1px solid rgba(87, 222, 244, .35);
    border-radius: 3px;
    background: rgba(87, 222, 244, .06);
    color: #a9bed4;
    font-size: 10px;
}

.locate-banner b { color: #57def4; }

.locate-banner button {
    border: 0;
    background: transparent;
    color: #57def4;
    font-size: 9.5px;
    cursor: pointer;
}

.submit-error {
    padding: 9px 10px;
    border: 1px solid rgba(255, 141, 150, .45);
    border-left: 3px solid #ff8d96;
    border-radius: 3px;
    background: rgba(255, 141, 150, .07);
}

.submit-error b {
    color: #ff8d96;
    font-size: 11px;
}

.submit-error p {
    margin: 3px 0 0;
    color: #a9bed4;
    font-size: 10px;
    line-height: 1.6;
    word-break: break-word;
}

.submit-error small {
    display: block;
    margin-top: 3px;
    color: #7c93ab;
    font-size: 9px;
    font-family: Bahnschrift, Consolas, monospace;
}

.upload-progress {
    display: flex;
    align-items: center;
    gap: 8px;
    color: #7c93ab;
    font-size: 9.5px;
}

.upload-progress .bar {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: #16263a;
    overflow: hidden;
}

.upload-progress .bar i {
    display: block;
    height: 100%;
    background: #57def4;
    transition: width .2s ease;
}

.upload-progress b {
    color: #57def4;
    font: 600 10px/1 Bahnschrift, sans-serif;
}

.form-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding-top: 9px;
    border-top: 1px solid #1e3149;
}

.foot-note {
    margin: 0;
    max-width: 70%;
    color: #55708c;
    font-size: 9px;
    line-height: 1.6;
}

.submit-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    height: 31px;
    padding: 0 15px;
    border: 1px solid transparent;
    border-radius: 3px;
    background: linear-gradient(90deg, #57def4, #43c9d8);
    color: #04121a;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
}

.submit-button:disabled {
    background: #16263a;
    border-color: #304760;
    color: #55708c;
    cursor: not-allowed;
}

.block-reason {
    margin: 0;
    color: #f4c46b;
    font-size: 9.5px;
}

@media (max-width: 1200px) {
    .meta-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 760px) {
    .meta-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .drop-grid { grid-template-columns: 1fr; }
    .form-foot { flex-direction: column; align-items: stretch; }
    .foot-note { max-width: none; }
}
</style>
