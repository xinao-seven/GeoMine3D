<template>
    <div ref="containerRef" class="model-stage" :class="`is-${theme}`" data-testid="model-stage">
        <canvas ref="canvasRef" class="stage-canvas" />
        <div v-if="loading" class="stage-loading" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <b>正在加载当前版本模型</b>
            <small>{{ progressText }}</small>
        </div>
        <div v-else-if="error" class="stage-error" role="alert">
            <b>模型暂不可用</b>
            <small>{{ error }}</small>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { SceneManager } from '@/three/core/SceneManager'
import { CameraManager } from '@/three/core/CameraManager'
import { RendererManager } from '@/three/core/RendererManager'
import { ControlsManager } from '@/three/core/ControlsManager'
import { LightManager } from '@/three/core/LightManager'
import { StratumModelLoader } from '@/three/loaders/StratumModelLoader'
import { SectionFillManager } from '@/three/managers/SectionFillManager'
import { fetchJavaAssetFile, type JavaAssetView } from '@/api/javaAssets'
import type { JavaVersionInfo } from '@/api/javaClient'
import type { ModelItem, SectionResult } from '@/types'
import { filterStratumAssets } from '@/domain/geology'

/**
 * 总览 / 论文截图共用的轻量三维舞台（U03）。
 *
 * 为什么不直接复用工作台 SceneCanvas：
 * - SceneCanvas 绑定工具箱、测距、标注、沉陷与首版验收桥，负担较重；
 * - 总览和论文截图只需要“按版本加载分层 GLB + 固定/自由视角 + 2× 导出”，
 *   独立组件更容易保证版本切换时整块卸载、无旧模型残留。
 *
 * 复用同一批引擎内核：SceneManager / CameraManager / RendererManager /
 * ControlsManager / LightManager / StratumModelLoader，坐标与配色约定不变。
 */
const props = withDefaults(defineProps<{
    /** 当前 READY 版本的资产清单（Java AssetView） */
    assets: JavaAssetView[]
    /** 当前版本（提供 id / displayZScale） */
    version: JavaVersionInfo | null
    /** dark = 总览；paper = 论文白底 */
    theme?: 'dark' | 'paper'
    /** 是否显示地面网格（总览默认关，避免与 CSS 网格重复） */
    showGrid?: boolean
    /** 是否显示地层边缘线 */
    showEdges?: boolean
    /** 是否允许鼠标旋转/缩放 */
    interactive?: boolean
    /** 固定相机（论文预设）；null 时自动取景 */
    camera?: { position: [number, number, number]; target: [number, number, number]; fov?: number; near?: number; far?: number } | null
    /** 剖面环数据；提供时在同一舞台绘制 B—B′ 填充面（论文图 5-4/5-5） */
    section?: SectionResult | null
    /** 按 B—B′ 平面裁掉南半部，露出剖面填充面 */
    clipSection?: boolean
}>(), {
    theme: 'dark',
    showGrid: false,
    showEdges: false,
    interactive: true,
    camera: null,
    section: null,
    clipSection: false,
})

const emit = defineEmits<{
    ready: []
    progress: [{ loaded: number; total: number; name: string }]
    error: [string]
    select: [string]
}>()

const containerRef = ref<HTMLDivElement>()
const canvasRef = ref<HTMLCanvasElement>()
const loading = ref(false)
const error = ref('')
const progress = ref({ loaded: 0, total: 0, name: '' })
const progressText = computed(() =>
    progress.value.total
        ? `${progress.value.loaded} / ${progress.value.total} 个对象${progress.value.name ? ` · ${progress.value.name}` : ''}`
        : '正在读取版本资产…')

/** 白底舞台只加载地层类资产；辅助/分析资产即使误传也不进入场景与出图。 */
const stratumAssets = computed(() => filterStratumAssets(props.assets))

let sceneManager: SceneManager | null = null
let cameraManager: CameraManager | null = null
let rendererManager: RendererManager | null = null
let controlsManager: ControlsManager | null = null
let lightManager: LightManager | null = null
let resizeObserver: ResizeObserver | null = null
let animFrameId = 0
let running = false
let loadToken = 0
let abortController: AbortController | null = null
let sectionFillManager: SectionFillManager | null = null
const loadedGroups: THREE.Group[] = []
/** B—B′ 北半部保留：geoRoot 局部 y>0（世界 z<0）保留，南半部裁掉以露出剖面 */
const SECTION_CLIP_PLANE = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0)

// ==================== 生命周期 ====================

