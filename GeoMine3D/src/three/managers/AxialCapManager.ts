import * as THREE from 'three'
import type { SceneManager } from '../core/SceneManager'

/** 轴剖切封口面根节点名（便于检索/排除，与剖面填充面根节点区分） */
export const AXIAL_CAP_ROOT_NAME = '__axial_cap_root__'

interface CapSegment {
    a: THREE.Vector3
    b: THREE.Vector3
}

interface CapLayer {
    key: string
    name: string
    color: THREE.Color
    segments: CapSegment[]
}

export interface AxialCapStats {
    built: boolean
    /** 构建序号：每次真正重建 +1，自动化脚本据此等待“新平面”的结果 */
    buildId: number
    layerCount: number
    loopCount: number
    triangleCount: number
    buildMs: number
    /** 上一层构建被新位置取代时丢弃的次数（拖动滑块时的节流取证） */
    droppedBuilds: number
}

/**
 * 轴向三轴剖切的“封口面”（cap）。
 *
 * 背景（业主 2026-12 权威口径）：
 * - 正式 12-04 融合包的逐对象 GLB 与 shells 逐字节相同，都是对象表面，
 *   **没有**带内部棱柱壁的合并模型；旧 web_package_hybrid5 的
 *   model_combined.glb 属于 5 层/100 m 网格的历史包，不能拿来充当内部面。
 * - 因此轴向剖切不再依赖“含壁版本”，而是直接在**当前剖切平面**上，
 *   用分层几何求交得到闭环，再按与剖面填充面相同的“环 → 三角化”流程
 *   生成封口多边形：轴剖切打开时显示，关闭时释放。
 *
 * 几何口径：
 * - 输入是场景里已加载的分层对象（逐层或合并模型均可），平面是世界坐标
 *   的 THREE.Plane（与 renderer.clippingPlanes 同一个）；
 * - 求交在网格局部坐标做（把平面乘 mesh.matrixWorld 的逆），交线再换回世界
 *   坐标拼环；最后统一换到 geoRoot 局部坐标，与模型共用 20× 显示倍率；
 * - 封口面沿保留侧法向偏移 0.5 个显示单位，避免与剖切平面共面闪烁。
 */
export class AxialCapManager {
    private sceneManager: SceneManager
    private root: THREE.Group | null = null
    private geometries: THREE.BufferGeometry[] = []
    private materials: THREE.Material[] = []
    /** 最近一次构建的统计（远程控制桥/验证脚本读取） */
    private stats: AxialCapStats = {
        built: false,
        buildId: 0,
        layerCount: 0,
        loopCount: 0,
        triangleCount: 0,
        buildMs: 0,
        droppedBuilds: 0,
    }

    constructor(sceneManager: SceneManager) {
        this.sceneManager = sceneManager
    }

    /** 按当前平面重建封口面；models 为分层对象根节点（逐层或合并模型都行） */
    build(models: THREE.Object3D[], plane: THREE.Plane): AxialCapStats {
        const startedAt = performance.now()
        this.dispose(false)

        const geoRoot = this.sceneManager.geoRoot
        geoRoot.updateMatrixWorld(true)

        // 规则格网（200 m TIN）的剖切平面常与网格线/顶点重合；与后端剖面求交
        // 一样把平面临界外推 2 cm，消除“顶点恰在面上”的退化相交。
        // 2 cm 远小于网格间距，不影响封口面的读图位置。
        const intersectPlane = plane.clone().translate(
            plane.normal.clone().normalize().multiplyScalar(0.02),
        )

        const layers = new Map<string, CapLayer>()
        for (const model of models) {
            if (!isVisibleInHierarchy(model)) continue
            collectModelSegments(model, intersectPlane, layers)
        }

        const root = new THREE.Group()
        root.name = AXIAL_CAP_ROOT_NAME
        root.userData.capHelper = true

        let loopCount = 0
        let triangleCount = 0
        for (const layer of layers.values()) {
            const loops = chainSegments(layer.segments, 0.05)
            if (!loops.length) continue

            const positions: number[] = []
            for (const loop of loops) {
                const cap = triangulateLoop(loop, plane)
                if (!cap) continue
                loopCount += 1
                positions.push(...cap)
                triangleCount += cap.length / 9
            }
            if (!positions.length) continue

            // 世界坐标 → geoRoot 局部坐标：封口面与模型共用同一套显示变换
            const local = new Float32Array(positions.length)
            const v = new THREE.Vector3()
            for (let i = 0; i < positions.length; i += 3) {
                v.set(positions[i], positions[i + 1], positions[i + 2])
                geoRoot.worldToLocal(v)
                local[i] = v.x
                local[i + 1] = v.y
                local[i + 2] = v.z
            }

            const geometry = new THREE.BufferGeometry()
            geometry.setAttribute('position', new THREE.BufferAttribute(local, 3))
            const material = new THREE.MeshLambertMaterial({
                color: layer.color.clone(),
                side: THREE.DoubleSide,
                // 封口面是“切开的实体断面”，给一点自发光避免背光时全黑
                emissive: layer.color.clone().multiplyScalar(0.12),
                emissiveIntensity: 1,
                polygonOffset: true,
                polygonOffsetFactor: -2,
                polygonOffsetUnits: -2,
                clipShadows: true,
            })
            material.clippingPlanes = []
            const mesh = new THREE.Mesh(geometry, material)
            mesh.name = `axial_cap_${layer.key}`
            mesh.userData = { capHelper: true, layerKey: layer.key, layerName: layer.name }
            mesh.renderOrder = 2
            root.add(mesh)
            this.geometries.push(geometry)
            this.materials.push(material)
        }

        if (root.children.length) {
            this.sceneManager.addObject(root)
            this.root = root
        } else {
            root.clear()
        }

        this.stats = {
            built: Boolean(this.root),
            buildId: this.stats.buildId + 1,
            layerCount: root.children.length,
            loopCount,
            triangleCount: Math.round(triangleCount),
            buildMs: performance.now() - startedAt,
            droppedBuilds: this.stats.droppedBuilds,
        }
        return this.stats
    }

