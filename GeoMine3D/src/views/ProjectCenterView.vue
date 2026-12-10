<template>
    <main class="project-center">
        <div class="terrain-lines" aria-hidden="true"></div>
        <header class="project-header">
            <div class="brand-lockup">
                <div class="brand-mark"><span></span><span></span><span></span></div>
                <div>
                    <p class="eyebrow">GEOLOGICAL MODELING SYSTEM</p>
                    <h1>GeoMine <em>Studio</em></h1>
                </div>
            </div>
            <div class="header-actions">
                <div class="service-state" :class="{ offline: !online && !javaOnline }">
                    <i></i>{{ online || javaOnline ? '数据服务已连接' : '本地工作模式' }}
                </div>
                <button class="primary-action ghost-action" type="button" @click="openImportDialog">
                    <el-icon>
                        <FolderOpened />
                    </el-icon> 导入交付包
                </button>
                <button class="primary-action ghost-action" type="button" @click="modelingDialogVisible = true">
                    <el-icon>
                        <Upload />
                    </el-icon> 上传钻孔建模
                </button>
                <button class="primary-action" type="button" @click="dialogVisible = true">
                    <el-icon>
                        <Plus />
                    </el-icon> 新建矿区项目
                </button>
            </div>
        </header>

        <section class="hero-copy">
            <p class="section-index">01 / PROJECTS</p>
            <h2>从矿区数据<br><span>进入地下空间。</span></h2>
            <p class="hero-description">组织地层模型、钻孔与工作面，在统一的三维工作台中完成查看、剖切、测量和分析。</p>
        </section>

        <div class="source-filter" role="group" aria-label="按数据源筛选项目">
            <button v-for="item in SOURCE_FILTERS" :key="item.key" type="button" class="source-chip"
                :class="{ on: sourceFilter === item.key }" :data-testid="`source-filter-${item.key}`"
                @click="sourceFilter = item.key">
                {{ item.label }}
                <b>{{ sourceCount(item.key) }}</b>
            </button>
            <span class="source-note">
                JAVA 走正式项目/版本接口；PYTHON 为首版 FastAPI 项目；FIXTURE 为本机演示。
            </span>
        </div>

        <section class="project-grid" v-loading="loading">
            <button v-if="sourceFilter !== 'java'" class="project-card local-card" type="button" @click="openProject('local')">
                <div class="card-topline"><span>LOCAL WORKSPACE</span><el-icon>
                        <Right />
                    </el-icon></div>
                <div class="local-orbit" aria-hidden="true"><i></i><i></i><i></i></div>
                <div class="card-content">
                    <h3>本地演示工作区</h3>
                    <p>仅用于拖放电脑中的 GLB；server 静态模型与钻孔请打开 DATABASE 项目。</p>
                </div>
                <div class="card-meta"><span>LOCAL</span><span>READY</span></div>
            </button>

            <!-- Java 项目：版本、任务状态与总览/建模/工作台三个入口（U04 §3 项目中心改造） -->
            <article v-for="item in filteredJavaCards" :key="`java-${item.project.id}`" class="project-card java-card"
                :data-testid="`java-project-${item.project.id}`" tabindex="0" role="button"
                @click="openJavaWorkspace(item)" @keydown.enter.self.prevent="openJavaWorkspace(item)">
                <div class="card-topline">
                    <span class="java-source">JAVA</span>
                    <span class="card-state">
                        <StatusChip v-if="item.task" :status="item.task.status" />
                        <el-icon v-else><Right /></el-icon>
                    </span>
                </div>
                <div class="strata-preview java-preview" aria-hidden="true">
                    <span v-for="n in 5" :key="n"></span>
                </div>
                <div class="card-content">
                    <h3>{{ item.project.name }}</h3>
                    <p>{{ item.project.description || 'Java 项目；版本与任务由 M03 接口提供。' }}</p>
                    <div class="java-version-row">
                        <span class="version-pill" :class="{ 'is-missing': !item.version }"
                            :data-testid="`java-version-${item.project.id}`">
                            {{ javaVersionText(item) }}
                        </span>
                        <span v-if="item.task" class="task-hint">
                            任务 #{{ item.task.id }} · {{ taskStageText(item.task) }}
                        </span>
                    </div>
                </div>
                <div class="java-actions" @click.stop>
                    <button type="button" :disabled="!item.version" :title="item.version ? '进入总览' : '暂无 READY 版本'"
                        :data-testid="`java-overview-${item.project.id}`" @click="openJavaOverview(item)">
                        总览
                    </button>
                    <button type="button" class="is-primary" :data-testid="`java-modeling-${item.project.id}`"
                        @click="openJavaModeling(item)">
                        建模任务
                    </button>
                    <button type="button" :disabled="!item.version" :title="item.version ? '进入工作台' : '暂无 READY 版本'"
                        :data-testid="`java-workspace-${item.project.id}`" @click="openJavaWorkspace(item)">
                        工作台
                    </button>
                </div>
                <div class="card-meta">
                    <span>{{ formatJavaDate(item.project.updatedAt) }}</span>
                    <span>{{ item.project.crsKey || 'JAVA' }}</span>
                </div>
            </article>

            <div v-if="sourceFilter !== 'python' && javaLoading && !javaCards.length" class="java-placeholder">
                正在读取 Java 项目与版本…
            </div>
            <div v-else-if="sourceFilter !== 'python' && javaError" class="java-placeholder is-error">
                <b>Java 数据服务不可用</b>
                <span>{{ javaError.title }}：{{ javaError.detail || javaError.message }}</span>
                <button type="button" @click="loadJavaProjects">重试</button>
            </div>
            <div v-else-if="sourceFilter === 'java' && !javaCards.length" class="java-placeholder">
                Java 数据服务没有可展示的项目。
            </div>

            <button v-for="(project, index) in pythonProjects" v-show="sourceFilter !== 'java'" :key="project.id"
                class="project-card" type="button" :style="{ '--delay': `${index * 70}ms` }"
                @click="openProject(project.id)">
                <div class="card-topline"><span>{{ project.coordinate_system }}</span>
                    <span class="card-state">
                        <span v-if="jobStateOf(project.id) === 'pending'" class="build-chip building">排队中</span>
                        <span v-else-if="jobStateOf(project.id) === 'running'" class="build-chip building">
                            <i class="pulse"></i>建模中
                        </span>
                        <span v-else-if="jobStateOf(project.id) === 'failed'" class="build-chip failed">建模失败</span>
                        <el-icon v-else>
                            <Right />
                        </el-icon>
                    </span>
                </div>
                <div class="strata-preview" aria-hidden="true">
                    <span v-for="n in 5" :key="n"></span>
                </div>
                <div class="card-content">
                    <h3>{{ project.name }}</h3>
                    <p v-if="activeJobOf(project.id)">{{ activeJobOf(project.id)!.message || '建模进行中…' }}</p>
                    <p v-else>{{ project.description || '尚未填写项目说明。' }}</p>
                    <div v-if="activeJobOf(project.id)" class="build-progress">
                        <el-progress :percentage="jobPercent(project.id)" :stroke-width="6" :show-text="false"
                            color="#e8b25f" />
                        <span class="build-progress-meta">
                            <b>{{ jobPercent(project.id) }}%</b>
                            <span>{{ activeJobOf(project.id)!.stage || '排队中' }}</span>
                            <span v-if="(activeJobOf(project.id)!.attempts || 0) > 1" class="build-progress-retry">
                                第 {{ activeJobOf(project.id)!.attempts }} 次尝试
                            </span>
                        </span>
                    </div>
                </div>
                <div class="card-meta"><span>{{ formatDate(project.updated_at) }}</span><span>PYTHON · DATABASE</span></div>
            </button>
        </section>

        <footer class="project-footer">
            <span>GEOMINE / WORKSPACE EDITION</span>
            <span>{{ projects.length + javaCards.length + 1 }} 个可用工作区</span>
        </footer>

        <el-dialog v-model="dialogVisible" title="建立矿区项目" width="480px" class="project-dialog">
            <el-form label-position="top">
                <el-form-item label="项目名称"><el-input v-model="form.name" placeholder="例如：北翼采区三维地质模型" /></el-form-item>
                <el-form-item label="项目说明"><el-input v-model="form.description" type="textarea"
                        :rows="3" /></el-form-item>
                <el-form-item label="坐标参考系"><el-input v-model="form.coordinate_system"
                        placeholder="例如 EPSG:2421" /></el-form-item>
            </el-form>
            <template #footer>
                <el-button @click="dialogVisible = false">取消</el-button>
                <el-button type="primary" :loading="creating" @click="createProject">创建并进入</el-button>
            </template>
        </el-dialog>

        <el-dialog v-model="modelingDialogVisible" title="上传钻孔数据建模" width="540px" class="project-dialog">
            <el-form label-position="top">
                <el-form-item label="项目名称"><el-input v-model="modelingForm.name"
                        placeholder="例如：西翼三盘区钻孔地质模型" /></el-form-item>
                <el-form-item label="项目说明"><el-input v-model="modelingForm.description" type="textarea"
                        :rows="2" placeholder="可选；留空将自动生成说明" /></el-form-item>
                <el-form-item label="分层汇总表(14层汇总长表)">
                    <el-upload drag :auto-upload="false" :limit="1" accept=".xlsx"
                        :on-change="(file: any) => onModelingFile('strata', file)"
                        :on-remove="() => (modelingForm.strata = null)">
                        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
                        <div class="el-upload__text">拖拽或<em>点击选择</em> .xlsx 文件</div>
                        <template #tip>
                            <div class="el-upload__tip">表头：钻孔名称 / 地层名称 / 深度 / 厚度（深度=层顶、厚度列=层底）</div>
                        </template>
                    </el-upload>
                </el-form-item>
                <el-form-item label="钻孔位置表">
                    <el-upload drag :auto-upload="false" :limit="1" accept=".xlsx"
                        :on-change="(file: any) => onModelingFile('location', file)"
                        :on-remove="() => (modelingForm.location = null)">
                        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
                        <div class="el-upload__text">拖拽或<em>点击选择</em> .xlsx 文件</div>
                        <template #tip>
                            <div class="el-upload__tip">表头：name(钻孔名称) / x / y / z（Gauss-Kruger 坐标与孔口高程）</div>
                        </template>
                    </el-upload>
                </el-form-item>
            </el-form>
            <p class="modeling-note">上传后将创建独立项目，并在后台自动完成界面插值、三维建模与交付包生成（约 1 分钟）。</p>
            <template #footer>
                <el-button @click="modelingDialogVisible = false">取消</el-button>
                <el-button type="primary" :loading="creating" @click="createModelingProject">创建并开始建模</el-button>
            </template>
        </el-dialog>

        <el-dialog v-model="importDialogVisible" title="从交付包导入项目" width="560px" class="project-dialog"
            @closed="resetImportState">
            <el-form label-position="top">
                <el-form-item label="交付包文件夹">
                    <button class="package-picker" type="button" @click="folderInputRef?.click()">
                        <el-icon class="el-icon--upload">
                            <FolderOpened />
                        </el-icon>
                        <span v-if="!pickedFiles.length">点击选择算法导出的交付包文件夹（根目录含 catalog.json）</span>
                        <span v-else>重新选择文件夹（将替换当前选择）</span>
                    </button>
                    <!-- 原生 webkitdirectory:整批拿到 File 列表与 webkitRelativePath,
                         el-upload 没有等价的"整批替换"语义 -->
                    <input ref="folderInputRef" class="hidden-file-input" type="file" webkitdirectory multiple
                        @change="onFolderPicked" />
                </el-form-item>

                <template v-if="packagePick">
                    <div class="package-summary" :class="{ invalid: !!packagePick.catalogError }">
                        <template v-if="packagePick.catalogError">
                            <p class="summary-error">{{ packagePick.catalogError }}</p>
                        </template>
                        <template v-else>
                            <p class="summary-line">
                                <b>{{ packagePick.layerNames.length }}</b> 个地层：{{ packagePick.layerNames.join('、') }}
                            </p>
                            <p class="summary-line muted">
                                {{ packagePick.entries.length }} 个文件 / {{ formatBytes(packagePick.totalBytes) }}
                                <template v-if="packagePick.skippedCount">（已跳过 {{ packagePick.skippedCount }} 个网页端不用的文件）</template>
                            </p>
                            <p class="summary-line muted" v-if="packagePick.zOrigin !== null">
                                高程基准 {{ packagePick.zOrigin }} m，纵向比例 {{ packagePick.zScale }}×
                            </p>
                            <p class="summary-error" v-if="packagePick.missingLayers.length">
                                缺少分层文件：{{ packagePick.missingLayers.join('、') }}
                            </p>
                        </template>
                    </div>
                    <el-checkbox v-model="importSkipHeavy" @change="reanalyzePackage">跳过网页端不使用的文件（vtu/、z20/）</el-checkbox>
                </template>

                <el-form-item label="项目名称">
                    <el-input v-model="importForm.name" placeholder="默认使用文件夹名，可修改" />
                </el-form-item>
                <el-form-item label="项目说明">
                    <el-input v-model="importForm.description" type="textarea" :rows="2" placeholder="可选" />
                </el-form-item>
            </el-form>

            <div class="import-progress" v-if="importUploading">
                <el-progress :percentage="importUploadPercent" :stroke-width="6" :show-text="false" color="#e8b25f" />
                <span class="import-progress-meta">
                    <b>{{ importUploadPercent }}%</b>
                    <span>{{ importUploadPercent >= 100 ? '服务器正在创建项目并注册模型…' : '正在上传交付包…' }}</span>
                </span>
            </div>

            <template #footer>
                <el-button @click="importDialogVisible = false">取消</el-button>
                <el-button type="primary" :loading="importUploading" :disabled="!canImportPackage"
                    @click="importProjectFromPackage">导入并进入</el-button>
            </template>
        </el-dialog>
    </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { workspaceApi, type ModelingJobRecord, type ProjectRecord } from '@/api/workspace'