function init() {
    if (!canvasRef.value || !containerRef.value) return
    const { width, height } = containerRef.value.getBoundingClientRect()
    sceneManager = new SceneManager()
    if (!props.showGrid) sceneManager.removeGrid()
    sceneManager.setBackground(props.theme === 'paper' ? '#ffffff' : '#070c15')
    cameraManager = new CameraManager(width / Math.max(height, 1))
    rendererManager = new RendererManager(canvasRef.value)
    rendererManager.setOutlineEnabled(false)
    rendererManager.resize(width, Math.max(height, 1))
    controlsManager = new ControlsManager(cameraManager.camera, canvasRef.value)
    controlsManager.controls.enabled = props.interactive
    controlsManager.controls.enableDamping = true
    controlsManager.controls.maxPolarAngle = Math.PI
    lightManager = new LightManager(sceneManager.scene)
    applyTheme()
    rendererManager.renderer.localClippingEnabled = Boolean(props.clipSection)
    resizeObserver = new ResizeObserver(() => {
        if (!containerRef.value || !rendererManager || !cameraManager) return
        const rect = containerRef.value.getBoundingClientRect()
        rendererManager.resize(rect.width, Math.max(1, rect.height))
        cameraManager.updateAspect(rect.width, Math.max(1, rect.height))
    })
    resizeObserver.observe(containerRef.value)
    canvasRef.value.addEventListener('click', onClick)
    running = true
    animate()
    void loadAssets()
}

function animate() {
    if (!running) return
    animFrameId = requestAnimationFrame(animate)
    controlsManager?.update()
    if (cameraManager && lightManager) lightManager.updateFromCamera(cameraManager.camera)
    if (rendererManager && sceneManager && cameraManager) {
        rendererManager.render(sceneManager.scene, cameraManager.camera)
    }
}

function disposeScene() {
    sectionFillManager?.dispose()
    sectionFillManager = null
    for (const group of loadedGroups.splice(0)) {
        sceneManager?.geoRoot.remove(group)
        group.traverse(child => {
            const mesh = child as THREE.Mesh
            if (mesh.geometry) mesh.geometry.dispose()
            const material = mesh.material as THREE.Material | THREE.Material[] | undefined
            if (Array.isArray(material)) material.forEach(item => item.dispose())
            else material?.dispose()
        })
    }
}

function disposeAll() {
    loadToken += 1
    abortController?.abort()
    abortController = null
    running = false
    cancelAnimationFrame(animFrameId)
    resizeObserver?.disconnect()
    resizeObserver = null
    canvasRef.value?.removeEventListener('click', onClick)
    disposeScene()
    controlsManager?.dispose()
    controlsManager = null
    rendererManager?.dispose()
    rendererManager = null
    sceneManager?.dispose()
    sceneManager = null
    cameraManager = null
    lightManager = null
}

function applyTheme() {
    if (!rendererManager || !sceneManager) return
    if (props.theme === 'paper') {
        // 论文白底：关闭色调映射，保证导出图四角为纯 #FFFFFF
        rendererManager.renderer.toneMapping = THREE.NoToneMapping
        rendererManager.renderer.setClearColor(0xffffff, 1)
        sceneManager.setBackground('#ffffff')
    } else {
        rendererManager.renderer.toneMapping = THREE.ACESFilmicToneMapping
        rendererManager.renderer.setClearColor(0x070c15, 1)
        sceneManager.setBackground('#070c15')
    }
}

// ==================== 资产加载 ====================