    /** 释放封口面（保留 droppedBuilds 统计） */
    dispose(countDropped = true) {
        if (this.root) {
            this.sceneManager.removeObject(this.root)
            this.root.clear()
            this.root = null
            if (countDropped) this.stats.droppedBuilds += 1
        }
        for (const geometry of this.geometries) geometry.dispose()
        for (const material of this.materials) material.dispose()
        this.geometries = []
        this.materials = []
        this.stats.built = false
        this.stats.layerCount = 0
        this.stats.loopCount = 0
        this.stats.triangleCount = 0
    }

    getStats(): AxialCapStats {
        return { ...this.stats }
    }
}

/** 对象自身或任一祖先不可见时不参与封口（与场景里看到的保持一致） */
function isVisibleInHierarchy(object: THREE.Object3D): boolean {
    let current: THREE.Object3D | null = object
    while (current) {
        if (!current.visible) return false
        current = current.parent
    }
    return true
}

/**
 * 把一个分层对象与平面求交，按“展示层”收集交线段。
 * 合并模型的每个子 mesh 本来就是一个地层（L01…），因此按 mesh 分组即可。
 */
function collectModelSegments(
    model: THREE.Object3D,
    plane: THREE.Plane,
    layers: Map<string, CapLayer>,
) {
    model.updateMatrixWorld(true)
    model.traverse((child) => {
        const mesh = child as THREE.Mesh
        if (!mesh.isMesh || mesh.userData.representationHelper || !isVisibleInHierarchy(mesh)) return
        const geometry = mesh.geometry as THREE.BufferGeometry | undefined
        const position = geometry?.getAttribute('position')
        if (!geometry || !position) return

        // 世界平面 → 网格局部平面；顶点在局部坐标里算 signed distance
        const localPlane = plane.clone().applyMatrix4(
            new THREE.Matrix4().copy(mesh.matrixWorld).invert(),
        )
        const index = geometry.getIndex()
        const triangleCount = index ? index.count / 3 : position.count / 3
        if (!triangleCount) return

        const segments: CapSegment[] = []
        const a = new THREE.Vector3()
        const b = new THREE.Vector3()
        const c = new THREE.Vector3()
        const hitA = new THREE.Vector3()
        const hitB = new THREE.Vector3()

        for (let t = 0; t < triangleCount; t += 1) {
            const ia = index ? index.getX(t * 3) : t * 3
            const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1
            const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2
            a.fromBufferAttribute(position, ia)
            b.fromBufferAttribute(position, ib)
            c.fromBufferAttribute(position, ic)
            const da = localPlane.distanceToPoint(a)
            const db = localPlane.distanceToPoint(b)
            const dc = localPlane.distanceToPoint(c)
            // 整个三角形在同侧 → 不可能与平面相交，直接跳过（绝大多数三角形）
            if ((da > 0 && db > 0 && dc > 0) || (da < 0 && db < 0 && dc < 0)) continue

            let hits = 0
            const addHit = (p: THREE.Vector3, q: THREE.Vector3, dp: number, dq: number) => {
                if ((dp > 0 && dq >= 0) || (dp < 0 && dq <= 0) || dp === dq) return
                const ratio = dp / (dp - dq)
                const point = hits === 0 ? hitA : hitB
                point.copy(p).lerp(q, ratio)
                hits += 1
            }
            addHit(a, b, da, db)
            addHit(b, c, db, dc)
            addHit(c, a, dc, da)
            if (hits !== 2) continue

            // 局部 → 世界；封口面最终放进 geoRoot，和模型同一套显示倍率
            segments.push({
                a: mesh.localToWorld(hitA.clone()),
                b: mesh.localToWorld(hitB.clone()),
            })
        }
        if (!segments.length) return

        const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
        const color = (material as any)?.color instanceof THREE.Color
            ? (material as any).color.clone()
            : new THREE.Color(0x9aa39b)
        const key = String(mesh.userData?.id || mesh.uuid)
        const name = String(mesh.userData?.layerName || mesh.userData?.name || mesh.name || key)
        const existing = layers.get(key)
        if (existing) existing.segments.push(...segments)
        else layers.set(key, { key, name, color, segments })
    })
}