import {
    subscribeModelingProgress,
    type ModelingProgressFrame,
    type ModelingProgressSubscription,
} from '@/api/modelingProgress'
import StatusChip from '@/components/common/StatusChip.vue'
import {
    listJavaProjects,
    listJavaVersions,
    type JavaProjectInfo,
    type JavaVersionInfo,
} from '@/api/javaClient'
import { listModelingTasks } from '@/api/modeling'
import { describeApiError, isAbortError, type ApiErrorPresentation } from '@/api/errors'
import { modelingLink, overviewLink, workspaceLink } from '@/router/links'
import type { ModelingTaskView } from '@/types/modeling'
import { toDisplayStage } from '@/types/modeling'

const router = useRouter()
const projects = ref<ProjectRecord[]>([])
const loading = ref(true)
const online = ref(false)
const dialogVisible = ref(false)
const creating = ref(false)
const form = reactive({ name: '', description: '', coordinate_system: 'EPSG:2421' })

// ---- Java 项目区（U04 §3：区分来源、版本与建模入口） ----
type SourceFilter = 'all' | 'java' | 'python'
interface JavaCard {
    project: JavaProjectInfo
    version: JavaVersionInfo | null
    task: ModelingTaskView | null
}

const SOURCE_FILTERS: Array<{ key: SourceFilter; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'java', label: 'JAVA' },
    { key: 'python', label: 'PYTHON' },
]
const sourceFilter = ref<SourceFilter>('all')
const javaCards = ref<JavaCard[]>([])
const javaLoading = ref(false)
const javaOnline = ref(false)
const javaError = ref<ApiErrorPresentation | null>(null)
/** Python 项目列表保持首版行为；来源筛选只影响展示，不影响任务轮询 */
const pythonProjects = computed(() => projects.value)
const filteredJavaCards = computed(() => sourceFilter.value === 'python' ? [] : javaCards.value)