async function loadAssets() {
    if (!sceneManager) return
    const token = ++loadToken
    abortController?.abort()
    abortController = new AbortController()
    disposeScene()
    error.value = ''
    loading.value = true
    progress.value = { loaded: 0, total: stratumAssets.value.length, name: '' }

    if (!props.version?.id || !stratumAssets.value.length) {
        loading.value = false
        error.value = props.version
            ? '当前版本没有登记模型资产，无法渲染三维模型。'
            : '尚未解析到 READY 版本，无法加载模型。'
        emit('error', error.value)
        return
    }

    const verticalScale = props.version.displayZScale ?? 20
    const loader = new StratumModelLoader()
    let firstError = ''
    for (const asset of stratumAssets.value) {
        if (token !== loadToken) return
        progress.value = { loaded: progress.value.loaded, total: stratumAssets.value.length, name: asset.name }
        emit('progress', { ...progress.value })
        const item: ModelItem = {
            id: asset.id,
            name: asset.name,
            type: 'stratum',
            version: 'current',
            format: 'glb',
            description: asset.code,
            fileName: `${asset.code}.glb`,
            fileUrl: '',
            metadata: {
                code: asset.code,
                layer_index: asset.layerIndex,
                color_hex: asset.colorHex || undefined,
                local_coordinates: true,
                vertical_scale: verticalScale,
                origin_m: props.version.originM ?? null,
                java_asset: true,
                shared_geometry: asset.sharedGeometry,
            },
        }
        try {
            const buffer = await fetchJavaAssetFile(asset.id, String(props.version.id), 'render', abortController.signal)
            if (token !== loadToken) return
            const group = await loader.loadFromArrayBuffer(buffer, item)
            if (token !== loadToken) {
                group.traverse(child => {
                    const mesh = child as THREE.Mesh
                    mesh.geometry?.dispose()
                })
                return
            }
            group.userData.assetCode = asset.code
            group.userData.assetName = asset.name
            // 论文/总览都用真实 20× 竖向比例，不再叠加额外倍率
            group.scale.z = verticalScale
            group.updateMatrixWorld(true)
            setGroupEdges(group, props.showEdges)
            if (props.clipSection) applySectionClipping(group)
            sceneManager.geoRoot.add(group)
            loadedGroups.push(group)
            progress.value = { loaded: loadedGroups.length, total: stratumAssets.value.length, name: asset.name }
            emit('progress', { ...progress.value })
        } catch (err) {
            if (token !== loadToken) return
            if ((err as Error)?.name === 'AbortError') return
            firstError = firstError || `${asset.name}：${(err as Error)?.message || String(err)}`
        }
    }
    if (token !== loadToken) return
    loading.value = false
    if (!loadedGroups.length) {
        error.value = firstError || '模型资产加载失败。'
        emit('error', error.value)
        return
    }
    syncSectionFill()
    if (props.camera) applyCamera(props.camera)
    else fit()
    // P6f：ready 必须等首个完整绘制帧完成（固定机位 + 填充面 + 渲染已提交），
    // 脚本 API 的 ready() 才能保证随后导出的画面与预览一致。
    if (rendererManager && sceneManager && cameraManager) {
        rendererManager.render(sceneManager.scene, cameraManager.camera)
        await waitForPaintFrames(2)
    }
    if (token !== loadToken) return
    emit('ready')
}

