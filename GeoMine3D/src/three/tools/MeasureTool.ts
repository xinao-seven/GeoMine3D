import * as THREE from 'three'
import { PickRaycaster } from '@/three/core/bvh'
import {
  worldToEngineering,
  type DisplayOrigin,
  type EngineeringPoint3,
} from '@/three/core/coordinateTransform'

/** 测距读数的坐标基准（由 SceneCanvas 按项目/版本/夹具原点解析后注入） */
export interface EngineeringBasis {
  origin: DisplayOrigin
  /** geoRoot 是否启用 -90° 旋转（X 轴旋转开关） */
  rotationXEnabled: boolean
  /** project | java | fixture，供面板标注读数来源 */
  source: string
}

export interface MeasureResult {
  id: string
  start: THREE.Vector3
  end: THREE.Vector3
  /**
   * 测距结果（m）。有工程坐标基准时为工程距离（式 5-2 口径），
   * 否则退回 Three.js 场景显示距离。
   */
  distance: number
  /** Three.js 场景显示距离（含竖向夸张，仅供对照） */
  sceneDistance: number
  /** 端点工程坐标（无基准时为 undefined） */
  startEngineering?: EngineeringPoint3
  endEngineering?: EngineeringPoint3
  /** 工程距离（无基准时为 undefined） */
  engineeringDistance?: number
  /** 本次读数采用的基准来源 */
  basisSource?: string
}

interface DynamicLabel {
  sprite: THREE.Sprite
  aspect: number
  anchor: THREE.Vector3
}

const LINE_COLOR = 0xffa733
const MARKER_COLOR = 0xffc85e
const TARGET_LABEL_PX_HEIGHT = 30
const MIN_LABEL_HEIGHT = 8
const MAX_LABEL_HEIGHT = 600

/**
 * 测量工具 - 两点直线距离
 * 线体用圆柱网格加粗并关闭深度测试，保证在地层模型上方始终可见；
 * 距离标签放在测线旁并随视角距离自动缩放。
 */
export class MeasureTool {
  private scene: THREE.Scene
  private camera: THREE.Camera
  private domElement: HTMLElement
  // 与 SelectionManager 使用同一条 firstHitOnly 拾取路径，落点坐标保持一致
  private raycaster = new PickRaycaster()
  private pointer = new THREE.Vector2()
  private enabled = false
  private pendingPoint: THREE.Vector3 | null = null
  private pendingMarker: THREE.Object3D | null = null
  private group = new THREE.Group()
  private results: MeasureResult[] = []
  // 每条测量结果对应的场景对象（测线/端点/标签），支持按 id 单条删除
  private resultVisuals = new Map<string, THREE.Object3D[]>()
  /** P6e：当前高亮的三维测线记录（底栏/右栏点记录触发） */
  private highlightedId: string | null = null
  /** P6e：未完成第一点后的预览线（仅预览不入记录，Esc 取消） */
  private previewLine: THREE.Line | null = null
  private previewLinear = new THREE.BufferGeometry()
  private previewMaterial = new THREE.LineBasicMaterial({
    color: 0xffd27a,
    transparent: true,
    opacity: 0.9,
    depthTest: false,
  })
  private onMeasure?: (result: MeasureResult) => void
  private engineeringBasis?: () => EngineeringBasis | null
  private resources: Array<THREE.Material | THREE.BufferGeometry | THREE.Texture> = []
  private labels: DynamicLabel[] = []

  constructor(scene: THREE.Scene, camera: THREE.Camera, domElement: HTMLElement) {
    this.scene = scene
    this.camera = camera
    this.domElement = domElement
    this.group.name = 'measurements'
    this.group.userData.measureHelper = true
    this.scene.add(this.group)
    this.previewLinear.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.previewLinear.setDrawRange(0, 0)
  }

  /** 透视/正交切换后更新射线与标签换算相机。 */
  setCamera(camera: THREE.Camera) {
    this.camera = camera
  }

  // 启用测量模式并绑定点击事件。
  enable(onMeasure?: (result: MeasureResult) => void) {
    if (this.enabled) return
    this.enabled = true
    this.onMeasure = onMeasure
    this.pendingPoint = null
    this.domElement.addEventListener('click', this.onClick)
    this.domElement.addEventListener('mousemove', this.onMouseMove)
  }

  // 关闭测量模式并解绑点击事件。
  disable() {
    if (!this.enabled) return
    this.enabled = false
    this.cancelPending()
    this.domElement.removeEventListener('click', this.onClick)
    this.domElement.removeEventListener('mousemove', this.onMouseMove)
  }

