<template>
    <el-dialog :model-value="modelValue" class="package-import-dialog" width="640px" top="8vh"
        :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy"
        append-to-body destroy-on-close @update:model-value="onVisibleChange" @closed="reset">
        <template #header>
            <div class="pi-head">
                <span class="pi-kicker">PACKAGE IMPORT</span>
                <h2>导入模型包</h2>
                <p>上传交付包 ZIP（包根含 catalog.json），通过现有导入接口创建 READY 版本。</p>
            </div>
        </template>

        <div class="pi-body">
            <el-alert v-if="error" class="pi-alert" type="error" :closable="false" show-icon
                :title="error.title">
                <template #default>
                    <div class="pi-error">
                        <p class="pi-error-message">{{ error.message }}</p>
                        <p v-if="error.code" class="pi-error-meta">
                            code: <code>{{ error.code }}</code>
                        </p>
                        <p v-if="error.traceId" class="pi-error-meta">
                            traceId: <code>{{ error.traceId }}</code>
                        </p>
                        <ul v-if="error.details.length" class="pi-error-details">
                            <li v-for="(item, index) in error.details" :key="index">
                                <template v-if="item.path || item.field || item.objectCode">
                                    {{ item.path || item.field || item.objectCode }}：
                                </template>
                                <template v-if="item.reason">{{ item.reason }}</template>
                                <template v-if="item.expected || item.actual">
                                    （期望 {{ item.expected ?? '—' }}，实际 {{ item.actual ?? '—' }}）
                                </template>
                            </li>
                        </ul>
                    </div>
                </template>
            </el-alert>

            <template v-if="phase !== 'success'">
                <div class="pi-field">
                    <label class="pi-label">模型包 ZIP <em>必选</em></label>
                    <input ref="zipInputRef" class="pi-file-input" type="file"
                        accept=".zip,application/zip" :disabled="busy" @change="onZipChange" />
                    <span v-if="zipFile" class="pi-file-meta">
                        已选：{{ zipFile.name }} · {{ formatSize(zipFile.size) }}
                    </span>
                    <span v-else class="pi-hint">选择单个 .zip 交付包（上限 10 GB / 500 文件）</span>
                </div>

                <div class="pi-field">
                    <label class="pi-label">钻孔快照 JSON <em>可选</em></label>
                    <input ref="snapshotInputRef" class="pi-file-input" type="file"
                        accept=".json,application/json" :disabled="busy" @change="onSnapshotChange" />
                    <span v-if="snapshotFile" class="pi-file-meta">
                        已选：{{ snapshotFile.name }} · {{ formatSize(snapshotFile.size) }}
                    </span>
                    <span v-else class="pi-hint">不传按无钻孔 READY 版本密封</span>
                </div>

                <div class="pi-field">
                    <label class="pi-label">版本标签 <em>可选</em></label>
                    <el-input v-model="label" maxlength="120" show-word-limit :disabled="busy"
                        placeholder="默认取 catalog.variant" />
                </div>

                <div class="pi-field pi-check">
                    <el-checkbox v-if="isAdmin" v-model="setActive" :disabled="busy">导入后设为活动版本</el-checkbox>
                    <span class="pi-hint">勾选后在导入校验成功后调用发布接口，使新版本成为项目活动版本。</span>
                </div>

                <div v-if="busy" class="pi-progress">
                    <div class="pi-progress-head">
                        <b>{{ phase === 'uploading' ? '正在上传模型包…' : `正在导入… ${progress}%` }}</b>
                        <span>{{ stageText }}</span>
                    </div>
                    <el-progress :percentage="phase === 'uploading' ? 0 : progress"
                        :indeterminate="phase === 'uploading'" :stroke-width="8" :show-text="false" />
                    <p class="pi-hint">大包上传与导入不设前端超时；导入中请保持弹窗打开。</p>
                </div>
            </template>

            <div v-else class="pi-success">
                <el-alert type="success" :closable="false" show-icon
                    :title="publishError ? '模型包已导入，但设为活动版本失败' : (setActive ? '模型包已导入并设为活动版本' : '模型包已导入')" />
                <div class="pi-summary">
                    <div><span>版本 ID</span><b>{{ result?.version?.id ?? '—' }}</b></div>
                    <div>
                        <span>版本号</span>
                        <b>{{ result?.version?.versionNo != null ? `v${result.version.versionNo}` : '—' }}</b>
                    </div>
                    <div><span>版本标签</span><b>{{ result?.version?.label || '未命名版本' }}</b></div>
                    <div><span>状态</span><b>{{ result?.version?.state ?? '—' }}</b></div>
                    <div>
                        <span>是否复用</span>
                        <b>{{ result?.reused ? '是（同内容版本已存在）' : '否' }}</b>
                    </div>
                </div>
                <div v-if="publishError" class="pi-publish-error">
                    <b>设为活动版本失败：</b>{{ publishError }}
                </div>
                <div v-if="warnings.length" class="pi-warnings">
                    <b>提示（{{ warnings.length }}）</b>
                    <ul>
                        <li v-for="(warning, index) in warnings" :key="index">{{ warning }}</li>
                    </ul>
                </div>
                <p class="pi-hint">
                    当前视图已切换到导入版本。钻孔资源（182 孔）、巷道/工作面与沉陷场不会自动登记，仍按现有脚本/流程处理。
                </p>
            </div>
        </div>

        <template #footer>
            <div class="pi-footer">
                <span class="pi-footer-note">{{ footerNote }}</span>
                <template v-if="phase !== 'success'">
                    <el-button :disabled="busy" @click="close">取消</el-button>
                    <el-button type="primary" :loading="busy" :disabled="!zipFile || busy" @click="submit">
                        开始导入
                    </el-button>
                </template>
                <el-button v-else type="primary" @click="close">完成</el-button>
            </div>
        </template>
    </el-dialog>