function sourceCount(key: SourceFilter): number {
    if (key === 'java') return javaCards.value.length
    if (key === 'python') return projects.value.length
    return javaCards.value.length + projects.value.length + 1
}

/** 读取 Java 项目、活动版本与最近任务；单个项目失败不拖垮整个项目中心。 */
async function loadJavaProjects() {
    javaLoading.value = true
    javaError.value = null
    try {
        const items = await listJavaProjects()
        const cards = await Promise.all(items.map(async project => {
            const [versionsResult, taskResult] = await Promise.allSettled([
                listJavaVersions(project.id),
                listModelingTasks(project.id, { page: 1, pageSize: 1 }),
            ])
            const versions = versionsResult.status === 'fulfilled' ? versionsResult.value : []
            const task = taskResult.status === 'fulfilled' ? (taskResult.value.items[0] ?? null) : null
            const activeId = project.activeVersionId ? String(project.activeVersionId) : ''
            const version = versions.find(item => String(item.id) === activeId)
                ?? versions.find(item => item.state === 'READY')
                ?? null
            return { project, version, task } as JavaCard
        }))
        javaCards.value = cards
        javaOnline.value = true
    } catch (error) {
        if (!isAbortError(error)) javaError.value = describeApiError(error, '/projects')
        javaOnline.value = false
    } finally {
        javaLoading.value = false
    }
}

function javaVersionText(item: JavaCard): string {
    if (!item.version) return '无 READY 版本'
    const no = item.version.versionNo ? `v${item.version.versionNo}` : `v${item.version.id}`
    const active = item.project.activeVersionId
        && String(item.project.activeVersionId) === String(item.version.id)
    return [no, item.version.state, active ? '活动' : '历史版本'].filter(Boolean).join(' · ')
}

