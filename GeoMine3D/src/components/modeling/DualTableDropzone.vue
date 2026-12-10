<template>
    <div class="dropzone" :class="{ 'is-filled': !!modelValue, 'is-invalid': !!errorText || !!localError, 'is-dragging': dragging, 'is-support': kind === 'support' }"
        :data-testid="`dropzone-${kind}`"
        @dragenter.prevent="dragging = true" @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false" @drop.prevent="onDrop">
        <div class="dz-head">
            <div class="dz-title">
                <b>{{ meta.title }}</b>
                <span v-if="kind !== 'support'" class="req">REQUIRED</span>
                <span v-else class="opt">OPTIONAL</span>
            </div>
            <div class="template-links">
                <button type="button" class="template-link" :data-testid="`template-${kind}-csv`"
                    @click.stop="downloadCsvTemplate">
                    CSV 模板
                </button>
                <a class="template-link" :data-testid="`template-${kind}-xlsx`"
                    :href="xlsxTemplateUrl" :download="meta.xlsxFileName" @click.stop>
                    XLSX 模板
                </a>
            </div>
        </div>
        <p class="dz-hint">{{ meta.hint }}</p>

        <div v-if="!modelValue" class="dz-empty" role="button" tabindex="0" :aria-disabled="disabled"
            @click="openPicker" @keydown.enter.prevent="openPicker" @keydown.space.prevent="openPicker">
            <el-icon class="dz-icon"><UploadFilled /></el-icon>
            <b>{{ disabled ? '当前不可上传' : '拖拽 CSV / XLSX 到此处，或点击选择' }}</b>
            <span>UTF-8 CSV 或 OOXML .xlsx · 表头 {{ meta.columns }}</span>
        </div>

        <div v-else class="file-card" :data-testid="`file-${kind}`">
            <div class="file-icon">{{ fileFormat === 'xlsx' ? 'XLSX' : 'CSV' }}</div>
            <div class="file-meta">
                <b :title="modelValue.name">{{ modelValue.name }}</b>
                <span>
                    {{ inspection?.rowCount !== null && inspection?.rowCount !== undefined ? `${inspection.rowCount} 行` : '行数待服务端统计' }}
                    · {{ formatBytes(modelValue.size) }}
                    <template v-if="inspection?.truncated"> · 仅预览前 4 MB</template>
                </span>
            </div>
            <button type="button" class="file-remove" title="移除文件" :disabled="disabled" @click="remove">✕</button>
        </div>

        <div v-if="uploading && progress !== null" class="dz-progress">
            <span>传输</span>
            <div class="bar"><i :style="{ width: `${Math.max(0, Math.min(100, progress))}%` }"></i></div>
            <b>{{ Math.round(progress) }}%</b>
        </div>

        <p v-if="errorText" class="dz-error" :data-testid="`inspection-error-${kind}`">{{ errorText }}</p>
        <p v-else-if="modelValue" class="dz-ok" :data-testid="`inspection-ok-${kind}`">
            {{ inspectionSummary }}
        </p>
        <p v-if="localError" class="dz-error" :data-testid="`local-error-${kind}`">{{ localError }}</p>

        <input ref="inputRef" class="hidden-input" type="file" :accept="acceptAttribute"
            :data-testid="`file-input-${kind}`" :disabled="disabled" @change="onPick" />
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { UploadFilled } from '@element-plus/icons-vue'
import {
    LOCATION_TEMPLATE,
    MODELING_ACCEPT_ATTRIBUTE,
    MODELING_FORMAT_UNSUPPORTED,
    STRATA_TEMPLATE,
    SUPPORT_TEMPLATE,
    describeInspectionError,
    describeInspectionSummary,
    downloadTextFile,
    formatBytes,
    inspectModelingFile,
    modelingFileFormat,
    modelingXlsxTemplateUrl,
    type CsvInspection,
    type ModelingFileFormat,
    type TableKind,
} from '@/utils/modelingCsv'

/**
 * 单表单文件上传卡：文件选择 + 拖拽 + 模板下载（CSV/XLSX）+ 预校验。
 * - CSV：前端只判断“列名/表头”，行级规则由 M01 在服务端执行（不伪造诊断）。
 * - XLSX：前端只校验扩展名与 64 MB 大小，内容解析与逐行诊断全部由服务端返回。
 */
const props = withDefaults(defineProps<{
    kind: TableKind
    modelValue: File | null
    inspection: CsvInspection | null
    disabled?: boolean
    uploading?: boolean
    progress?: number | null
}>(), {
    disabled: false,
    uploading: false,
    progress: null,
})

