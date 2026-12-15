import * as THREE from 'three'
import type { SceneManager } from '../core/SceneManager'
import { ResourceTracker } from '../core/ResourceTracker'
import type { SectionPoint2 } from '@/types'

/** 剖面线端点手柄（A=起点，B=终点）或整线平移手柄（P6d） */
export type SectionEndpoint = 'A' | 'B'
export type SectionDragHandle = SectionEndpoint | 'MOVE'

/** 剖面线显示所需的工程原点（与填充面共用同一份基准） */
export interface SectionLineOrigin {
    x: number
    y: number
    z: number
    /** catalog 建议的竖向显示倍率（通常 20），线框与填充面同尺度 */
    displayZScale: number
}

/** 剖面线管理器依赖的场景上下文（全部由 SceneCanvas 注入，管理器不反向依赖组件） */
export interface SectionLineContext {
    sceneManager: SceneManager
    camera: THREE.Camera
    renderer: THREE.WebGLRenderer
    domElement: HTMLElement
    /** OrbitControls；拖动端点时需要临时禁用 */
    controls: { enabled: boolean }
    /** 当前填充面定位基准；没有项目/夹具原点时返回 null */
    getOrigin: () => SectionLineOrigin | null
    /** 已加载的模型根节点（剖面保留侧裁剪作用在它们的材质上） */
    getModelRoots: () => THREE.Object3D[]
}

export interface SectionLineCallbacks {
    /** 端点变化（phase=drag 为拖动中，end 为松手/最后一帧） */
    onLineChange: (a: SectionPoint2, b: SectionPoint2, phase: 'drag' | 'end') => void
}

/**
 * 剖面线管理器（F3）。
 *
 * 职责边界：引擎的场景/相机/控制器/拾取复用既有实现；本类只新增
 * “在三维里显示并拖动 A—B 剖面线 + 按保留侧裁剪模型”这一能力。
 *
 * 关键实现约定：
 * - 端点保存的是项目 CRS 真实坐标（与 W4-01 请求、书签契约一致）；
 *   显示时减去工程原点，竖向乘 displayZScale，与 SectionFillManager 同尺度。
 * - 剖面平面是竖直面：法向水平、z 分量为 0；保留侧按 A→B 的左/右法向定义。
 * - 保留侧裁剪用“材质局部裁剪平面”（世界坐标），只作用于已加载模型，
 *   不裁剪剖面填充面本身，因此切开模型后仍能看到填充的剖面。
 * - 拖动时先更新线和裁剪面（本地即时），再由宿主节流发起剖面请求，
 *   保证三维裁剪与二维剖面在视觉上同步推进。
 */
export class SectionLineManager {
    private context: SectionLineContext
    private callbacks: SectionLineCallbacks
    private resources = new ResourceTracker()

    private root: THREE.Group | null = null
    private lineObject: THREE.Line | null = null
    private appliedLineObject: THREE.Line | null = null
    private planeMesh: THREE.Mesh | null = null
    private handleMeshes: Record<SectionEndpoint, THREE.Mesh> | null = null
    private moveHandle: THREE.Mesh | null = null
    private cursorLine: THREE.Line | null = null
    private cursorMarker: THREE.Mesh | null = null
    private labels: THREE.Sprite[] = []

    private origin: SectionLineOrigin | null = null
    private a: SectionPoint2 = { x: 0, y: 0 }
    private b: SectionPoint2 = { x: 1, y: 0 }
    /** 已算响应自身几何（与目标线分离，旧图/填充留在已算位置） */
    private appliedA: SectionPoint2 | null = null
    private appliedB: SectionPoint2 | null = null
    /** 三维里程游标：沿剖线竖线 + 选层交点标记 */
    private cursorS: number | null = null
    private cursorTopM: number | null = null
    private cursorBottomM: number | null = null
    private retainedSide: 'LEFT' | 'RIGHT' = 'LEFT'
    private zMinM = 0
    private zMaxM = 100

    private active = false
    private dragging: SectionDragHandle | null = null
    private dragStart: { a: SectionPoint2; b: SectionPoint2 } | null = null
    private dragRefEng: SectionPoint2 | null = null
    private suppressClickUntil = 0