function taskStageText(task: ModelingTaskView): string {
    return `${toDisplayStage(task.stage, task.status)} · ${Math.round(task.progress)}%`
}

function formatJavaDate(value: string | null): string {
    if (!value) return 'JAVA'
    try {
        return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', year: 'numeric' }).format(new Date(value))
    } catch {
        return value
    }
}

function openJavaOverview(item: JavaCard) {
    if (!item.version) return
    router.push(overviewLink(item.project.id, item.version.id))
}

function openJavaModeling(item: JavaCard) {
    // 建模入口始终可用：项目还没有 READY 版本时正是首次建模的场景
    router.push(modelingLink(item.project.id, item.version?.id ?? null))
}

function openJavaWorkspace(item: JavaCard) {
    if (!item.version) {
        openJavaModeling(item)
        return
    }
    router.push(workspaceLink(item.project.id, item.version.id))
}

const modelingDialogVisible = ref(false)
const modelingForm = reactive<{ name: string; description: string; strata: File | null; location: File | null }>({
    name: '',
    description: '',
    strata: null,
    location: null,
})

// ---- 从交付包导入项目 ----
interface PackageEntry { file: File; relPath: string }
interface PackagePick {
    folderName: string
    entries: PackageEntry[]
    totalBytes: number
    skippedCount: number
    layerNames: string[]
    zOrigin: number | null
    zScale: number
    missingLayers: string[]
    catalogError: string | null
}

const importDialogVisible = ref(false)
const importForm = reactive({ name: '', description: '' })
const importSkipHeavy = ref(true)
const importUploading = ref(false)
const importUploadPercent = ref(0)
const pickedFiles = ref<File[]>([])
const packagePick = ref<PackagePick | null>(null)
const folderInputRef = ref<HTMLInputElement | null>(null)

const canImportPackage = computed(() =>
    !!packagePick.value
    && !packagePick.value.catalogError
    && packagePick.value.missingLayers.length === 0
    && !!importForm.name.trim())

function openImportDialog() {
    importDialogVisible.value = true
}

function onFolderPicked(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files || [])
    // 清空 value:再次选择同一文件夹时 change 仍会触发
    input.value = ''
    if (!files.length) return
    pickedFiles.value = files
    void analyzePackage()
}

function reanalyzePackage() {
    if (pickedFiles.value.length) void analyzePackage()
}

/** 剥掉包根前缀、按规则过滤文件;自动定位最浅的 catalog.json 所在目录为包根。 */
function collectPackageEntries(files: File[], skipHeavy: boolean): { pick: PackagePick; catalogFile: File | null } {
    const infos = files.map(file => ({
        file,
        rel: (file.webkitRelativePath || file.name).replace(/\\/g, '/'),
    }))
    const pick: PackagePick = {
        folderName: infos[0]?.rel.split('/')[0] || '',
        entries: [],
        totalBytes: 0,
        skippedCount: 0,
        layerNames: [],
        zOrigin: null,
        zScale: 20,
        missingLayers: [],
        catalogError: null,
    }

    let catalogFile: File | null = null
    let catalogRel = ''
    let catalogDepth = Number.POSITIVE_INFINITY
    for (const info of infos) {
        const parts = info.rel.split('/')
        if (parts[parts.length - 1] === 'catalog.json' && parts.length - 1 < catalogDepth) {
            catalogDepth = parts.length - 1
            catalogFile = info.file
            catalogRel = info.rel
        }
    }
    if (!catalogFile) return { pick, catalogFile: null }

    const rootPrefix = catalogDepth > 0
        ? catalogRel.slice(0, catalogRel.length - 'catalog.json'.length - 1)
        : ''
    // 项目名默认取包根目录名(用户选到上层目录时也比浏览器给的文件夹名更准)
    pick.folderName = rootPrefix ? rootPrefix.split('/').pop() || pick.folderName : pick.folderName

    const rootWithSlash = rootPrefix ? `${rootPrefix}/` : ''
    for (const info of infos) {
        if (!info.rel.startsWith(rootWithSlash)) continue
        const rel = rootPrefix ? info.rel.slice(rootPrefix.length + 1) : info.rel
        if (!rel) continue
        // active.json 是服务端生效指针、.tmp-* 是建模暂存区,都不属于包内容;
        // catalog.json 必须随包上传(后端发布与注册都以它为准)
        if (rel === 'active.json' || rel.split('/').some(seg => seg.startsWith('.tmp-'))) {
            pick.skippedCount += 1
            continue
        }
        if (skipHeavy && (rel.startsWith('vtu/') || rel.startsWith('z20/'))) {
            pick.skippedCount += 1
            continue
        }
        pick.entries.push({ file: info.file, relPath: rel })
        pick.totalBytes += info.file.size
    }
    return { pick, catalogFile }
}

async function analyzePackage() {
    const snapshot = pickedFiles.value
    const { pick, catalogFile } = collectPackageEntries(snapshot, importSkipHeavy.value)
    if (!importForm.name.trim() && pick.folderName) importForm.name = pick.folderName
    if (!catalogFile) {
        pick.catalogError = '未找到 catalog.json：请确认选择的是交付包文件夹（包根目录应有 catalog.json）'
        packagePick.value = pick
        return
    }
    try {
        const catalog = JSON.parse(await catalogFile.text())
        // 解析期间用户可能重新选择了文件夹:过期结果直接丢弃
        if (pickedFiles.value !== snapshot) return
        const layers = Array.isArray(catalog?.layers) ? catalog.layers : null
        if (!layers?.length) {
            pick.catalogError = 'catalog.json 缺少 layers 列表'
        } else {
            pick.layerNames = layers
                .map((layer: any) => String(layer?.name_cn || layer?.code || '').trim())
                .filter(Boolean)
            const codes: string[] = layers
                // 编码兼容标准 code 与 chapter05 脚本的 layer 字段(见 DELIVERY_PACKAGE_SPEC.md)
                .map((layer: any) => String(layer?.code || layer?.layer || '').trim())
                .filter(Boolean)
            pick.missingLayers = codes.filter(
                code => !pick.entries.some(entry => entry.relPath === `${code}.glb`),
            )
            const restore = catalog.origin_restore || {}
            pick.zOrigin = typeof restore.z_origin_m === 'number' ? restore.z_origin_m : null
            pick.zScale = restore?.display_recommendation?.z_scale || 20
        }
    } catch {
        if (pickedFiles.value !== snapshot) return
        pick.catalogError = 'catalog.json 不是合法 JSON'
    }
    // 所有字段改完再一次性交给 ref:避免渲染中途改 raw 对象不触发更新
    packagePick.value = pick
}