  // 清空所有测量结果与辅助图元。
  clear() {
    this.pendingPoint = null
    this.pendingMarker = null
    this.destroyPreview()
    this.highlightedId = null
    this.results = []
    this.labels = []
    this.resultVisuals.clear()
    this.group.clear()
    for (const res of this.resources) res.dispose()
    this.resources = []
  }

  /**
   * 取消尚未完成的拾取（V2：Esc / 切换任务）。
   * 只移除第一点标记与预览线，已完成的历史测线保持不变。
   */
  cancelPending() {
    if (!this.pendingPoint) {
      this.hidePreview()
      return false
    }
    this.pendingPoint = null
    this.hidePreview()
    const marker = this.pendingMarker
    this.pendingMarker = null
    if (marker) {
      this.group.remove(marker)
      marker.traverse((child) => {
        const mesh = child as THREE.Mesh
        const geometry = mesh.geometry
        const material = (mesh as any).material
        if (geometry) {
          const index = this.resources.indexOf(geometry)
          if (index >= 0) this.resources.splice(index, 1)
          geometry.dispose()
        }
        if (material) {
          const index = this.resources.indexOf(material)
          if (index >= 0) this.resources.splice(index, 1)
          material.dispose?.()
        }
      })
    }
    return true
  }

  /** P6e：高亮某条已完成的测线（底栏/右栏点记录 ↔ 三维线段） */
  setHighlighted(id: string | null) {
    const next = id ? String(id) : null
    this.highlightedId = next
    for (const [resultId, visuals] of this.resultVisuals) {
      const on = resultId === next
      for (const object of visuals) {
        object.traverse((child) => {
          const mesh = child as THREE.Mesh
          if (!mesh.isMesh) return
          const material = (mesh as any).material as THREE.MeshBasicMaterial | undefined
          if (!material?.color) return
          if (mesh.userData.measureLine) {
            material.color.set(on ? 0x57def4 : LINE_COLOR)
            material.opacity = on ? 1 : 0.95
          } else if (mesh.userData.measureMarker) {
            material.color.set(on ? 0x57def4 : MARKER_COLOR)
          }
        })
      }
    }
  }

  getHighlightedId() {
    return this.highlightedId
  }

  /** P6e：三维高亮实际着色（验收核对线段颜色从工程橙变为高亮青） */
  getHighlightInfo() {
    const id = this.highlightedId
    if (!id) return { id: null, lineColor: null, markerColor: null }
    const visuals = this.resultVisuals.get(id) ?? []
    let lineColor: string | null = null
    let markerColor: string | null = null
    for (const object of visuals) {
      object.traverse((child) => {
        const mesh = child as THREE.Mesh
        if (!mesh.isMesh) return
        const material = (mesh as any).material as THREE.MeshBasicMaterial | undefined
        if (!material?.color) return
        if (mesh.userData.measureLine && !lineColor) lineColor = `#${material.color.getHexString()}`
        if (mesh.userData.measureMarker && !markerColor) markerColor = `#${material.color.getHexString()}`
      })
    }
    return { id, lineColor, markerColor }
  }

  /** 当前拾取阶段（自动化断言“未完成仅预览、Esc 取消”用） */
  getPendingInfo() {
    return {
      active: Boolean(this.pendingPoint),
      point: this.pendingPoint ? this.pendingPoint.toArray() : null,
      previewVisible: Boolean(this.previewLine?.visible),
    }
  }

  private hidePreview() {
    if (this.previewLine) this.previewLine.visible = false
    this.previewLinear.setDrawRange(0, 0)
  }

  private destroyPreview() {
    if (this.previewLine && this.previewLine.parent) this.previewLine.parent.remove(this.previewLine)
    this.previewLine = null
    this.hidePreview()
  }

  private updatePreview(end: THREE.Vector3 | null) {
    if (!this.pendingPoint || !end) {
      this.hidePreview()
      return
    }
    if (!this.previewLine) {
      this.previewLine = new THREE.Line(this.previewLinear, this.previewMaterial)
      this.previewLine.name = 'measure_preview'
      this.previewLine.renderOrder = 997
      this.previewLine.userData.measureHelper = true
      this.previewLine.frustumCulled = false
      this.group.add(this.previewLine)
    }
    const pos = this.previewLinear.getAttribute('position') as THREE.BufferAttribute
    pos.setXYZ(0, this.pendingPoint.x, this.pendingPoint.y, this.pendingPoint.z)
    pos.setXYZ(1, end.x, end.y, end.z)
    pos.needsUpdate = true
    this.previewLinear.setDrawRange(0, 2)
    this.previewLinear.computeBoundingSphere()
    this.previewLine.visible = true
  }