    private raycaster = new THREE.Raycaster()
    private pointerNdc = new THREE.Vector2()
    private dragPlaneWorld = new THREE.Plane()
    private worldClipPlane = new THREE.Plane()
    private tmpVector = new THREE.Vector3()
    private zLocal = 0

    /** 模型材质 → 原始裁剪平面（关闭时精确还原，避免污染其它工具） */
    private clippedMaterials = new Map<THREE.Material, THREE.Plane[] | null>()
    /** 是否已把当前保留侧平面挂到全部模型材质上（拖动时无需重复遍历） */
    private clippingApplied = false
    /** 2D 模式只显示/拖线，不把剖面裁切加到模型材质上。 */
    clippingEnabled = true

    constructor(context: SectionLineContext, callbacks: SectionLineCallbacks) {
        this.context = context
        this.callbacks = callbacks
    }

    /** 透视/正交切换后更新投影相机。 */
    setCamera(camera: THREE.Camera) {
        this.context.camera = camera
    }

    /** 首次激活：建显示对象并挂事件；重复调用只同步状态 */
    activate() {
        if (this.active) {
            this.applyAll()
            return
        }
        this.active = true
        this.buildVisuals()
        this.dom().addEventListener('pointerdown', this.onPointerDown, true)
        this.dom().addEventListener('pointermove', this.onPointerMove, true)
        this.dom().addEventListener('pointerup', this.onPointerUp, true)
        this.dom().addEventListener('pointercancel', this.onPointerCancel, true)
        this.dom().addEventListener('click', this.onClickCapture, true)
        this.applyAll()
    }

    /** 关闭：恢复模型材质裁剪并释放显示对象 */
    deactivate() {
        if (!this.active) return
        this.active = false
        this.dragging = null
        this.context.controls.enabled = true
        this.dom().removeEventListener('pointerdown', this.onPointerDown, true)
        this.dom().removeEventListener('pointermove', this.onPointerMove, true)
        this.dom().removeEventListener('pointerup', this.onPointerUp, true)
        this.dom().removeEventListener('pointercancel', this.onPointerCancel, true)
        this.dom().removeEventListener('click', this.onClickCapture, true)
        this.dom().style.cursor = ''
        this.restoreClipping()
        this.disposeVisuals()
    }

    /** 更新剖面线与保留侧（由 store 同步；拖动时值相同即为空操作） */
    setLine(a: SectionPoint2, b: SectionPoint2) {
        if (a.x === this.a.x && a.y === this.a.y && b.x === this.b.x && b.y === this.b.y) return
        this.a = { x: a.x, y: a.y }
        this.b = { x: b.x, y: b.y }
        if (this.active) this.applyAll()
    }

    setRetainedSide(side: 'LEFT' | 'RIGHT') {
        if (side === this.retainedSide) return
        this.retainedSide = side
        if (this.active) this.applyAll()
    }

    /** 原点或剖面标高范围变化（首次加载/切项目/重建填充面） */
    updateFrame(origin: SectionLineOrigin | null, zRangeM?: [number, number] | null) {
        this.origin = origin
        if (zRangeM && Number.isFinite(zRangeM[0]) && Number.isFinite(zRangeM[1])) {
            this.zMinM = zRangeM[0]
            this.zMaxM = zRangeM[1]
        }
        if (this.active) this.applyAll()
    }

    /** 新模型加载后重新套用保留侧裁剪 */
    refreshModels() {
        if (!this.active) return
        this.restoreClipping()
        this.clippingApplied = false
        this.applyClipping()
    }

    /** geoRoot 旋转/倍率等场景变换后重算世界裁剪平面 */
    refreshPlane() {
        if (!this.active) return
        this.updateClipPlane()
        this.clippingApplied = false
        this.applyClipping()
    }

    /** 当前端点世界坐标（自动化脚本投影屏幕坐标用） */
    getEndpointWorldPosition(which: SectionEndpoint): THREE.Vector3 | null {
        if (!this.origin) return null
        const point = which === 'A' ? this.a : this.b
        return this.context.sceneManager.geoRoot.localToWorld(
            this.localPoint(point, this.zLocal),
        )
    }