function formatBytes(bytes: number) {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function resetImportState() {
    importForm.name = ''
    importForm.description = ''
    importSkipHeavy.value = true
    importUploading.value = false
    importUploadPercent.value = 0
    pickedFiles.value = []
    packagePick.value = null
}

async function importProjectFromPackage() {
    const pick = packagePick.value
    if (!pick?.entries.length || pick.catalogError) return ElMessage.warning('请先选择有效的交付包文件夹')
    if (pick.missingLayers.length) {
        return ElMessage.warning(`缺少分层文件：${pick.missingLayers.join('、')}`)
    }
    if (!importForm.name.trim()) return ElMessage.warning('请输入项目名称')
    importUploading.value = true
    importUploadPercent.value = 0
    try {
        const payload = new FormData()
        payload.append('name', importForm.name.trim())
        payload.append('description', importForm.description)
        // filename 用包内相对路径,后端按它重建目录结构
        pick.entries.forEach(entry => payload.append('files', entry.file, entry.relPath))
        const project = await workspaceApi.importProjectFromPackage(
            payload,
            percent => { importUploadPercent.value = percent },
        )
        importDialogVisible.value = false
        ElMessage.success(`「${project.name}」导入成功，正在进入工作台`)
        await loadProjects()
        openProject(project.id)
    } catch (error: any) {
        const message = error?.response?.data?.message
        ElMessage.error(message || '导入失败，请确认交付包结构与数据服务后重试')
    } finally {
        importUploading.value = false
    }
}

// projectId → 该项目最近一次建模任务;SSE 实时刷新进度,SSE 不可用时退回轮询。
const jobsByProject = ref<Record<string, ModelingJobRecord>>({})
let pollTimer: number | null = null
// jobId → 进度订阅(SSE)。同一任务只开一条连接。
const progressStreams = new Map<string, ModelingProgressSubscription>()
// 一旦判定 SSE 不可用(后端未启用队列 / 中间层吞长连接)就不再尝试,全量退回轮询。
let sseDisabled = false

function openProject(projectId: string) {
    const job = jobsByProject.value[projectId]
    if (job && (job.status === 'pending' || job.status === 'running')) {
        ElMessage.info(`「${projectNameOf(projectId)}」正在建模中（${job.message || job.stage || '进行中'}），完成后即可进入`)
        return
    }
    router.push(`/workspace/${projectId}`)
}

function formatDate(value: string) {
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', year: 'numeric' }).format(new Date(value))
}

function projectNameOf(projectId: string) {
    return projects.value.find(item => item.id === projectId)?.name || '新项目'
}

function jobStateOf(projectId: string) {
    return jobsByProject.value[projectId]?.status || 'none'
}

function activeJobOf(projectId: string) {
    const job = jobsByProject.value[projectId]
    if (!job || (job.status !== 'pending' && job.status !== 'running')) return null
    return job
}

function jobPercent(projectId: string) {
    const job = jobsByProject.value[projectId]
    return Math.round(Math.max(0, Math.min(100, job?.percent ?? 0)))
}

/** 把一帧 SSE 进度合并到卡片状态上。 */
function applyProgress(jobId: string, frame: ModelingProgressFrame) {
    const job = jobsByProject.value[jobId]
    if (!job) return
    jobsByProject.value[jobId] = {
        ...job,
        percent: frame.percent,
        stage: frame.stage || job.stage,
        message: frame.message || job.message,
        // 有进度帧就说明已被 worker 领走执行
        status: job.status === 'pending' ? 'running' : job.status,
    }
}

function stopStream(jobId: string) {
    progressStreams.get(jobId)?.close()
    progressStreams.delete(jobId)
}

function stopAllStreams() {
    progressStreams.forEach(subscription => subscription.close())
    progressStreams.clear()
}

function ensureStream(job: ModelingJobRecord) {
    if (sseDisabled || progressStreams.has(job.id)) return
    const subscription = subscribeModelingProgress(job.id, {
        onProgress: frame => applyProgress(job.id, frame),
        onDone: frame => {
            applyProgress(job.id, frame)
            stopStream(job.id)
            void settleJob(job.project_id, job.id)
        },
        onFallback: reason => {
            sseDisabled = true
            console.warn('[建模进度] SSE 不可用，退回轮询：', reason)
            ensurePolling()
        },
    })
    progressStreams.set(job.id, subscription)
}

/** 给所有在建任务挂上进度订阅(SSE)。 */
function trackActiveJobs() {
    if (sseDisabled) return
    Object.values(jobsByProject.value).forEach(job => {
        if (job.status === 'pending' || job.status === 'running') ensureStream(job)
    })
}

/** 收到 done 后回读一次任务详情,拿到最终状态并刷新项目列表。 */
async function settleJob(projectId: string, jobId: string) {
    try {
        const fresh = await workspaceApi.getModelingJob(jobId)
        jobsByProject.value[fresh.project_id] = fresh
        if (fresh.status === 'completed') {
            ElMessage.success(`「${projectNameOf(projectId)}」建模完成，可进入工作台查看`)
            await loadProjects()
        } else if (fresh.status === 'failed') {
            ElMessage.error(`「${projectNameOf(projectId)}」建模失败：${(fresh.error_message || '未知错误').slice(0, 160)}`)
        }
    } catch {
        // 瞬时不可达:保持现有状态,列表下次刷新会纠正
    }
}

function onModelingFile(kind: 'strata' | 'location', uploadFile: any) {
    if (!uploadFile?.raw) return
    if (!String(uploadFile.name || '').toLowerCase().endsWith('.xlsx')) {
        ElMessage.warning('只支持 .xlsx 文件')
        return
    }
    modelingForm[kind] = uploadFile.raw as File
}

async function loadProjects() {
    loading.value = true
    try {
        const response = await workspaceApi.listProjects()
        projects.value = response.data
        online.value = true
        await loadLatestJobs()
    } catch {
        online.value = false
    } finally {
        loading.value = false
    }
}

async function loadLatestJobs() {
    // 每个项目取最近一次建模任务,让“建模中/失败”状态在刷新页面后依然可见。
    const results = await Promise.allSettled(
        projects.value.map(project => workspaceApi.listModelingJobs(project.id)),
    )
    results.forEach((result, index) => {
        if (result.status === 'fulfilled' && result.value.length) {
            jobsByProject.value[projects.value[index].id] = result.value[0]
        }
    })
    // 刷新页面后也要把在建任务的进度条接回去(SSE 会先补一帧当前快照)。
    trackActiveJobs()
}

function ensurePolling() {
    if (pollTimer !== null) return
    pollTimer = window.setInterval(pollActiveJobs, 2500)
    void pollActiveJobs()
}

async function pollActiveJobs() {
    const active = Object.values(jobsByProject.value).filter(
        job => job.status === 'pending' || job.status === 'running',
    )
    if (!active.length) {
        stopPolling()
        return
    }
    for (const job of active) {
        try {
            const fresh = await workspaceApi.getModelingJob(job.id)
            jobsByProject.value[fresh.project_id] = fresh
            if (fresh.status === 'completed') {
                ElMessage.success(`「${projectNameOf(fresh.project_id)}」建模完成，可进入工作台查看`)
                await loadProjects()
            } else if (fresh.status === 'failed') {
                ElMessage.error(`「${projectNameOf(fresh.project_id)}」建模失败：${(fresh.error_message || '未知错误').slice(0, 160)}`)
            }
        } catch {
            // 服务瞬时不可达时静默,下一轮重试
        }
    }
}

function stopPolling() {
    if (pollTimer !== null) {
        clearInterval(pollTimer)
        pollTimer = null
    }
}

async function createProject() {
    if (!form.name.trim()) return ElMessage.warning('请输入项目名称')
    creating.value = true
    try {
        const project = await workspaceApi.createProject(form)
        dialogVisible.value = false
        openProject(project.id)
    } catch {
        ElMessage.error('数据服务不可用，请启动 FastAPI 与 MySQL 后重试')
    } finally {
        creating.value = false
    }
}

async function createModelingProject() {
    if (!modelingForm.name.trim()) return ElMessage.warning('请输入项目名称')
    if (!modelingForm.strata) return ElMessage.warning('请选择分层汇总表(.xlsx)')
    if (!modelingForm.location) return ElMessage.warning('请选择钻孔位置表(.xlsx)')
    creating.value = true
    try {
        const payload = new FormData()
        payload.append('name', modelingForm.name.trim())
        payload.append('description', modelingForm.description)
        payload.append('strata_file', modelingForm.strata)
        payload.append('location_file', modelingForm.location)
        const job = await workspaceApi.createModelingJob(payload)
        modelingDialogVisible.value = false
        modelingForm.name = ''
        modelingForm.description = ''
        modelingForm.strata = null
        modelingForm.location = null
        jobsByProject.value[job.project_id] = job
        ElMessage.success('项目已创建，建模任务已启动')
        // 优先用 SSE 实时进度;若前端判定 SSE 不可用,sseDisabled 已置真时会自动走轮询。
        if (sseDisabled) ensurePolling()
        else ensureStream(job)
        await loadProjects()
    } catch (error: any) {
        const message = error?.response?.data?.message
        ElMessage.error(message || '上传失败，请检查数据服务与文件格式')
    } finally {
        creating.value = false
    }
}

onMounted(() => {
    void loadProjects()
    // Java 项目与 Python 项目并行读取；任一来源不可用都不影响另一个
    void loadJavaProjects()
})
onBeforeUnmount(() => {
    stopAllStreams()
    stopPolling()
})
</script>

<style scoped>
.project-center {
    /* 全局样式把 #app 设为 height:100% + overflow:hidden,这里必须用固定
       height(而非 min-height)把自己限定在视口内,overflow-y:auto 才会生效;
       否则内容随卡片数量撑高后被 #app 裁掉,页面多项目时无法滚动。 */
    height: 100%;
    overflow-y: auto;
    position: relative;
    padding: 34px 5vw 24px;
    background: #0b0e0d;
    color: #e8e4d8;
}

.terrain-lines {
    position: fixed;
    inset: 0;
    pointer-events: none;
    opacity: .18;
    background: radial-gradient(circle at 72% 12%, rgba(184, 135, 64, .22), transparent 28%), repeating-radial-gradient(ellipse at 80% 12%, transparent 0 34px, rgba(199, 172, 115, .18) 36px 37px, transparent 39px 53px);
    mask-image: linear-gradient(to bottom, #000, transparent 65%);
}

.project-header {
    position: relative;
    z-index: 1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 28px;
    border-bottom: 1px solid #353a35;
}

.brand-lockup,
.header-actions,
.card-topline,
.card-meta {
    display: flex;
    align-items: center;
}

.brand-lockup {
    gap: 15px;
}

.brand-mark {
    width: 42px;
    height: 42px;
    display: grid;
    gap: 4px;
    transform: skewY(-12deg);
}

.brand-mark span {
    display: block;
    background: #ba8845;
}

.brand-mark span:nth-child(2) {
    width: 75%;
}

.brand-mark span:nth-child(3) {
    width: 48%;
}

.eyebrow,
.section-index,
.card-topline,
.card-meta,
.service-state {
    font: 600 10px/1.2 Bahnschrift, sans-serif;
    letter-spacing: .18em;
    text-transform: uppercase;
}

.eyebrow {
    color: #7e877f;
    margin-bottom: 4px;
}

.brand-lockup h1 {
    font: 500 22px/1 Bahnschrift, sans-serif;
    letter-spacing: .04em;
}

.brand-lockup em {
    color: #ba8845;
    font-style: normal;
}

.header-actions {
    gap: 18px;
}

.service-state {
    color: #93ad97;
}

.service-state i {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-right: 8px;
    border-radius: 50%;
    background: #6f9b75;
    box-shadow: 0 0 12px #6f9b75;
}

.service-state.offline {
    color: #9a8d78;
}

.service-state.offline i {
    background: #8b7356;
    box-shadow: none;
}

.primary-action {
    height: 40px;
    padding: 0 17px;
    border: 1px solid #ba8845;
    color: #f2e5cf;
    background: #8d6030;
    cursor: pointer;
    display: flex;
    gap: 8px;
    align-items: center;
    font-weight: 600;
}

.ghost-action {
    background: transparent;
    border-color: #4a4f49;
    color: #b9b4a4;
    font-weight: 500;
}

.ghost-action:hover {
    border-color: #ba8845;
    color: #f2e5cf;
}

.card-state {
    display: inline-flex;
}

.build-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 999px;
    font: 600 10px/1.2 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .12em;
}

.build-chip.building {
    color: #f2e5cf;
    background: rgba(186, 136, 69, .28);
    border: 1px solid #ba8845;
}

.build-chip.failed {
    color: #ffb9a8;
    background: rgba(178, 60, 40, .22);
    border: 1px solid #b23c28;
}

.build-chip .pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #e8b25f;
    animation: chip-pulse 1.1s ease-in-out infinite;
}