  private onMouseMove = (event: MouseEvent) => {
    if (!this.pendingPoint) return
    const point = this.pickPoint(event)
    this.updatePreview(point)
  }

  // 删除单条测量结果（含测线、端点与标签）。
  remove(id: string) {
    const visuals = this.resultVisuals.get(id)
    if (!visuals) return false
    for (const object of visuals) {
      this.labels = this.labels.filter((item) => item.sprite !== object)
      this.group.remove(object)
      object.traverse((child) => {
        const mesh = child as THREE.Mesh
        mesh.geometry?.dispose?.()
        const material = (mesh as any).material
        if (Array.isArray(material)) material.forEach((mat: any) => mat?.dispose?.())
        else material?.dispose?.()
      })
    }
    this.resultVisuals.delete(id)
    this.results = this.results.filter((item) => item.id !== id)
    if (this.highlightedId === id) this.highlightedId = null
    return true
  }

  // 每帧根据相机距离缩放距离标签，保证任何视角下清晰可读。
  update() {
    if (!this.labels.length) return
    for (const item of this.labels) {
      const height = THREE.MathUtils.clamp(
        this.getWorldUnitsPerPixel(item.anchor) * TARGET_LABEL_PX_HEIGHT,
        MIN_LABEL_HEIGHT,
        MAX_LABEL_HEIGHT,
      )
      item.sprite.scale.set(height * item.aspect, height, 1)
    }
  }

  // 获取测量工具是否启用。
  isEnabled() {
    return this.enabled
  }

  /**
   * 注入工程坐标基准提供者。
   * 基准可能随项目原点、版本 originM、竖向倍率或 X 轴旋转开关变化，
   * 因此用回调而不是快照；每次完成测距时重新解析。
   */
  setEngineeringBasisProvider(provider: () => EngineeringBasis | null) {
    this.engineeringBasis = provider
  }

  // 获取当前测量结果快照。
  getResults() {
    return [...this.results]
  }

  // 销毁工具并从场景移除内部容器。
  dispose() {
    this.disable()
    this.clear()
    this.scene.remove(this.group)
  }

  // 点击一次记录起点，再点击一次完成一条测距线。
  private onClick = (event: MouseEvent) => {
    const point = this.pickPoint(event)
    if (!point) return

    if (!this.pendingPoint) {
      this.pendingPoint = point
      const before = this.group.children.length
      this.addPointMarker(point, 6)
      this.pendingMarker = this.group.children[before] ?? null
      return
    }

    const startObjectCount = this.group.children.length
    const result = this.createMeasurement(this.pendingPoint, point)
    // 本次创建追加的对象(含上一次点击留下的起点标记)归属该条结果，便于单条删除
    const created = this.group.children.slice(startObjectCount)
    if (this.pendingMarker) created.unshift(this.pendingMarker)
    this.resultVisuals.set(result.id, [...created])
    this.pendingMarker = null
    this.pendingPoint = null
    this.hidePreview()
    this.results.push(result)
    if (this.highlightedId) this.setHighlighted(this.highlightedId)
    this.onMeasure?.(result)
  }

  // 通过射线拾取获取场景中的落点。
  private pickPoint(event: MouseEvent) {
    const rect = this.domElement.getBoundingClientRect()
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

    this.raycaster.setFromCamera(this.pointer, this.camera)
    const intersects = this.raycaster.intersectObjects(this.scene.children, true)
    const hit = intersects.find((item) => {
      const data = item.object.userData
      return !data.measureHelper && !data.annotationHelper && !data.clipHelper
    })
    return hit?.point.clone() || null
  }