    /**
     * 端点屏幕坐标（CSS 像素，已加画布 rect 偏移）。
     * 供 CDP 自动化真实派发鼠标事件；也方便人工排查。
     */
    getEndpointScreenPosition(which: SectionEndpoint): { x: number; y: number } | null {
        const world = this.getEndpointWorldPosition(which)
        if (!world) return null
        const ndc = world.clone().project(this.context.camera)
        const rect = this.dom().getBoundingClientRect()
        return {
            x: rect.left + ((ndc.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - ndc.y) / 2) * rect.height,
        }
    }

    /** 状态快照（远程控制桥/验证脚本断言） */
    getInfo() {
        const normal = this.worldClipPlane.normal
        return {
            active: this.active,
            dragging: this.dragging,
            handleCount: this.handleMeshes ? Object.keys(this.handleMeshes).length : 0,
            moveHandleVisible: Boolean(this.moveHandle?.visible),
            planeVisible: Boolean(this.planeMesh?.visible),
            retainedSide: this.retainedSide,
            a: { ...this.a },
            b: { ...this.b },
            appliedA: this.appliedA ? { ...this.appliedA } : null,
            appliedB: this.appliedB ? { ...this.appliedB } : null,
            cursorS: this.cursorS,
            cursorTopM: this.cursorTopM,
            cursorBottomM: this.cursorBottomM,
            cursorVisible: Boolean(this.cursorLine?.visible),
            lengthM: Math.hypot(this.b.x - this.a.x, this.b.y - this.a.y),
            zLocal: this.zLocal,
            origin: this.origin ? { ...this.origin } : null,
            clipMaterialCount: this.clippedMaterials.size,
            clipPlane: {
                normal: { x: normal.x, y: normal.y, z: normal.z },
                constant: this.worldClipPlane.constant,
            },
        }
    }

    /** 整线平移手柄屏幕坐标（自动化拖动整线用） */
    getWholeLineScreenPosition(): { x: number; y: number } | null {
        if (!this.origin || !this.moveHandle) return null
        const world = this.context.sceneManager.geoRoot.localToWorld(this.moveHandle.position.clone())
        const ndc = world.clone().project(this.context.camera)
        const rect = this.dom().getBoundingClientRect()
        return {
            x: rect.left + ((ndc.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - ndc.y) / 2) * rect.height,
        }
    }

    /** 设置已算响应自身的 A/B（填充面位置），目标线不同时另画参考虚线 */
    setAppliedLine(a: SectionPoint2 | null, b: SectionPoint2 | null) {
        if (a && b) {
            if (this.appliedA && this.appliedB
                && this.appliedA.x === a.x && this.appliedA.y === a.y
                && this.appliedB.x === b.x && this.appliedB.y === b.y) return
            this.appliedA = { x: a.x, y: a.y }
            this.appliedB = { x: b.x, y: b.y }
        } else {
            if (!this.appliedA && !this.appliedB) return
            this.appliedA = null
            this.appliedB = null
        }
        if (this.active) this.applyAll()
    }

    /** 三维里程游标（s 沿已算剖线；top/bottom 为选层区间标高） */
    setCursor(s: number | null, topM: number | null = null, bottomM: number | null = null) {
        const nextS = typeof s === 'number' && Number.isFinite(s) ? s : null
        const changed = this.cursorS !== nextS || this.cursorTopM !== topM || this.cursorBottomM !== bottomM
        this.cursorS = nextS
        this.cursorTopM = topM
        this.cursorBottomM = bottomM
        if (changed && this.active) this.applyAll()
    }

    // ==================== 显示对象 ====================

    private dom(): HTMLElement {
        return this.context.domElement
    }