@keyframes chip-pulse {
    0%,
    100% {
        opacity: .25;
        transform: scale(.8);
    }

    50% {
        opacity: 1;
        transform: scale(1.15);
    }
}

.modeling-note {
    margin: 4px 0 0;
    font-size: 12px;
    line-height: 1.6;
    color: #8f968e;
}

/* 交付包导入:文件夹选择区 / 解析摘要 / 上传进度 */
.package-picker {
    width: 100%;
    padding: 26px 16px;
    border: 1px dashed #4a4f49;
    background: rgba(255, 255, 255, .015);
    color: #9aa39b;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    line-height: 1.6;
    text-align: center;
    transition: .2s ease;
}

.package-picker:hover {
    border-color: #ba8845;
    color: #f2e5cf;
}

.package-picker .el-icon--upload {
    font-size: 30px;
    color: #6e766f;
}

.package-picker:hover .el-icon--upload {
    color: #ba8845;
}

.hidden-file-input {
    display: none;
}

.package-summary {
    margin-bottom: 14px;
    padding: 12px 14px;
    border: 1px solid #3a443c;
    background: rgba(111, 155, 117, .06);
    font-size: 12px;
    line-height: 1.8;
}

.package-summary.invalid {
    border-color: #6b3a2e;
    background: rgba(178, 60, 40, .08);
}

