import * as THREE from 'three'
import type { SceneManager } from '../core/SceneManager'
import { ResourceTracker } from '../core/ResourceTracker'
import type { SectionObject, SectionResult, SectionRing } from '@/types'

/** 剖面填充面在 geoRoot 局部坐标系里的显示根节点命名（便于检索与排除） */
export const SECTION_FILL_ROOT_NAME = '__section_fill_root__'

/** 填充面定位所需的工程原点（真实标高基准 + 显示倍率） */
export interface SectionFillOrigin {
    x: number
    y: number
    z: number
    /** catalog display_recommendation.z_scale，仅作用在显示节点上 */
    displayZScale: number
}

/**
 * 本次定位实际采用的基准来源：
 * - project：真实项目的 coordinateOrigin（优先）；
 * - java：java 模式下由 Java 版本 originM 提供的回退原点；
 * - fixture：仅 local 演示使用夹具 provenance 的 origin_restore。
 */
export type SectionOriginSource = 'project' | 'java' | 'fixture'

/** 单个剖面对象的场景登记项 */
interface FillEntry {
    /** 对象级根节点：带业务 userData，供 SelectionManager 拾取回溯 */
    group: THREE.Group
    /** 填充面网格（每对象一个合并网格） */
    mesh: THREE.Mesh
    /** 环边界线（每对象一个合并线段集） */
    edges: THREE.LineSegments
    material: THREE.MeshLambertMaterial
    edgeMaterial: THREE.LineBasicMaterial
    baseColor: THREE.Color
    visible: boolean
    opacity: number
    ringCount: number
}

/**
 * 剖面轮廓填充面管理器（F1）。
 *
 * 职责边界：场景/相机/控制器/加载器/拾取均来自既有引擎；本类只新增
 * “把后端返回的 (s,z) 环重建为剖切平面上的填充面”这一能力。
 *
 * 关键实现约定：
 * - 几何一律用环的全精度 `vertices`（`verticesRounded` 仅作论文核验展示）；
 * - 环的嵌套层级（外环/洞）由后端 DTO 的 depth/parentRingId 给定，前端不重算；
 * - 几何按真实标高构建，20× 竖向倍率只乘在显示根节点（与 catalog
 *   display_recommendation 一致），不进几何；
 * - 定位公式按契约 §3.2.7：P(s,z) = (A.x + s·ux, A.y + s·uy, z)，再减工程原点
 *   得到 geoRoot 局部坐标 —— 填充面与剖切平面共面（B—B′ 即局部 y≈0 平面）。
 */
export class SectionFillManager {
    private sceneManager: SceneManager
    private resources = new ResourceTracker()
    /** 显示根节点：scale.z = displayZScale 的节点级显示倍率 */
    private root: THREE.Group | null = null
    private entries = new Map<string, FillEntry>()
    private origin: SectionFillOrigin | null = null
    private originSource: SectionOriginSource | null = null
    private planeU: THREE.Vector2 = new THREE.Vector2(1, 0)
    private anchor: THREE.Vector2 = new THREE.Vector2()
    private highlighted: string | null = null
    /** 当前填充面来自哪一条响应（响应自身 A/B；目标线移动时旧填充留在原位） */
    private resultA: { x: number; y: number } | null = null
    private resultB: { x: number; y: number } | null = null
    private resultModelVersionId = ''
    private staleHint = false
    private staleDimmed = false

    constructor(sceneManager: SceneManager) {
        this.sceneManager = sceneManager
    }

    /** 获取显示根节点（供拾取目标注册等外部使用） */
    getRoot(): THREE.Group | null {
        return this.root
    }

    /**
     * 按剖面结果重建全部填充面。
     * 重复调用前会先 dispose，保证切换数据源不泄漏。
     */
    build(result: SectionResult, origin: SectionFillOrigin, originSource: SectionOriginSource = 'project') {
        this.dispose()

        this.origin = origin
        this.originSource = originSource
        const dx = result.b.x - result.a.x
        const dy = result.b.y - result.a.y
        const length = Math.hypot(dx, dy)
        if (length < 1e-6) throw new Error('剖面线两端点重合')
        this.planeU.set(dx / length, dy / length)
        this.anchor.set(result.a.x, result.a.y)
        this.resultA = { x: result.a.x, y: result.a.y }
        this.resultB = { x: result.b.x, y: result.b.y }
        this.resultModelVersionId = String(result.modelVersionId ?? '')

        this.root = new THREE.Group()
        this.root.name = SECTION_FILL_ROOT_NAME
        // 显示倍率只在节点上：几何保持真实标高，节点统一乘 catalog 建议倍数
        this.root.scale.z = origin.displayZScale

        for (const object of result.objects) {
            if (!object.rings.length) continue
            const entry = this.buildObject(object, result)
            if (entry) {
                this.root.add(entry.group)
                this.entries.set(object.objectCode, entry)
            }
        }
        this.sceneManager.addObject(this.root)
    }

