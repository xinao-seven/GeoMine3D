import * as THREE from 'three'
import { downsampleDataUrl } from '@/capture/imageExport'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass'
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass'

export class RendererManager {
    readonly renderer: THREE.WebGLRenderer
    private composer: EffectComposer
    private renderPass: RenderPass
    private outlinePass: OutlinePass
    private outputPass: OutputPass

    constructor(canvas: HTMLCanvasElement) {
        this.renderer = new THREE.WebGLRenderer({
            canvas,
            // 开启抗锯齿，减轻模型边缘锯齿感（会带来少量性能开销）
            antialias: true,
            // 不使用透明画布，避免额外的合成成本
            alpha: false,
            logarithmicDepthBuffer: true,  // 解决大尺度模型 z-fighting
        })
        // 适配高 DPI 屏，保证画面清晰度
        this.renderer.setPixelRatio(window.devicePixelRatio)
        // 启用阴影能力，具体投影与接收由材质/光源/物体单独控制
        this.renderer.shadowMap.enabled = true
        // 柔和阴影采样，边缘更平滑
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
        // 输出到 sRGB，和大多数贴图/显示设备色域一致
        this.renderer.outputColorSpace = THREE.SRGBColorSpace
        // 胶片式色调映射，压缩高亮区域避免过曝
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping
        // 曝光强度，1.0 表示使用基准曝光
        this.renderer.toneMappingExposure = 1.0
        // 全局裁剪面容器，配合剖切工具动态写入
        this.renderer.clippingPlanes = []
        // 默认关闭局部裁剪，避免影响普通渲染路径
        this.renderer.localClippingEnabled = false

        const initWidth = Math.max(canvas.clientWidth || 1, 1)
        const initHeight = Math.max(canvas.clientHeight || 1, 1)

        this.composer = new EffectComposer(this.renderer)
        this.renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera())
        this.outlinePass = new OutlinePass(
            new THREE.Vector2(initWidth, initHeight),
            new THREE.Scene(),
            new THREE.PerspectiveCamera()
        )

        this.outlinePass.edgeStrength = 4.2
        this.outlinePass.edgeGlow = 0.25
        this.outlinePass.edgeThickness = 1.6
        this.outlinePass.pulsePeriod = 0
        this.outlinePass.visibleEdgeColor.set(0x00d8ff)
        this.outlinePass.hiddenEdgeColor.set(0x1d4068)
        this.outputPass = new OutputPass()

        this.composer.addPass(this.renderPass)
        this.composer.addPass(this.outlinePass)
        this.composer.addPass(this.outputPass)
        this.composer.setSize(initWidth, initHeight)
    }

    // 更新渲染器输出尺寸。
    resize(width: number, height: number) {
        this.renderer.setSize(width, height)
        this.composer.setSize(width, height)
        this.outlinePass.setSize(width, height)
    }

    // 执行单帧渲染。
    render(scene: THREE.Scene, camera: THREE.Camera) {
        this.renderPass.scene = scene
        this.renderPass.camera = camera
        this.outlinePass.renderScene = scene
        this.outlinePass.renderCamera = camera
        this.composer.render()
    }

    /**
     * 以指定绘制缓冲尺寸渲染一帧并导出 PNG dataURL（论文截图 2× 超采样用）。
     *
     * 为什么不能直接用 domElement.toDataURL()：
     * - 画布尺寸受容器与 devicePixelRatio 影响，无法保证 3840×2160；
     * - 这里临时把 pixelRatio 固定为 1、按传入的物理尺寸渲染，导出后恢复原尺寸，
     *   因此页面上的视口不会发生可见变化。
     * 调用方负责在调用前设定相机宽高比，并在调用后恢复/重绘。
     */
    capturePng(width: number, height: number): string {
        const prevSize = this.renderer.getSize(new THREE.Vector2())
        const prevRatio = this.renderer.getPixelRatio()
        try {
            this.renderer.setPixelRatio(1)
            this.renderer.setSize(width, height, false)
            this.composer.setSize(width, height)
            this.outlinePass.setSize(width, height)
            this.composer.render()
            return this.renderer.domElement.toDataURL('image/png')
        } finally {
            this.renderer.setPixelRatio(prevRatio)
            this.renderer.setSize(prevSize.x, prevSize.y, false)
            this.composer.setSize(prevSize.x, prevSize.y)
            this.outlinePass.setSize(prevSize.x, prevSize.y)
        }
    }

    /**
     * P6 出图：按 outputWidth×outputHeight 目标输出，以 supersample 倍超采样渲染后下采样。
     *
     * 调用前须已设好相机宽高比并完成一次 render；capturePng 内部会按原始尺寸重绘后恢复视口。
     */
    async capturePngSupersampled(
        outputWidth: number,
        outputHeight: number,
        supersample = 2,
        background = '#ffffff',
    ): Promise<string> {
        const factor = Math.max(1, Number(supersample) || 1)
        const rawWidth = Math.round(outputWidth * factor)
        const rawHeight = Math.round(outputHeight * factor)
        const raw = this.capturePng(rawWidth, rawHeight)
        if (factor <= 1) return raw
        return downsampleDataUrl(raw, outputWidth, outputHeight, background)
    }

    // 控制描边是否参与后处理。
    setOutlineEnabled(enabled: boolean) {
        this.outlinePass.enabled = enabled
    }

    // 设置描边选中对象集合。
    setOutlineSelectedObjects(objects: THREE.Object3D[]) {
        this.outlinePass.selectedObjects = objects
    }

    // 释放 WebGL 渲染资源。
    dispose() {
        this.composer.dispose()
        this.renderer.dispose()
    }
}