/** 等待若干次浏览器绘制帧（含rAF），保证 WebGL 画面已提交到画布。 */
function waitForPaintFrames(count = 2): Promise<void> {
    return new Promise(resolve => {
        let left = Math.max(1, count)
        const step = () => {
            left -= 1
            if (left <= 0) resolve()
            else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    })
}

/** 把 B—B′ 裁剪面写入模型材质；填充面自身不裁剪（它就在剖切平面上） */
function applySectionClipping(group: THREE.Object3D) {
    group.traverse(child => {
        const object = child as THREE.Mesh
        const material = object.material as THREE.Material | THREE.Material[] | undefined
        if (!material) return
        const list = Array.isArray(material) ? material : [material]
        for (const item of list) {
            const target = item as THREE.Material & { clippingPlanes?: THREE.Plane[] | null }
            if (!('clippingPlanes' in target)) continue
            target.clippingPlanes = [SECTION_CLIP_PLANE]
            target.needsUpdate = true
        }
    })
}

/** 按剖面结果构建三维填充面（与工作台 SectionFillManager 同一实现） */
function syncSectionFill() {
    if (!sceneManager) return
    sectionFillManager?.dispose()
    sectionFillManager = null
    const result = props.section
    const origin = props.version?.originM
    if (!result || !origin) return
    try {
        sectionFillManager = new SectionFillManager(sceneManager)
        sectionFillManager.build(result, {
            x: origin.x,
            y: origin.y,
            z: origin.z,
            displayZScale: props.version?.displayZScale ?? 20,
        }, 'java')
    } catch (err) {
        // 剖面填充失败不影响 8 对象主图；错误交给页面判断是否提示
        console.warn('[ModelStage] 剖面填充面构建失败', err)
        sectionFillManager = null
    }
}

function setGroupEdges(group: THREE.Object3D, visible: boolean) {
    group.traverse(child => {
        const line = child as THREE.LineSegments
        if (line.isLineSegments) line.visible = visible
    })
}

// ==================== 相机 ====================

/** 自动取景：把全部已加载模型放进视口 */
function fit() {
    if (!cameraManager || !controlsManager || !sceneManager) return
    const box = new THREE.Box3().setFromObject(sceneManager.geoRoot)
    if (box.isEmpty()) return
    const result = cameraManager.fitToBox(box)
    if (!result) return
    cameraManager.camera.near = result.near
    cameraManager.camera.far = result.far
    cameraManager.camera.updateProjectionMatrix()
    controlsManager.setDistanceLimits(result.fitDistance * 0.05, result.fitDistance * 8)
    cameraManager.camera.position.copy(result.position)
    controlsManager.controls.target.copy(result.center)
    controlsManager.controls.update()
}

/** 视角预设：等轴 / 正视（北） / 俯视；都在当前包围盒上重新计算 */
function applyPreset(name: 'iso' | 'front' | 'top') {
    if (!cameraManager || !controlsManager || !sceneManager) return
    const box = new THREE.Box3().setFromObject(sceneManager.geoRoot)
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const radius = Math.max(size.x, size.y, size.z)
    const distance = Math.max(radius * 1.6, 500)
    if (name === 'top') {
        cameraManager.camera.position.set(center.x, center.y + distance, center.z + 0.001)
        cameraManager.camera.up.set(0, 0, -1)
    } else if (name === 'front') {
        cameraManager.camera.position.set(center.x, center.y + radius * 0.15, center.z + distance)
        cameraManager.camera.up.set(0, 1, 0)
    } else {
        cameraManager.camera.position.set(center.x + distance * 0.62, center.y + distance * 0.5, center.z + distance * 0.62)
        cameraManager.camera.up.set(0, 1, 0)
    }
    controlsManager.controls.target.copy(center)
    controlsManager.controls.update()
}

/** 应用论文预设的固定相机（工程/世界坐标，来自 presets.ts） */
function applyCamera(camera: { position: [number, number, number]; target: [number, number, number]; fov?: number; near?: number; far?: number }) {
    if (!cameraManager || !controlsManager || !sceneManager) return
    const fov = typeof camera.fov === 'number' ? camera.fov : cameraManager.fov
    cameraManager.perspective.fov = fov
    if (typeof camera.near === 'number') cameraManager.camera.near = camera.near
    if (typeof camera.far === 'number') cameraManager.camera.far = camera.far

    const box = new THREE.Box3().setFromObject(sceneManager.geoRoot)
    if (box.isEmpty()) {
        cameraManager.camera.position.set(...camera.position)
        controlsManager.controls.target.set(...camera.target)
        controlsManager.controls.update()
        return
    }
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    // 预设只固定“观察方向”，距离按当前模型包围盒重新计算：
    // 12-04 包的局部坐标不以 (0,0,0) 为中心，直接照抄绝对机位会拍到模型边缘。
    const direction = new THREE.Vector3(
        camera.position[0] - camera.target[0],
        camera.position[1] - camera.target[1],
        camera.position[2] - camera.target[2],
    )
    if (direction.lengthSq() < 1e-6) direction.set(0, 0.35, 1)
    direction.normalize()
    const vFov = THREE.MathUtils.degToRad(fov)
    const aspect = Math.max(cameraManager.perspective.aspect, 0.1)
    const fitHeight = (size.y / 2) / Math.tan(vFov / 2)
    const fitWidth = (size.x / 2) / (Math.tan(vFov / 2) * aspect)
    const distance = Math.max(fitHeight, fitWidth) * 1.18
    cameraManager.camera.position.copy(center).add(direction.multiplyScalar(distance))
    cameraManager.camera.up.set(0, 1, 0)
    cameraManager.camera.updateProjectionMatrix()
    controlsManager.controls.target.copy(center)
    controlsManager.controls.update()
}

/** 当前相机（取证/provenance） */
function getCameraState() {
    if (!cameraManager || !controlsManager) return null
    const camera = cameraManager.perspective
    return {
        type: 'perspective' as const,
        projection: 'perspective' as const,
        aspect: camera.aspect,
        position: [camera.position.x, camera.position.y, camera.position.z] as [number, number, number],
        target: [controlsManager.controls.target.x, controlsManager.controls.target.y, controlsManager.controls.target.z] as [number, number, number],
        fov: camera.fov,
        near: camera.near,
        far: camera.far,
    }
}

/**
 * 世界坐标 → 归一化屏幕坐标（0..1，左上原点）。
 * 论文图 5-5 的 P1/P2 标注需要与 3D 导出图共用同一相机，因此不读 DOM 尺寸，
 * 只输出比例；导出时再乘以目标像素尺寸。
 */
function projectToNormalized(point: [number, number, number]): { x: number; y: number; visible: boolean } {
    if (!cameraManager) return { x: 0, y: 0, visible: false }
    const vector = new THREE.Vector3(point[0], point[1], point[2]).project(cameraManager.camera)
    return {
        x: (vector.x + 1) / 2,
        y: (1 - vector.y) / 2,
        visible: vector.z >= -1 && vector.z <= 1,
    }
}

// ==================== 2× 超采样导出 ====================

/**
 * 导出 PNG（P6）：1920×1080 逻辑预览，按 preset.output 3840×2160 输出。
 * 先用 RendererManager 以 2× 超采样渲染 7680×4320，再高质量下采样到目标尺寸；
 * 白底不透明，四角纯 #FFFFFF。
 */
async function capturePng(width = 3840, height = 2160, pixelRatio = 2): Promise<string | null> {
    if (!rendererManager || !cameraManager || !sceneManager) return null
    const camera = cameraManager.perspective
    const prevAspect = camera.aspect
    // 逻辑预览固定 16:9，保证构图与 1920×1080 预览一致
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    rendererManager.render(sceneManager.scene, camera)
    const background = props.theme === 'paper' ? '#ffffff' : '#070c15'
    const dataUrl = await rendererManager.capturePngSupersampled(width, height, pixelRatio, background)
    camera.aspect = prevAspect
    camera.updateProjectionMatrix()
    // 恢复后立即重绘一帧，避免页面短暂停在导出构图
    rendererManager.render(sceneManager.scene, camera)
    return dataUrl
}

// ==================== 交互 ====================

const raycaster = new THREE.Raycaster()
function onClick(event: MouseEvent) {
    if (!canvasRef.value || !canvasRef.value.parentElement || !sceneManager) return
    const rect = canvasRef.value.getBoundingClientRect()
    const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(pointer, cameraManager!.camera)
    const hits = raycaster.intersectObjects(sceneManager.geoRoot.children, true)
    for (const hit of hits) {
        let node: THREE.Object3D | null = hit.object
        while (node && !node.userData?.assetCode) node = node.parent
        if (node?.userData?.assetCode) {
            emit('select', String(node.userData.assetCode))
            return
        }
    }
}

function setEdgesVisible(visible: boolean) {
    for (const group of loadedGroups) setGroupEdges(group, visible)
}

watch(() => props.showEdges, visible => setEdgesVisible(visible))
watch(() => props.camera, camera => { if (camera) applyCamera(camera) }, { deep: true })
watch(() => props.theme, () => {
    applyTheme()
    if (props.camera) applyCamera(props.camera)
})
watch(() => props.interactive, enabled => { if (controlsManager) controlsManager.controls.enabled = enabled })
// 版本/资产变化：整批释放并重载；token 保证迟到 GLB 不进新场景
watch(() => [props.version?.id, stratumAssets.value.map(item => item.id).join(',')] as const, () => {
    void loadAssets()
})

onMounted(init)
onUnmounted(disposeAll)

defineExpose({
    fit,
    applyPreset,
    applyCamera,
    getCameraState,
    projectToNormalized,
    capturePng,
    setEdgesVisible,
    reload: loadAssets,
    isReady: () => !loading.value && !error.value && loadedGroups.length > 0,
})
</script>

<style scoped>
.model-stage {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
}

.model-stage.is-dark {
    background: radial-gradient(720px 440px at 50% 44%, rgba(35, 66, 98, .45), transparent 66%), #070c15;
}

.model-stage.is-paper {
    background: #ffffff;
}

.stage-canvas {
    display: block;
    width: 100%;
    height: 100%;
}

.stage-loading,
.stage-error {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    pointer-events: none;
}

.stage-loading b,
.stage-error b {
    font-size: 13px;
    font-weight: 600;
}

.stage-loading small,
.stage-error small {
    font-size: 10px;
    color: #7c93ab;
    font-family: 'JetBrains Mono', Consolas, monospace;
}

.is-paper .stage-loading b,
.is-paper .stage-error b { color: #111111; }
.is-paper .stage-loading small,
.is-paper .stage-error small { color: #555555; }

.spinner {
    width: 22px;
    height: 22px;
    border: 2px solid rgba(87, 222, 244, .25);
    border-top-color: #57def4;
    border-radius: 50%;
    animation: spin .8s linear infinite;
}

@keyframes spin { to { transform: rotate(360deg); } }

@media (prefers-reduced-motion: reduce) {
    .spinner { animation: none; }
}
</style>