/**
 * 把无序线段按共享端点拼成闭环。
 * 交点来自相邻三角形的同一条边，浮点结果一致；这里仍按 tol 量化端点，
 * 容忍局部坐标换世界坐标后的最后一位误差。
 */
function chainSegments(segments: CapSegment[], tol: number): THREE.Vector3[][] {
    const invTol = 1 / tol
    const keyOf = (p: THREE.Vector3) =>
        `${Math.round(p.x * invTol)},${Math.round(p.y * invTol)},${Math.round(p.z * invTol)}`

    const adjacency = new Map<string, Array<{ index: number; side: 0 | 1 }>>()
    segments.forEach((segment, index) => {
        for (const side of [0, 1] as const) {
            const key = keyOf(side === 0 ? segment.a : segment.b)
            const list = adjacency.get(key)
            if (list) list.push({ index, side })
            else adjacency.set(key, [{ index, side }])
        }
    })

    const visited = new Array(segments.length).fill(false)
    const loops: THREE.Vector3[][] = []
    for (let start = 0; start < segments.length; start += 1) {
        if (visited[start]) continue
        visited[start] = true
        const chain: THREE.Vector3[] = [segments[start].a, segments[start].b]
        while (true) {
            const tail = chain[chain.length - 1]
            const candidates = (adjacency.get(keyOf(tail)) ?? [])
                .filter(item => !visited[item.index])
            if (!candidates.length) break
            const { index, side } = candidates[0]
            visited[index] = true
            const next = side === 0 ? segments[index].b : segments[index].a
            chain.push(next)
            if (keyOf(next) === keyOf(chain[0])) break
        }
        if (chain.length >= 3) loops.push(chain)
    }
    return loops
}

/**
 * 在剖切平面上把闭环三角化，返回世界坐标三角形列表。
 * 与剖面填充面同一个思路：先投影到平面二维基，earcut 三角化，再映射回三维。
 */
function triangulateLoop(loop: THREE.Vector3[], plane: THREE.Plane): number[] | null {
    const normal = plane.normal.clone().normalize()
    // 选一个与法向不平行的辅助轴，构造平面内正交基
    const helper = Math.abs(normal.y) < 0.9
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(1, 0, 0)
    const u = new THREE.Vector3().crossVectors(helper, normal).normalize()
    const v = new THREE.Vector3().crossVectors(normal, u).normalize()
    // 平面上离原点最近的点作为二维原点
    const anchor = normal.clone().multiplyScalar(-plane.constant)

    const points2: THREE.Vector2[] = []
    for (const point of loop) {
        const dx = point.x - anchor.x
        const dy = point.y - anchor.y
        const dz = point.z - anchor.z
        points2.push(new THREE.Vector2(dx * u.x + dy * u.y + dz * u.z, dx * v.x + dy * v.y + dz * v.z))
    }

    // 关掉重复的闭合点（earcut 自行闭合）
    const first = points2[0]
    while (points2.length > 1 && points2[points2.length - 1].distanceTo(first) < 1e-6) {
        points2.pop()
    }
    if (points2.length < 3) return null

    // 丢弃发丝碎环（尖灭面贴合会产生极小环）
    if (Math.abs(THREE.ShapeUtils.area(points2)) < 0.05) return null

    let triangles: number[][]
    try {
        triangles = THREE.ShapeUtils.triangulateShape(points2, [])
    } catch {
        return null
    }
    if (!triangles.length) return null

    // 沿保留侧偏移半个显示单位，避免与裁剪平面共面闪烁
    const offset = normal.clone().multiplyScalar(0.5)
    const flat: THREE.Vector3[] = points2.map(point =>
        anchor.clone()
            .addScaledVector(u, point.x)
            .addScaledVector(v, point.y)
            .add(offset),
    )
    const out: number[] = []
    for (const triangle of triangles) {
        for (const index of triangle) {
            const point = flat[index]
            out.push(point.x, point.y, point.z)
        }
    }
    return out
}