.package-summary .summary-line b {
    color: #e8b25f;
}

.package-summary .summary-line.muted {
    color: #8f968e;
}

.package-summary .summary-error {
    margin: 0;
    color: #ffb9a8;
}

.import-progress {
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.import-progress :deep(.el-progress-bar__outer) {
    background: rgba(232, 178, 95, .16);
}

.import-progress-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    font: 500 11px/1.3 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .06em;
    color: #8f968e;
}

.import-progress-meta b {
    color: #e8b25f;
    font-weight: 600;
}

.hero-copy {
    position: relative;
    z-index: 1;
    padding: 62px 0 44px;
    display: grid;
    grid-template-columns: 150px minmax(420px, 680px) minmax(260px, 420px);
    align-items: end;
    gap: 30px;
}

.section-index {
    color: #ba8845;
    align-self: start;
    padding-top: 10px;
}

.hero-copy h2 {
    font: 400 clamp(42px, 5vw, 74px)/.96 Georgia, 'Noto Serif SC', serif;
    letter-spacing: -.04em;
}

.hero-copy h2 span {
    color: #999b91;
}

.hero-description {
    color: #979e96;
    line-height: 1.8;
    max-width: 390px;
    padding-bottom: 4px;
}

.project-grid {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
    gap: 14px;
    min-height: 280px;
}