    private buildVisuals() {
        const group = new THREE.Group()
        group.name = '__section_line_root__'
        group.userData.sectionLineVisual = true

        const lineMaterial = new THREE.LineBasicMaterial({
            color: 0xffb257,
            transparent: true,
            opacity: 0.95,
            depthTest: false,
            depthWrite: false,
        })
        const lineGeometry = new THREE.BufferGeometry()
        lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
        const lineObject = new THREE.Line(lineGeometry, lineMaterial)
        lineObject.renderOrder = 996
        lineObject.frustumCulled = false
        group.add(lineObject)

        // 已算剖面位置参考线（与目标虚线分离）：目标≠已算时旧填充留在响应自身 A/B
        const appliedGeometry = new THREE.BufferGeometry()
        appliedGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
        const appliedMaterial = new THREE.LineDashedMaterial({
            color: 0x7cf0d2,
            transparent: true,
            opacity: 0.9,
            depthTest: false,
            depthWrite: false,
            dashSize: 180,
            gapSize: 120,
        })
        const appliedLineObject = new THREE.Line(appliedGeometry, appliedMaterial)
        appliedLineObject.renderOrder = 997
        appliedLineObject.frustumCulled = false
        appliedLineObject.visible = false
        group.add(appliedLineObject)

        // 三维里程游标：沿剖线竖直参考线 + 选层交点标记
        const cursorGeometry = new THREE.BufferGeometry()
        cursorGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
        const cursorMaterial = new THREE.LineBasicMaterial({
            color: 0xf4c46b, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false,
        })
        const cursorLine = new THREE.Line(cursorGeometry, cursorMaterial)
        cursorLine.renderOrder = 998
        cursorLine.frustumCulled = false
        cursorLine.visible = false
        group.add(cursorLine)

        const cursorMarker = new THREE.Mesh(
            new THREE.SphereGeometry(1, 16, 12),
            new THREE.MeshBasicMaterial({ color: 0xf4c46b, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }),
        )
        cursorMarker.renderOrder = 1001
        cursorMarker.frustumCulled = false
        cursorMarker.visible = false
        group.add(cursorMarker)

        // 半透明竖直剖面片：让“切在哪里”在三维里一眼可见
        const planeGeometry = new THREE.PlaneGeometry(1, 1)
        const planeMaterial = new THREE.MeshBasicMaterial({
            color: 0x66ccee,
            transparent: true,
            opacity: 0.075,
            side: THREE.DoubleSide,
            depthWrite: false,
        })
        const planeMesh = new THREE.Mesh(planeGeometry, planeMaterial)
        planeMesh.renderOrder = 995
        planeMesh.frustumCulled = false
        group.add(planeMesh)

        const handleMaterial = new THREE.MeshBasicMaterial({
            color: 0x00d8ff,
            transparent: true,
            opacity: 0.96,
            depthTest: false,
            depthWrite: false,
        })
        const makeHandle = (label: SectionEndpoint) => {
            const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), handleMaterial.clone())
            mesh.userData.sectionEndpoint = label
            mesh.userData.sectionLineVisual = true
            mesh.renderOrder = 999
            mesh.frustumCulled = false
            group.add(mesh)
            return mesh
        }
        const handleMeshes = { A: makeHandle('A'), B: makeHandle('B') }

        // 整线平移手柄：与端点手柄分开管理（保持 handleCount=2 的 F3 断言）
        const moveMesh = new THREE.Mesh(
            new THREE.OctahedronGeometry(1, 0),
            new THREE.MeshBasicMaterial({
                color: 0x7cf0d2, transparent: true, opacity: 0.92, depthTest: false, depthWrite: false,
            }),
        )
        moveMesh.userData.sectionEndpoint = 'MOVE'
        moveMesh.userData.sectionLineVisual = true
        moveMesh.renderOrder = 999
        moveMesh.frustumCulled = false
        group.add(moveMesh)
        this.moveHandle = moveMesh

        // A/B 标签用 canvas 贴图 sprite，屏幕尺寸恒定，缩放场景后仍可读
        for (const label of ['A', 'B'] as SectionEndpoint[]) {
            const canvas = document.createElement('canvas')
            canvas.width = 64
            canvas.height = 64
            const ctx = canvas.getContext('2d')
            if (ctx) {
                ctx.fillStyle = 'rgba(6, 16, 24, 0.82)'
                ctx.beginPath()
                ctx.arc(32, 32, 28, 0, Math.PI * 2)
                ctx.fill()
                ctx.strokeStyle = '#00d8ff'
                ctx.lineWidth = 4
                ctx.stroke()
                ctx.fillStyle = '#dff8ff'
                ctx.font = 'bold 34px Bahnschrift, sans-serif'
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(label, 32, 34)
            }
            const texture = new THREE.CanvasTexture(canvas)
            texture.colorSpace = THREE.SRGBColorSpace
            const material = new THREE.SpriteMaterial({
                map: texture,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            })
            const sprite = new THREE.Sprite(material)
            sprite.scale.set(0.075, 0.075, 1)
            sprite.renderOrder = 1000
            sprite.userData.sectionEndpoint = label
            sprite.userData.sectionLineVisual = true
            group.add(sprite)
            this.labels.push(sprite)
        }

        this.context.sceneManager.addObject(group)
        this.root = group
        this.lineObject = lineObject
        this.appliedLineObject = appliedLineObject
        this.cursorLine = cursorLine
        this.cursorMarker = cursorMarker
        this.planeMesh = planeMesh
        this.handleMeshes = handleMeshes

        // ResourceTracker 在 dispose 时统一释放几何/材质
        this.resources.trackObject(group)
    }

    private disposeVisuals() {
        if (this.root) {
            this.context.sceneManager.removeObject(this.root)
            this.resources.releaseObject(this.root)
            this.root.clear()
            this.root = null
        }
        for (const sprite of this.labels) {
            const material = sprite.material as THREE.SpriteMaterial
            material.map?.dispose()
            material.dispose()
        }
        this.labels = []
        this.lineObject = null
        this.appliedLineObject = null
        this.cursorLine = null
        this.cursorMarker = null
        this.moveHandle = null
        this.planeMesh = null
        this.handleMeshes = null
    }

    /** 重新摆放线、端点、剖面片，并同步裁剪平面 */
    private applyAll() {
        if (!this.active || !this.origin) return
        const origin = this.origin
        const displayScale = origin.displayZScale || 1
        const spanM = Math.max(this.zMaxM - this.zMinM, 1)
        // 线放在剖面标高范围顶部以上，避免与填充面/模型重叠
        this.zLocal = (this.zMaxM - origin.z) * displayScale + spanM * displayScale * 0.06 + 40
        const zMidLocal = ((this.zMinM + this.zMaxM) / 2 - origin.z) * displayScale
        const planeHeight = spanM * displayScale * 1.12

        const localA = this.localPoint(this.a, this.zLocal)
        const localB = this.localPoint(this.b, this.zLocal)
        const length = Math.max(localA.distanceTo(localB), 1e-6)
        const handleRadius = THREE.MathUtils.clamp(length * 0.009, 40, 220)

        if (this.lineObject) {
            const pos = this.lineObject.geometry.getAttribute('position') as THREE.BufferAttribute
            pos.setXYZ(0, localA.x, localA.y, localA.z)
            pos.setXYZ(1, localB.x, localB.y, localB.z)
            pos.needsUpdate = true
            this.lineObject.geometry.computeBoundingSphere()
        }

        if (this.handleMeshes) {
            for (const [which, mesh] of Object.entries(this.handleMeshes) as Array<[SectionEndpoint, THREE.Mesh]>) {
                const point = which === 'A' ? localA : localB
                mesh.position.copy(point)
                mesh.scale.setScalar(handleRadius)
            }
        }
        for (const sprite of this.labels) {
            const which = sprite.userData.sectionEndpoint as SectionEndpoint
            const point = which === 'A' ? localA : localB
            // 标签放在端点斜上方，避免遮挡球体
            sprite.position.set(point.x, point.y, point.z + handleRadius * 1.6)
        }

        if (this.moveHandle) {
            // 整线平移手柄放在线中点稍上方
            this.moveHandle.position.set(
                (localA.x + localB.x) / 2,
                (localA.y + localB.y) / 2,
                (localA.z + localB.z) / 2 + handleRadius * 0.05,
            )
            this.moveHandle.scale.setScalar(handleRadius * 0.62)
            this.moveHandle.visible = true
        }

        // 已算响应参考线：目标线平移后旧填充仍在响应自身 A/B
        if (this.appliedLineObject) {
            const appliedA = this.appliedA
            const appliedB = this.appliedB
            const moved = Boolean(appliedA && appliedB && (
                Math.abs(appliedA.x - this.a.x) > 1e-6 || Math.abs(appliedA.y - this.a.y) > 1e-6
                || Math.abs(appliedB.x - this.b.x) > 1e-6 || Math.abs(appliedB.y - this.b.y) > 1e-6))
            if (appliedA && appliedB && moved) {
                const la = this.localPoint(appliedA, this.zLocal)
                const lb = this.localPoint(appliedB, this.zLocal)
                const pos = this.appliedLineObject.geometry.getAttribute('position') as THREE.BufferAttribute
                pos.setXYZ(0, la.x, la.y, la.z)
                pos.setXYZ(1, lb.x, lb.y, lb.z)
                pos.needsUpdate = true
                const appliedLine = this.appliedLineObject
                appliedLine.computeLineDistances()
                appliedLine.geometry.computeBoundingSphere()
                appliedLine.visible = true
            } else {
                this.appliedLineObject.visible = false
            }
        }

        // 三维里程游标：沿已算剖线（无已算结果时沿目标线）竖线 + 选层交点标记
        if (this.cursorLine && this.cursorMarker) {
            const cursorA = this.appliedA ?? this.a
            const cursorB = this.appliedB ?? this.b
            const cdx = cursorB.x - cursorA.x
            const cdy = cursorB.y - cursorA.y
            const cLen = Math.hypot(cdx, cdy)
            if (this.cursorS != null && cLen > 1e-6) {
                const s = THREE.MathUtils.clamp(this.cursorS, 0, cLen)
                const ux = cdx / cLen
                const uy = cdy / cLen
                const engX = cursorA.x + ux * s
                const engY = cursorA.y + uy * s
                const localX = engX - origin.x
                const localY = engY - origin.y
                let zBottom = this.cursorBottomM ?? this.zMinM
                let zTop = this.cursorTopM ?? this.zMaxM
                if (zTop < zBottom) [zBottom, zTop] = [zTop, zBottom]
                if (Math.abs(zTop - zBottom) < 1e-6) { zBottom -= 1; zTop += 1 }
                const lzBottom = (zBottom - origin.z) * displayScale
                const lzTop = (zTop - origin.z) * displayScale
                const cpos = this.cursorLine.geometry.getAttribute('position') as THREE.BufferAttribute
                cpos.setXYZ(0, localX, localY, lzBottom)
                cpos.setXYZ(1, localX, localY, lzTop)
                cpos.needsUpdate = true
                this.cursorLine.geometry.computeBoundingSphere()
                this.cursorLine.visible = true
                this.cursorMarker.position.set(localX, localY, (lzBottom + lzTop) / 2)
                this.cursorMarker.scale.setScalar(Math.max(handleRadius * 0.32, 10))
                this.cursorMarker.visible = true
            } else {
                this.cursorLine.visible = false
                this.cursorMarker.visible = false
            }
        }

        if (this.planeMesh) {
            const mid = localA.clone().add(localB).multiplyScalar(0.5)
            mid.z = zMidLocal
            const dir = localB.clone().sub(localA)
            dir.z = 0
            dir.normalize()
            const up = new THREE.Vector3(0, 0, 1)
            const normal = new THREE.Vector3().crossVectors(dir, up).normalize()
            const basis = new THREE.Matrix4().makeBasis(dir, up, normal)
            this.planeMesh.position.copy(mid)
            this.planeMesh.quaternion.setFromRotationMatrix(basis)
            this.planeMesh.scale.set(length, planeHeight, 1)
            this.planeMesh.visible = true
        }

        this.updateClipPlane()
        this.applyClipping()
    }

    /** 工程坐标 → geoRoot 局部坐标（竖向乘 displayZScale，与填充面一致） */
    private localPoint(point: SectionPoint2, zLocal: number): THREE.Vector3 {
        const origin = this.origin!
        return new THREE.Vector3(point.x - origin.x, point.y - origin.y, zLocal)
    }

    // ==================== 保留侧裁剪 ====================

    private updateClipPlane() {
        if (!this.origin) return
        const origin = this.origin
        const displayScale = origin.displayZScale || 1
        const dx = this.b.x - this.a.x
        const dy = this.b.y - this.a.y
        const length = Math.hypot(dx, dy)
        if (length < 1e-9) return
        const ux = dx / length
        const uy = dy / length
        // A→B 的左法向；保留 LEFT 时法向指向左侧，RIGHT 时反向。
        // three.js 裁剪丢弃 distance<0 的片元，因此保留侧即法向正侧。
        const sign = this.retainedSide === 'LEFT' ? 1 : -1
        const localNormal = new THREE.Vector3(-uy * sign, ux * sign, 0)
        const anchorLocal = new THREE.Vector3(
            this.a.x - origin.x,
            this.a.y - origin.y,
            (this.zMinM - origin.z) * displayScale,
        )
        const geoRoot = this.context.sceneManager.geoRoot
        geoRoot.updateMatrixWorld(true)
        const worldNormal = localNormal.clone().transformDirection(geoRoot.matrixWorld).normalize()
        const worldPoint = geoRoot.localToWorld(anchorLocal.clone())
        this.worldClipPlane.setFromNormalAndCoplanarPoint(worldNormal, worldPoint)
    }

    /**
     * 把保留侧平面挂到已加载模型的每个材质上。
     * 只改局部裁剪平面；剖面填充面不在 modelRoots 里，保持完整可见。
     */
    private applyClipping() {
        if (!this.clippingEnabled) {
            this.restoreClipping()
            return
        }
        // 平面对象在所有材质间共享；拖动只更新 plane 的数值，不需要每帧重遍历/重编译
        if (this.clippingApplied) return
        this.context.renderer.localClippingEnabled = true
        let seen = 0
        for (const root of this.context.getModelRoots()) {
            root.traverse(child => {
                const renderable = child as THREE.Mesh
                const material = renderable.material as THREE.Material | THREE.Material[] | undefined
                if (!material) return
                const list = Array.isArray(material) ? material : [material]
                for (const item of list) {
                    if (!this.clippedMaterials.has(item)) {
                        this.clippedMaterials.set(
                            item,
                            item.clippingPlanes ? [...item.clippingPlanes] : null,
                        )
                    }
                    // 仅在裁剪平面数量变化时需要重新编译着色器
                    const needsRecompile =
                        !item.clippingPlanes ||
                        item.clippingPlanes.length !== 1 ||
                        item.clippingPlanes[0] !== this.worldClipPlane
                    item.clippingPlanes = [this.worldClipPlane]
                    if (needsRecompile) item.needsUpdate = true
                    seen += 1
                }
            })
        }
        // 场景里没有模型时（纯夹具演示）计数为 0，属正常情况
        this.lastClipMaterialScan = seen
        this.clippingApplied = true
    }

    private lastClipMaterialScan = 0

    /** 还原所有材质原来的裁剪平面 */
    private restoreClipping() {
        for (const [material, previous] of this.clippedMaterials) {
            material.clippingPlanes = previous
            material.needsUpdate = true
        }
        this.clippedMaterials.clear()
        this.clippingApplied = false
        this.lastClipMaterialScan = 0
    }

    // ==================== 指针交互 ====================

    private updatePointer(event: PointerEvent) {
        const rect = this.dom().getBoundingClientRect()
        this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
        this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
        this.raycaster.setFromCamera(this.pointerNdc, this.context.camera)
    }

    private pickHandle(): SectionDragHandle | null {
        if (!this.handleMeshes) return null
        const targets: THREE.Object3D[] = Object.values(this.handleMeshes)
        if (this.moveHandle) targets.push(this.moveHandle)
        const hits = this.raycaster.intersectObjects(targets, false)
        if (!hits.length) return null
        for (const hit of hits) {
            const label = hit.object.userData.sectionEndpoint
            if (label === 'A' || label === 'B' || label === 'MOVE') return label
        }
        return null
    }

    /** 指针在剖面高度水平面上的工程坐标落点（整线平移用） */
    private pointerEngineeringOnDragPlane(): SectionPoint2 | null {
        if (!this.origin) return null
        const geoRoot = this.context.sceneManager.geoRoot
        geoRoot.updateMatrixWorld(true)
        const worldUp = new THREE.Vector3(0, 0, 1).transformDirection(geoRoot.matrixWorld).normalize()
        const worldAnchor = geoRoot.localToWorld(new THREE.Vector3(0, 0, this.zLocal))
        this.dragPlaneWorld.setFromNormalAndCoplanarPoint(worldUp, worldAnchor)
        const worldHit = this.raycaster.ray.intersectPlane(this.dragPlaneWorld, this.tmpVector)
        if (!worldHit) return null
        const localHit = geoRoot.worldToLocal(worldHit.clone())
        return { x: localHit.x + this.origin.x, y: localHit.y + this.origin.y }
    }

    private onPointerDown = (event: PointerEvent) => {
        if (!this.active || event.button !== 0) return
        this.updatePointer(event)
        const hit = this.pickHandle()
        if (!hit) return
        // 捕获阶段截断，阻止 OrbitControls 抢走这次按下
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        this.dragging = hit
        this.dragStart = { a: { ...this.a }, b: { ...this.b } }
        this.dragRefEng = hit === 'MOVE' ? this.pointerEngineeringOnDragPlane() : null
        this.context.controls.enabled = false
        this.dom().style.cursor = hit === 'MOVE' ? 'move' : 'grabbing'
        try {
            this.dom().setPointerCapture(event.pointerId)
        } catch {
            // 某些环境（无指针捕获）忽略即可，画布内移动仍可用
        }
    }

    private onPointerMove = (event: PointerEvent) => {
        if (!this.active) return
        if (!this.dragging) {
            this.updatePointer(event)
            const hit = this.pickHandle()
            this.dom().style.cursor = hit === 'MOVE' ? 'move' : (hit ? 'grab' : '')
            return
        }
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        this.updatePointer(event)

        if (this.dragging === 'MOVE') {
            const next = this.pointerEngineeringOnDragPlane()
            if (!next || !this.dragRefEng || !this.dragStart) return
            const dx = next.x - this.dragRefEng.x
            const dy = next.y - this.dragRefEng.y
            this.a = { x: this.dragStart.a.x + dx, y: this.dragStart.a.y + dy }
            this.b = { x: this.dragStart.b.x + dx, y: this.dragStart.b.y + dy }
            this.applyAll()
            this.callbacks.onLineChange({ ...this.a }, { ...this.b }, 'drag')
            return
        }

        // 拖动平面：过当前剖面线高度的水平面（geoRoot 局部 z 平面）
        const next = this.pointerEngineeringOnDragPlane()
        if (!next || !this.origin) return

        const other = this.dragging === 'A' ? this.b : this.a
        // 端点最小间距：避免零长度线导致后端 400 / 法向未定义
        if (Math.hypot(next.x - other.x, next.y - other.y) < 1) return

        if (this.dragging === 'A') this.a = next
        else this.b = next
        this.applyAll()
        this.callbacks.onLineChange({ ...this.a }, { ...this.b }, 'drag')
    }

    private onPointerUp = (event: PointerEvent) => {
        if (!this.dragging) return
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const endpoint = this.dragging
        this.dragging = null
        this.dragStart = null
        this.dragRefEng = null
        this.context.controls.enabled = true
        this.dom().style.cursor = 'grab'
        // 拖动结束后浏览器仍会补一个 click，若不吞掉会触发选中/取消选中
        this.suppressClickUntil = performance.now() + 400
        try {
            this.dom().releasePointerCapture(event.pointerId)
        } catch {
            // 忽略不支持指针捕获的环境
        }
        this.callbacks.onLineChange({ ...this.a }, { ...this.b }, 'end')
        void endpoint
    }

    /** 指针取消（窗口失焦等）还原拖前端点，不提交中间帧。 */
    private onPointerCancel = (event: PointerEvent) => {
        if (!this.dragging) return
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        if (this.dragStart) {
            this.a = { ...this.dragStart.a }
            this.b = { ...this.dragStart.b }
            this.applyAll()
            this.callbacks.onLineChange({ ...this.a }, { ...this.b }, 'end')
        }
        this.dragging = null
        this.dragStart = null
        this.dragRefEng = null
        this.context.controls.enabled = true
        this.dom().style.cursor = ''
        try { this.dom().releasePointerCapture(event.pointerId) } catch { /* 指针已释放 */ }
    }

    /** 吞掉拖动尾随的 click，避免误触发 SelectionManager */
    private onClickCapture = (event: Event) => {
        if (performance.now() < this.suppressClickUntil) {
            event.preventDefault()
            event.stopPropagation()
            event.stopImmediatePropagation()
        }
    }

    /** 模型材质扫描计数（远程控制桥只读） */
    get clippedMaterialCount() {
        return this.lastClipMaterialScan
    }

    dispose() {
        this.deactivate()
    }
}