  // 根据两点创建加粗测线、端点标记和线旁距离标签。
  private createMeasurement(start: THREE.Vector3, end: THREE.Vector3): MeasureResult {
    // 场景距离含 20× 竖向夸张；工程距离先把端点反算回真实坐标再取欧氏距离（式 5-2）。
    const sceneDistance = start.distanceTo(end)
    const basis = this.engineeringBasis?.() ?? null
    const startEngineering = basis
      ? worldToEngineering(start, basis.origin, basis.rotationXEnabled)
      : undefined
    const endEngineering = basis
      ? worldToEngineering(end, basis.origin, basis.rotationXEnabled)
      : undefined
    const engineeringDistance = startEngineering && endEngineering
      ? Math.hypot(
        endEngineering.x - startEngineering.x,
        endEngineering.y - startEngineering.y,
        endEngineering.z - startEngineering.z,
      )
      : undefined
    const distance = engineeringDistance ?? sceneDistance
    const id = `measure_${Date.now()}_${this.results.length + 1}`
    const renderOrder = 998

    // 用单位圆柱按两点方向摆放，形成有粗细的测线；半径随线长自适应。
    // 论文截图里测线需要压过地形纹理，下限与上限都比早期版本更粗一档。
    const radius = THREE.MathUtils.clamp(sceneDistance * 0.008, 3, 90)
    const direction = end.clone().sub(start).normalize()
    const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true)
    const lineMaterial = new THREE.MeshBasicMaterial({
      color: LINE_COLOR,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    })
    const line = new THREE.Mesh(unitCylinder, lineMaterial)
    line.scale.set(radius, sceneDistance, radius)
    line.position.copy(start).add(end).multiplyScalar(0.5)
    line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction)
    line.renderOrder = renderOrder
    line.userData.measureHelper = true
    line.userData.measureLine = true
    this.group.add(line)
    this.resources.push(unitCylinder, lineMaterial)

    this.addPointMarker(start, radius * 1.8)
    this.addPointMarker(end, radius * 1.8)

    // 标签放在测线中点旁：沿测线水平法向偏移，避免遮住线体。
    const center = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5)
    const perpendicular = new THREE.Vector3()
      .crossVectors(direction, new THREE.Vector3(0, 1, 0))
    if (perpendicular.lengthSq() < 1e-6) {
      perpendicular.set(1, 0, 0)
    }
    perpendicular.normalize()
    const anchor = center.clone()
      .addScaledVector(perpendicular, radius * 4)
      .add(new THREE.Vector3(0, radius * 2, 0))
    // 有工程基准时标签直接写工程距离，与视口读数面板保持同一口径
    const labelText = engineeringDistance !== undefined
      ? `工程 ${engineeringDistance.toFixed(2)} m`
      : `${distance.toFixed(2)} m`
    const { sprite, aspect } = this.createLabelSprite(labelText)
    sprite.position.copy(anchor)
    sprite.renderOrder = 999
    sprite.userData.measureHelper = true
    this.group.add(sprite)
    this.labels.push({ sprite, aspect, anchor })

    return {
      id,
      start: start.clone(),
      end: end.clone(),
      distance,
      sceneDistance,
      startEngineering,
      endEngineering,
      engineeringDistance,
      basisSource: basis?.source,
    }
  }

  // 添加测量点位标记（尺寸随测线粗细缩放，始终浮于模型上方）。
  private addPointMarker(position: THREE.Vector3, radius: number) {
    const geometry = new THREE.SphereGeometry(radius, 14, 14)
    const material = new THREE.MeshBasicMaterial({
      color: MARKER_COLOR,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    })
    const marker = new THREE.Mesh(geometry, material)
    marker.position.copy(position)
    marker.renderOrder = 999
    marker.userData.measureHelper = true
    marker.userData.measureMarker = true
    this.group.add(marker)
    this.resources.push(geometry, material)
  }

  // 生成用于显示距离文本的精灵。
  private createLabelSprite(text: string) {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 80
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = 'rgba(12, 18, 14, 0.92)'
      ctx.strokeStyle = 'rgba(255, 167, 51, 0.95)'
      ctx.lineWidth = 4
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4)
      ctx.fillStyle = '#ffe9c4'
      ctx.font = 'bold 36px Microsoft YaHei'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, canvas.width / 2, canvas.height / 2)
    }

    const texture = new THREE.CanvasTexture(canvas)
    texture.needsUpdate = true
    const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true })
    const sprite = new THREE.Sprite(material)
    sprite.scale.set(40, 10, 1)

    this.resources.push(texture, material)
    return { sprite, aspect: canvas.width / canvas.height }
  }

  private getWorldUnitsPerPixel(anchor: THREE.Vector3) {
    const viewportHeight = Math.max(
      this.domElement.clientHeight || this.domElement.getBoundingClientRect().height,
      1,
    )

    if ((this.camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const perspective = this.camera as THREE.PerspectiveCamera
      const distance = perspective.position.distanceTo(anchor)
      const fov = THREE.MathUtils.degToRad(perspective.fov)
      return (2 * distance * Math.tan(fov / 2)) / viewportHeight
    }

    if ((this.camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const ortho = this.camera as THREE.OrthographicCamera
      return ((ortho.top - ortho.bottom) / ortho.zoom) / viewportHeight
    }

    return 1
  }
}