.project-card {
    min-height: 340px;
    padding: 20px;
    border: 1px solid #333833;
    background: linear-gradient(145deg, #151917, #101311);
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    transition: .25s ease;
    animation: card-in .45s ease both;
    animation-delay: var(--delay, 0ms);
}

.project-card:hover {
    transform: translateY(-5px);
    border-color: #8e693d;
    box-shadow: 0 24px 50px rgba(0, 0, 0, .3);
}

.local-card {
    background: #b17c3e;
    color: #17130e;
    border-color: #ce9c5e;
}

.card-topline {
    justify-content: space-between;
    opacity: .72;
}

.strata-preview {
    height: 130px;
    margin: 28px -20px 24px;
    transform: skewY(-7deg);
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.strata-preview span {
    flex: 1;
    background: #343b35;
}

.strata-preview span:nth-child(2) {
    margin-left: 8%;
    background: #6e664e;
}

.strata-preview span:nth-child(3) {
    margin-left: 3%;
    background: #48584d;
}

.strata-preview span:nth-child(4) {
    margin-left: 12%;
    background: #755b3d;
}

.strata-preview span:nth-child(5) {
    background: #242b27;
}

.local-orbit {
    position: relative;
    height: 130px;
    margin: 18px 0;
}

.local-orbit i {
    position: absolute;
    border: 1px solid rgba(20, 16, 11, .45);
    border-radius: 50%;
    inset: 15px 38px;
    transform: rotate(-15deg);
}

.local-orbit i:nth-child(2) {
    inset: 30px 60px;
    transform: rotate(22deg);
}

.local-orbit i:nth-child(3) {
    inset: 49px 86px;
    background: #1c211e;
    border: 0;
}

.card-content {
    margin-top: auto;
}

.card-content h3 {
    font: 500 24px/1.2 Bahnschrift, 'Noto Sans SC', sans-serif;
    margin-bottom: 10px;
}

.card-content p {
    font-size: 13px;
    line-height: 1.65;
    opacity: .62;
    min-height: 42px;
}

/* 建模进度条:百分比来自引擎埋点,不是前端估算 */
.build-progress {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    opacity: .95;
}

.build-progress :deep(.el-progress-bar__outer) {
    background: rgba(232, 178, 95, .16);
}

.build-progress-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    font: 500 11px/1.3 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .06em;
    opacity: .72;
}

.build-progress-meta b {
    color: #e8b25f;
    font-weight: 600;
}

.build-progress-retry {
    color: #ffb9a8;
}

.card-meta {
    justify-content: space-between;
    margin-top: 22px;
    padding-top: 14px;
    border-top: 1px solid currentColor;
    opacity: .42;
}

.source-filter {
    position: relative;
    z-index: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 0 12px;
}

.source-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid #3a423b;
    border-radius: 13px;
    background: transparent;
    color: #8f968e;
    font: 600 10px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .06em;
    cursor: pointer;
}

.source-chip b {
    color: #6c756e;
    font-weight: 500;
}

.source-chip:hover {
    border-color: #ba8845;
    color: #deddd6;
}

.source-chip.on {
    border-color: rgba(186, 136, 69, .65);
    background: rgba(186, 136, 69, .1);
    color: #e8b25f;
}

.source-chip.on b { color: #e8b25f; }

.source-note {
    margin-left: 8px;
    color: #666e68;
    font-size: 10px;
}

.java-card {
    border-color: rgba(87, 222, 244, .28);
    background: linear-gradient(145deg, #101c22, #0c141a);
}

.java-card:hover {
    border-color: rgba(87, 222, 244, .65);
    box-shadow: 0 24px 50px rgba(0, 0, 0, .35);
}

.java-source {
    padding: 2px 6px;
    border: 1px solid rgba(87, 222, 244, .5);
    border-radius: 2px;
    color: #57def4;
    font: 700 9px/1.4 Bahnschrift, sans-serif;
    letter-spacing: .12em;
    opacity: 1;
}

.java-preview span:nth-child(1) { background: #263841; }
.java-preview span:nth-child(2) { background: #33505c; }
.java-preview span:nth-child(3) { background: #1e2c34; }
.java-preview span:nth-child(4) { background: #3c5b64; }
.java-preview span:nth-child(5) { background: #162028; }

.java-version-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 7px;
    margin-top: 10px;
}

.version-pill {
    padding: 2px 7px;
    border: 1px solid rgba(96, 213, 162, .45);
    border-radius: 2px;
    color: #60d5a2;
    background: rgba(96, 213, 162, .07);
    font: 600 9.5px/1.5 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .04em;
}

.version-pill.is-missing {
    border-color: rgba(244, 196, 107, .45);
    color: #f4c46b;
    background: rgba(244, 196, 107, .07);
}

.task-hint {
    color: #7c93ab;
    font: 9px/1.5 Bahnschrift, 'Noto Sans SC', sans-serif;
}

.java-actions {
    display: flex;
    gap: 5px;
    margin-top: 14px;
}

.java-actions button {
    flex: 1;
    height: 27px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    font-size: 10px;
    cursor: pointer;
}

.java-actions button:hover:not(:disabled) {
    border-color: #57def4;
    color: #e8f0fa;
}

.java-actions button.is-primary {
    border-color: rgba(87, 222, 244, .55);
    background: rgba(87, 222, 244, .12);
    color: #57def4;
    font-weight: 600;
}

.java-actions button:disabled {
    opacity: .4;
    cursor: not-allowed;
}

.java-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 340px;
    padding: 20px;
    border: 1px dashed #3a423b;
    color: #8f968e;
    font-size: 11px;
    text-align: center;
}

.java-placeholder b { color: #deddd6; font-size: 12px; }
.java-placeholder span { max-width: 340px; line-height: 1.6; }

.java-placeholder.is-error {
    border-color: rgba(255, 141, 150, .35);
    color: #ffb9a8;
}

.java-placeholder button {
    height: 25px;
    padding: 0 10px;
    border: 1px solid #6b3a2e;
    border-radius: 3px;
    background: transparent;
    color: #ffb9a8;
    font-size: 10px;
    cursor: pointer;
}

.project-footer {
    position: relative;
    z-index: 1;
    display: flex;
    justify-content: space-between;
    margin-top: 36px;
    padding-top: 18px;
    border-top: 1px solid #353a35;
    color: #666e68;
    font: 10px Bahnschrift, sans-serif;
    letter-spacing: .16em;
}

@keyframes card-in {
    from {
        opacity: 0;
        transform: translateY(14px);
    }
}

@media (max-width:900px) {
    .project-header {
        align-items: flex-start
    }

    .service-state {
        display: none
    }

    .hero-copy {
        grid-template-columns: 1fr;
        padding-top: 42px
    }

    .section-index {
        display: none
    }

    .hero-copy h2 {
        font-size: 48px
    }

    .project-center {
        padding-inline: 20px
    }
}
</style>