</template>

<script setup lang="ts">
import { isAdmin } from '@/api/javaClient'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ApiError, describeApiError, isAbortError } from '@/api/errors'
import {
    getJavaPackageImport,
    isJavaImportTerminal,
    startJavaPackageImport,
    type JavaErrorDetail,
    type JavaImportRunView,
} from '@/api/packageImport'
import { useWorkContextStore } from '@/stores/workContextStore'

/**
 * 手动导入模型包弹窗：调用现有 `POST /package-imports/async` 并轮询任务进度。
 * 成功后刷新项目/版本列表并切到新版本；勾选“设为活动版本”时先调用发布接口。
 * 只导入模型包，不自动登记钻孔资源、巷道/工作面或沉陷场。
 */
defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
    'update:modelValue': [value: boolean]
    imported: [versionId: string]
}>()

const context = useWorkContextStore()
const route = useRoute()
const router = useRouter()

type Phase = 'idle' | 'uploading' | 'importing' | 'success'

const zipInputRef = ref<HTMLInputElement | null>(null)
const snapshotInputRef = ref<HTMLInputElement | null>(null)
const zipFile = ref<File | null>(null)
const snapshotFile = ref<File | null>(null)
const label = ref('')
const setActive = ref(false)

const phase = ref<Phase>('idle')
const progress = ref(0)
const stage = ref('')
const result = ref<JavaImportRunView | null>(null)
const warnings = ref<string[]>([])
const publishError = ref<string | null>(null)
const error = ref<{
    title: string
    message: string
    code: string | null
    traceId: string | null
    details: JavaErrorDetail[]
} | null>(null)

const busy = computed(() => phase.value === 'uploading' || phase.value === 'importing')

const STAGE_LABELS: Record<string, string> = {
    QUEUED: '排队中',
    RUNNING: '执行中',
    VALIDATING: '校验包内容',
    VALIDATED: '校验完成',
    STORING: '写入对象存储',
    STORED: '对象已存储',
    REGISTERING: '登记版本',
    SUCCESS: '完成',
    FAILED: '失败',
    CANCELED: '已取消',
}

const stageText = computed(() => {
    const raw = stage.value || 'QUEUED'
    return STAGE_LABELS[raw] ? `${STAGE_LABELS[raw]}（${raw}）` : raw
})

const footerNote = computed(() => {
    if (phase.value === 'uploading') return '正在上传，请勿关闭弹窗'
    if (phase.value === 'importing') return '正在导入，请勿关闭弹窗'
    if (phase.value === 'success') return '导入完成'
    return '仅导入模型包版本，不自动登记附属资源'
})