    /** 把单个对象的环集合重建为“一个合并网格 + 一个边界线段集” */
    private buildObject(object: SectionObject, result: SectionResult): FillEntry | null {
        // 环分组：每个偶数深度环（外轮廓/洞中岛）撑起一个多边形，
        // 其直接子环（parentRingId 指向它、奇数深度）作为该多边形的洞
        const polygons: Array<{ exterior: SectionRing; holes: SectionRing[] }> = []
        for (const ring of object.rings) {
            if (ring.role !== 'EXTERIOR') continue
            polygons.push({
                exterior: ring,
                holes: object.rings.filter(child => child.parentRingId === ring.ringId),
            })
        }
        if (!polygons.length) return null

        const positions: number[] = []
        const edgePositions: number[] = []
        let triangleCount = 0

        for (const polygon of polygons) {
            const contour = this.ringToVector2(polygon.exterior)
            if (!contour) continue
            const holes = polygon.holes
                .map(hole => this.ringToVector2(hole))
                .filter((points): points is THREE.Vector2[] => points !== null)
            // earcut 三角化：外环 + 洞 → 三角形索引（指向 contour 与 holes 的顺序拼接）
            const triangles = THREE.ShapeUtils.triangulateShape(contour, holes)
            if (!triangles.length) continue

            // 三角化输出是“拼接顶点序号”，把 (s,z) 逐点映射到剖切平面上的局部坐标
            const ringPoints = [contour, ...holes]
            const flat: THREE.Vector3[] = []
            for (const points of ringPoints) {
                for (const point of points) {
                    flat.push(this.sectionPointToLocal(point.x, point.y))
                }
            }
            for (const tri of triangles) {
                for (const index of tri) {
                    const vertex = flat[index]
                    positions.push(vertex.x, vertex.y, vertex.z)
                }
                triangleCount += 1
            }

            // 边界线：外环 + 洞的完整折线（供切面读图，洞边界同样可见）
            for (const points of ringPoints) {
                for (let i = 0; i < points.length; i++) {
                    const from = this.sectionPointToLocal(points[i].x, points[i].y)
                    const to = this.sectionPointToLocal(
                        points[(i + 1) % points.length].x,
                        points[(i + 1) % points.length].y,
                    )
                    edgePositions.push(from.x, from.y, from.z, to.x, to.y, to.z)
                }
            }
        }
        if (!triangleCount) return null

        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
        // 竖直剖切面的水平法向（geo 局部系），填充面各处法向一致
        const normal = new THREE.Vector3(result.plane.normal.x, result.plane.normal.y, 0).normalize()
        geometry.setAttribute(
            'normal',
            new THREE.Float32BufferAttribute(
                Array.from({ length: triangleCount * 3 }, () => [normal.x, normal.y, normal.z]).flat(),
                3,
            ),
        )

        const baseColor = new THREE.Color(object.colorHex)
        const material = new THREE.MeshLambertMaterial({
            color: baseColor.clone(),
            transparent: true,
            opacity: 0.95,
            side: THREE.DoubleSide,
            emissive: 0x0d121f,
            emissiveIntensity: 0.08,
            clipShadows: true,
        })
        material.clippingPlanes = []

        const mesh = new THREE.Mesh(geometry, material)
        mesh.castShadow = false
        mesh.receiveShadow = false

        const edgeGeometry = new THREE.BufferGeometry()
        edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
        const edgeMaterial = new THREE.LineBasicMaterial({
            color: 0x0b141a,
            transparent: true,
            opacity: 0.55,
        })
        const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial)
        // 边界线只用于读图，不参与射线拾取：
        // 线与面的距离几乎相同，若让线段进入拾取，点击会随机落到相邻对象的边线上。
        edges.raycast = () => {}

        const group = new THREE.Group()
        group.name = `section_fill_${object.objectCode}`
        group.add(mesh)
        group.add(edges)
        // 业务元数据：拾取回溯到对象级，与既有 stratum 的选择链路一致
        group.userData = {
            id: `section-fill:${object.objectCode}`,
            name: `${object.name}（剖面）`,
            type: 'section-fill',
            objectCode: object.objectCode,
            sectionData: {
                objectCode: object.objectCode,
                layerIndex: object.layerIndex,
                netAreaM2: object.netAreaM2,
                ringCount: object.rings.length,
                colorHex: object.colorHex,
            },
        }