const emit = defineEmits<{
    'update:modelValue': [file: File | null]
    inspected: [inspection: CsvInspection | null]
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const dragging = ref(false)
const localError = ref('')

const META: Record<TableKind, {
    title: string; hint: string; columns: string; template: string; fileName: string; xlsxFileName: string
}> = {
    location: {
        title: '钻孔位置表',
        hint: 'x 东坐标、y 北坐标、z 孔口高程（m）；CGCS2000 高斯-克吕格 3 度带 37 带。',
        columns: 'borehole_id / x / y / z',
        template: LOCATION_TEMPLATE,
        fileName: 'location-template.csv',
        xlsxFileName: 'location-template.xlsx',
    },
    strata: {
        title: '层段表（长表）',
        hint: 'top_depth = 层顶埋深，bottom_depth = 层底埋深（自孔口向下，m）；不是“厚度”列。',
        columns: 'borehole_id / layer_name / top_depth / bottom_depth',
        template: STRATA_TEMPLATE,
        fileName: 'strata-template.csv',
        xlsxFileName: 'strata-template.xlsx',
    },
    support: {
        title: '外部修正支持表（可选）',
        hint: '地形/道路控制点，x / y / z；不提供时引擎使用镜像内置冻结资产。',
        columns: 'x / y / z',
        template: SUPPORT_TEMPLATE,
        fileName: 'support-template.csv',
        xlsxFileName: 'support-template.xlsx',
    },
}

const meta = computed(() => META[props.kind])
const fileFormat = computed<ModelingFileFormat | null>(
    () => (props.modelValue ? modelingFileFormat(props.modelValue.name) : null))
const inspectionSummary = computed(() => describeInspectionSummary(props.inspection))
const xlsxTemplateUrl = computed(() => modelingXlsxTemplateUrl(props.kind))
const acceptAttribute = MODELING_ACCEPT_ATTRIBUTE
const errorText = computed(() => {
    // 未选文件时是空态，不是错误；表头还在异步解析时也不提前报“缺少列”
    if (!props.modelValue || !props.inspection) return ''
    return describeInspectionError(props.inspection)
})

function openPicker() {
    if (props.disabled) return
    localError.value = ''
    inputRef.value?.click()
}

function onPick(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0] ?? null
    // 清空 value：再次选择同一文件时 change 仍会触发
    input.value = ''
    if (file) void accept(file)
}

function onDrop(event: DragEvent) {
    dragging.value = false
    if (props.disabled) return
    const file = event.dataTransfer?.files?.[0]
    if (file) void accept(file)
}

async function accept(file: File) {
    localError.value = ''
    if (!modelingFileFormat(file.name)) {
        // 格式不支持属于前端本地拦截：不改变已选文件，也不进入表头/内容校验。
        localError.value = MODELING_FORMAT_UNSUPPORTED
        return
    }
    const inspection = await inspectModelingFile(file, props.kind)
    emit('update:modelValue', file)
    emit('inspected', inspection)
}

function remove() {
    if (props.disabled) return
    localError.value = ''
    emit('update:modelValue', null)
    emit('inspected', null)
}

function downloadCsvTemplate() {
    downloadTextFile(meta.value.fileName, meta.value.template)
}
</script>

<style scoped>
.dropzone {
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
    padding: 10px 11px 11px;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #0d1724;
}

.dropzone.is-filled {
    border-color: rgba(96, 213, 162, .32);
}

.dropzone.is-invalid {
    border-color: rgba(255, 141, 150, .55);
}

.dropzone.is-dragging {
    border-color: #57def4;
    background: rgba(87, 222, 244, .07);
}

.dz-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.dz-title {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
}

.dz-title b {
    font-size: 11.5px;
    font-weight: 600;
    color: #d7e6f5;
}

.req,
.opt {
    padding: 1px 4px;
    border-radius: 2px;
    font: 700 8px/1.4 Bahnschrift, sans-serif;
    letter-spacing: .08em;
}

.req {
    color: #f4c46b;
    border: 1px solid rgba(244, 196, 107, .4);
}

.opt {
    color: #7c93ab;
    border: 1px solid #304760;
}

.template-links {
    display: flex;
    align-items: center;
    gap: 9px;
    flex: none;
}

.template-link {
    flex: none;
    padding: 0;
    border: 0;
    background: transparent;
    color: #57def4;
    font-size: 10px;
    cursor: pointer;
    text-decoration: none;
}

.template-link:hover { text-decoration: underline; }

.dz-hint {
    margin: 0;
    color: #7c93ab;
    font-size: 10px;
    line-height: 1.65;
}

.dz-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 15px 10px;
    border: 1px dashed #304760;
    border-radius: 3px;
    color: #7c93ab;
    text-align: center;
    cursor: pointer;
}

.dz-empty:focus-visible {
    outline: 1px solid #57def4;
    outline-offset: 2px;
}

.dz-empty b {
    color: #d7e6f5;
    font-size: 11px;
    font-weight: 500;
}

.dz-empty span {
    font-size: 9.5px;
    color: #55708c;
}

.dz-icon {
    font-size: 20px;
    color: #57def4;
    opacity: .75;
}

.file-card {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 8px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: #111d2e;
}

.file-icon {
    flex: none;
    width: 34px;
    height: 26px;
    display: grid;
    place-items: center;
    border: 1px solid rgba(87, 222, 244, .35);
    border-radius: 3px;
    color: #57def4;
    font: 700 8px/1 Bahnschrift, sans-serif;
    letter-spacing: .06em;
}

.file-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
}

.file-meta b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    font-weight: 500;
    color: #e8f0fa;
}

.file-meta span {
    color: #7c93ab;
    font-size: 9.5px;
}

.file-remove {
    flex: none;
    width: 22px;
    height: 22px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #7c93ab;
    font-size: 10px;
    cursor: pointer;
}

.file-remove:hover { border-color: #ff8d96; color: #ff8d96; }

.dz-progress {
    display: flex;
    align-items: center;
    gap: 7px;
    color: #7c93ab;
    font-size: 9px;
}

.dz-progress .bar {
    flex: 1;
    height: 3px;
    border-radius: 2px;
    background: #16263a;
    overflow: hidden;
}

.dz-progress .bar i {
    display: block;
    height: 100%;
    background: #57def4;
    transition: width .2s ease;
}

.dz-progress b {
    color: #a9bed4;
    font: 600 9px/1 Bahnschrift, sans-serif;
}

.dz-error {
    margin: 0;
    color: #ff8d96;
    font-size: 10px;
    line-height: 1.55;
}

.dz-ok {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #60d5a2;
    font-size: 9.5px;
}

.hidden-input {
    display: none;
}
</style>