function formatSize(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${bytes} B`
}

function onZipChange(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0] ?? null
    if (file && !file.name.toLowerCase().endsWith('.zip')) {
        ElMessage.warning('模型包必须是 .zip 文件')
        input.value = ''
        zipFile.value = null
        return
    }
    zipFile.value = file
    if (error.value) error.value = null
}

function onSnapshotChange(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0] ?? null
    if (file && !file.name.toLowerCase().endsWith('.json')) {
        ElMessage.warning('钻孔快照必须是 .json 文件')
        input.value = ''
        snapshotFile.value = null
        return
    }
    snapshotFile.value = file
}

function onVisibleChange(value: boolean) {
    if (!value && busy.value) return
    emit('update:modelValue', value)
}

function close() {
    if (busy.value) return
    emit('update:modelValue', false)
}

function reset() {
    zipFile.value = null
    snapshotFile.value = null
    label.value = ''
    setActive.value = false
    phase.value = 'idle'
    progress.value = 0
    stage.value = ''
    result.value = null
    warnings.value = []
    publishError.value = null
    error.value = null
    if (zipInputRef.value) zipInputRef.value.value = ''
    if (snapshotInputRef.value) snapshotInputRef.value.value = ''
}

function normalizeDetails(value: unknown): JavaErrorDetail[] {
    return Array.isArray(value) ? (value as JavaErrorDetail[]) : []
}

function actionErrorText(err: unknown): string {
    const value = (err && typeof err === 'object' ? err : {}) as {
        detail?: string | null
        message?: string
        code?: string | null
        traceId?: string | null
    }
    const parts = [value.detail || value.message || '操作失败']
    if (value.code) parts.push(`（${value.code}）`)
    if (value.traceId) parts.push(`traceId ${value.traceId}`)
    return parts.join(' ')
}

function setHttpError(err: unknown) {
    if (isAbortError(err)) {
        error.value = {
            title: '导入已取消',
            message: '请求被取消或上下文已切换，本次导入未完成。',
            code: null,
            traceId: null,
            details: [],
        }
        return
    }
    const apiError = err instanceof ApiError ? err : null
    const presentation = describeApiError(err)
    error.value = {
        title: presentation.title,
        message: apiError?.detail || presentation.message,
        code: apiError?.code ?? presentation.code,
        traceId: apiError?.traceId ?? presentation.traceId,
        details: normalizeDetails(apiError?.details),
    }
}

function detailSummary(item: JavaErrorDetail): string {
    if (item.reason === 'JOB_FAILED' && item.actual) return String(item.actual)
    const head = item.path || item.field || item.objectCode || ''
    const body = item.actual || item.reason || ''
    return [head, body].filter(Boolean).join('：')
}

function setRunFailure(run: JavaImportRunView) {
    const details = normalizeDetails(run.errors)
    const messages = details.map(detailSummary).filter(Boolean)
    error.value = {
        title: run.status === 'CANCELED' ? '导入已取消' : '导入失败',
        message: messages.join('；') || `导入任务状态：${run.status}`,
        code: details[0]?.reason || 'IMPORT_FAILED',
        traceId: run.traceId,
        details,
    }
}

function delay(ms: number) {
    return new Promise<void>(resolve => {
        window.setTimeout(resolve, ms)
    })
}

/** 切到导入的版本并同步 URL；复用当前版本时只刷新元数据 */
async function switchToImportedVersion(versionId: string) {
    const target = String(versionId)
    if (String(context.versionId ?? '') !== target) {
        await context.selectVersion(target)
    } else {
        await context.refreshMetadata()
    }
    if (context.routeProjectId !== 'local') {
        const current = Array.isArray(route.query.version) ? route.query.version[0] : route.query.version
        if (String(current ?? '') !== target) {
            await router.replace({ query: { ...route.query, version: target } })
        }
    }
}

async function submit() {
    if (busy.value) return
    if (!zipFile.value) {
        ElMessage.warning('请选择模型包 ZIP')
        return
    }
    if (!context.projectId) {
        error.value = {
            title: '缺少项目上下文',
            message: '当前不是 Java 项目工作台，无法导入模型包。',
            code: null,
            traceId: null,
            details: [],
        }
        return
    }
    error.value = null
    result.value = null
    warnings.value = []
    publishError.value = null
    progress.value = 0
    stage.value = 'QUEUED'
    phase.value = 'uploading'

    const projectId = context.projectId
    try {
        let run = await startJavaPackageImport(projectId, {
            archive: zipFile.value,
            boreholeSnapshot: snapshotFile.value,
            label: label.value,
        })
        phase.value = 'importing'
        progress.value = run.progress ?? 0
        stage.value = run.stage ?? 'QUEUED'

        while (!isJavaImportTerminal(run)) {
            await delay(700)
            run = await getJavaPackageImport(projectId, run.id)
            progress.value = run.progress ?? progress.value
            stage.value = run.stage ?? stage.value
        }

        if (run.status !== 'SUCCESS') {
            setRunFailure(run)
            phase.value = 'idle'
            return
        }
        const version = run.version
        if (!version || !version.id) {
            error.value = {
                title: '导入响应缺少版本信息',
                message: '导入任务已成功，但服务端未返回新版本信息，请刷新版本列表确认。',
                code: null,
                traceId: run.traceId,
                details: [],
            }
            phase.value = 'idle'
            return
        }

        result.value = run
        warnings.value = run.warnings ?? []

        if (setActive.value) {
            try {
                await context.activateVersion(String(version.id))
            } catch (err) {
                publishError.value = actionErrorText(err)
                try {
                    await context.refreshMetadata()
                } catch {
                    // 后续切换版本会重新加载元数据
                }
            }
        } else {
            await context.refreshMetadata()
        }
        await switchToImportedVersion(String(version.id))
        phase.value = 'success'
        emit('imported', String(version.id))
        if (publishError.value) {
            ElMessage.warning('模型包已导入，但设为活动版本失败')
        } else if (setActive.value) {
            ElMessage.success('模型包已导入并设为活动版本')
        } else {
            ElMessage.success('模型包已导入')
        }
    } catch (err) {
        phase.value = 'idle'
        setHttpError(err)
    }
}
</script>

<style>
/* 弹窗传送到 body，使用与工作台一致的深色主题。 */
.el-dialog.package-import-dialog {
    --el-dialog-bg-color: #0d1726;
    --el-fill-color-blank: #14253a;
    --el-text-color-regular: #b7cbe2;
    --el-border-color: #304963;
    --el-color-primary: #26bfd8;
    background: #0d1726;
    border: 1px solid #23405c;
    border-radius: 6px;
    box-shadow: 0 24px 80px rgba(0, 0, 0, .55);
}
.el-dialog.package-import-dialog .el-dialog__header {
    margin: 0;
    padding: 14px 18px;
    border-bottom: 1px solid #1e3149;
    background: #0d1726;
}
.el-dialog.package-import-dialog .el-dialog__body { padding: 0; }
.el-dialog.package-import-dialog .el-dialog__footer {
    padding: 10px 16px;
    border-top: 1px solid #1e3149;
    background: #0d1726;
}
.el-dialog.package-import-dialog .el-dialog__headerbtn .el-dialog__close { color: #8fa6bd; }
.el-dialog.package-import-dialog .el-dialog__headerbtn:hover .el-dialog__close { color: #e8f0fa; }

.package-import-dialog .pi-head { display: flex; flex-direction: column; gap: 3px; padding-right: 24px; }
.package-import-dialog .pi-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.package-import-dialog .pi-head h2 { font-size: 16px; font-weight: 600; color: #e8f0fa; }
.package-import-dialog .pi-head p { color: #6f8aa6; font-size: 10px; line-height: 1.5; }

.package-import-dialog .pi-body {
    padding: 14px 18px;
    background: #0d1726;
    max-height: 66vh;
    overflow: auto;
}
.package-import-dialog .pi-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 11px 13px;
    margin-bottom: 10px;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: #0f1a2a;
}
.package-import-dialog .pi-label { color: #cfe0ef; font-size: 11.5px; font-weight: 600; }
.package-import-dialog .pi-label em {
    font-style: normal;
    font-weight: 400;
    font-size: 9px;
    color: #6f8aa6;
    margin-left: 5px;
}
.package-import-dialog .pi-file-input {
    width: 100%;
    color: #a9bed4;
    font-size: 11px;
    color-scheme: dark;
}
.package-import-dialog .pi-file-input::file-selector-button {
    margin-right: 10px;
    padding: 4px 10px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: #111d2e;
    color: #cfe0ef;
    font-size: 10.5px;
    cursor: pointer;
}
.package-import-dialog .pi-file-input::file-selector-button:hover {
    border-color: #57def4;
    color: #57def4;
}
.package-import-dialog .pi-file-meta { color: #57def4; font-size: 10px; word-break: break-all; }
.package-import-dialog .pi-hint { color: #6f8aa6; font-size: 9.5px; line-height: 1.6; margin: 0; }
.package-import-dialog .pi-check { gap: 4px; }
.package-import-dialog .pi-check .el-checkbox { height: 22px; }
.package-import-dialog .pi-check .el-checkbox__label { color: #cfe0ef; font-size: 11.5px; }
.package-import-dialog .pi-check .el-checkbox__input.is-checked .el-checkbox__inner {
    background-color: #2ec9e6;
    border-color: #2ec9e6;
}

.package-import-dialog .pi-body .el-input__wrapper {
    background: #111d2e;
    box-shadow: 0 0 0 1px #304760 inset;
}
.package-import-dialog .pi-body .el-input__wrapper.is-focus { box-shadow: 0 0 0 1px #57def4 inset; }
.package-import-dialog .pi-body .el-input__inner { color: #e8f0fa; }
.package-import-dialog .pi-body .el-input__inner::placeholder { color: #55708c; }
.package-import-dialog .pi-body .el-input__count { color: #55708c; background: transparent; }

.package-import-dialog .pi-alert { margin-bottom: 12px; }
.package-import-dialog .pi-alert.el-alert { background: #111d2e; border: 1px solid #304760; }
.package-import-dialog .pi-alert .el-alert__title { color: #e8f0fa; font-size: 11px; }
.package-import-dialog .pi-error { display: flex; flex-direction: column; gap: 4px; }
.package-import-dialog .pi-error-message { color: #ffb4b4; font-size: 11px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.package-import-dialog .pi-error-meta { color: #a9bed4; font-size: 10px; }
.package-import-dialog .pi-error-meta code { color: #57def4; font-family: Consolas, monospace; }
.package-import-dialog .pi-error-details {
    margin: 2px 0 0;
    padding-left: 16px;
    color: #a9bed4;
    font-size: 10px;
    line-height: 1.6;
    max-height: 140px;
    overflow: auto;
}

.package-import-dialog .pi-progress {
    padding: 11px 13px;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: #0f1a2a;
}
.package-import-dialog .pi-progress-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 8px;
    color: #e8f0fa;
    font-size: 11px;
}
.package-import-dialog .pi-progress-head span { color: #7c93ab; font-size: 10px; }
.package-import-dialog .pi-progress .el-progress-bar__outer { background: #16263a; }
.package-import-dialog .pi-progress .el-progress-bar__inner { background: #57def4; }
.package-import-dialog .pi-progress .el-progress.is-indeterminate .el-progress-bar__inner { background: #57def4; }

.package-import-dialog .pi-success { display: flex; flex-direction: column; gap: 10px; }
.package-import-dialog .pi-success .el-alert { background: #111d2e; border: 1px solid #2c5a4a; }
.package-import-dialog .pi-success .el-alert__title { color: #c9f3dd; font-size: 11.5px; }
.package-import-dialog .pi-summary {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 14px;
    padding: 11px 13px;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: #0f1a2a;
}
.package-import-dialog .pi-summary > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}
.package-import-dialog .pi-summary span { color: #6f8aa6; font-size: 9px; }
.package-import-dialog .pi-summary b { color: #e8f0fa; font-size: 11px; font-weight: 500; word-break: break-all; }
.package-import-dialog .pi-publish-error {
    padding: 9px 11px;
    border: 1px solid #6b4a3a;
    border-radius: 4px;
    background: #1d1712;
    color: #f4c46b;
    font-size: 10.5px;
    line-height: 1.55;
    word-break: break-word;
}
.package-import-dialog .pi-warnings {
    padding: 10px 12px;
    border: 1px solid #1e3149;
    border-radius: 4px;
    background: #0f1a2a;
    color: #a9bed4;
    font-size: 10px;
    line-height: 1.6;
}
.package-import-dialog .pi-warnings b { color: #f4c46b; font-size: 10.5px; }
.package-import-dialog .pi-warnings ul { margin: 5px 0 0; padding-left: 16px; max-height: 150px; overflow: auto; }

.package-import-dialog .pi-footer { display: flex; align-items: center; gap: 8px; }
.package-import-dialog .pi-footer-note { flex: 1; color: #6f8aa6; font-size: 9.5px; }
.package-import-dialog .pi-footer .el-button--primary {
    background: #126781;
    border-color: #3388a5;
    color: #effaff;
}
.package-import-dialog .pi-footer .el-button--primary:hover {
    background: #1782a0;
    border-color: #57def4;
}

@media (max-width: 680px) {
    .el-dialog.package-import-dialog { width: calc(100vw - 24px) !important; margin-top: 4vh; }
    .package-import-dialog .pi-summary { grid-template-columns: minmax(0, 1fr); }
}
</style>