        const entry: FillEntry = {
            group,
            mesh,
            edges,
            material,
            edgeMaterial,
            baseColor,
            visible: true,
            opacity: 0.95,
            ringCount: object.rings.length,
        }
        this.resources.trackObject(group)
        return entry
    }

    /** 环顶点 → 2D 向量；去掉与首点重复的闭合点（earcut 自行闭合） */
    private ringToVector2(ring: SectionRing): THREE.Vector2[] | null {
        const points = ring.vertices.map(([s, z]) => new THREE.Vector2(s, z))
        while (points.length > 1 && points[points.length - 1].distanceTo(points[0]) < 1e-3) {
            points.pop()
        }
        if (points.length < 3) return null
        return points
    }

    /**
     * (s, z) → geoRoot 局部坐标。
     * 沿线里程 s 从端点 A 起算，几何 z 为真实标高；原点平移只做一次减法，
     * 竖向显示倍率不在这里（在根节点 scale.z 上）。
     */
    private sectionPointToLocal(s: number, z: number): THREE.Vector3 {
        const origin = this.origin!
        return new THREE.Vector3(
            this.anchor.x + s * this.planeU.x - origin.x,
            this.anchor.y + s * this.planeU.y - origin.y,
            z - origin.z,
        )
    }

    /** 应用按对象显隐/透明度（来自 sectionStore.objectStates） */
    applyObjectState(objectCode: string, visible: boolean, opacity: number) {
        const entry = this.entries.get(objectCode)
        if (!entry) return
        const factor = this.staleDimmed ? 0.55 : 1
        entry.visible = visible
        entry.opacity = Math.min(1, Math.max(0.05, opacity))
        entry.group.visible = visible
        entry.material.opacity = entry.opacity * factor
        entry.material.transparent = entry.opacity < 1 || factor < 1
        // 高亮对象的边界保持满亮度，避免调低透明度后高亮看不见
        entry.edgeMaterial.opacity = (this.highlighted === objectCode ? 1 : 0.55 * entry.opacity) * factor
        entry.material.needsUpdate = true
    }

    /** 全部对象批量重放当前状态（重建后调用） */
    applyAllStates(states: Record<string, { visible: boolean; opacity: number }>) {
        for (const [code, state] of Object.entries(states)) {
            this.applyObjectState(code, state.visible, state.opacity)
        }
    }

    /**
     * 高亮：提升发光与边界线亮度。与既有 HighlightManager 的选中着色可叠加
     * （那是点击瞬间的临时材质替换，这里是持续状态，供 2D/3D 双向联动使用）。
     */
    setHighlighted(objectCode: string | null) {
        this.highlighted = objectCode
        const factor = this.staleDimmed ? 0.55 : 1
        for (const [code, entry] of this.entries) {
            const on = code === objectCode
            entry.material.emissive.copy(on ? entry.baseColor : new THREE.Color(0x0d121f))
            entry.material.emissiveIntensity = on ? 0.45 : 0.08
            entry.edgeMaterial.color.set(on ? 0x00d8ff : 0x0b141a)
            entry.edgeMaterial.opacity = (on ? 1 : 0.55 * entry.opacity) * factor
            entry.material.needsUpdate = true
        }
    }

    /** 已算响应自身 A/B（用于核对“旧填充留在响应对应平面”） */
    getResultLine() {
        if (!this.resultA || !this.resultB) return null
        return {
            a: { ...this.resultA },
            b: { ...this.resultB },
            modelVersionId: this.resultModelVersionId,
            lengthM: Math.hypot(this.resultB.x - this.resultA.x, this.resultB.y - this.resultA.y),
        }
    }

    /**
     * 目标线与已算线不一致时的提示：降低旧填充不透明度（不移动几何），
     * 仍按响应自身 A/B/原点/倍率显示，避免把旧图伪装成当前平面。
     */
    setStaleHint(stale: boolean) {
        if (this.staleHint === stale) return
        this.staleHint = stale
        this.applyStaleDim()
    }

    private applyStaleDim() {
        this.staleDimmed = this.staleHint
        for (const entry of this.entries.values()) {
            const factor = this.staleDimmed ? 0.55 : 1
            entry.material.opacity = entry.opacity * factor
            entry.edgeMaterial.opacity = (this.highlighted === entry.group.userData.objectCode ? 1 : 0.55) * entry.opacity * factor
            entry.material.needsUpdate = true
        }
    }

    /** 填充面统计（验证与面板展示用） */
    getStats() {
        let triangles = 0
        let rings = 0
        for (const entry of this.entries.values()) {
            triangles += entry.mesh.geometry.getAttribute('position').count / 3
            rings += entry.ringCount
        }
        return {
            objectCount: this.entries.size,
            ringCount: rings,
            triangleCount: triangles,
            rootVisible: this.root?.visible ?? false,
            /** 当前定位基准（project | fixture），供远程控制与验证脚本断言 */
            originSource: this.originSource,
            origin: this.origin ? { ...this.origin } : null,
            /** 当前高亮对象（F3 双向联动断言） */
            highlighted: this.highlighted,
            /** 响应自身 A/B 与模型版本：目标偏移变化时填充仍锚定在这里 */
            line: this.getResultLine(),
            staleHint: this.staleHint,
        }
    }

    /** 是否已构建 */
    get built() {
        return this.root !== null
    }

    /** 全链路释放：场景解绑 + ResourceTracker 释放几何与材质 */
    dispose() {
        if (this.root) {
            this.sceneManager.removeObject(this.root)
            for (const entry of this.entries.values()) {
                this.resources.releaseObject(entry.group)
            }
            this.root.clear()
            this.root = null
        }
        this.entries.clear()
        this.origin = null
        this.originSource = null
        this.highlighted = null
        this.resultA = null
        this.resultB = null
        this.resultModelVersionId = ''
        this.staleHint = false
        this.staleDimmed = false
    }
}
