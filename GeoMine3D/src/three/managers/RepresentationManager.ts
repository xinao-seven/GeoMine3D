import * as THREE from 'three'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { VisualStyle } from '@/api/visualPreferences'

type Helper = LineSegments2 | THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | THREE.Box3Helper

function release(helper?: Helper) {
    if (!helper) return
    helper.removeFromParent()
    helper.geometry.dispose()
    const material = helper.material as THREE.Material
    material.dispose()
}

// 钻孔的柱体变换在实例矩阵中，边/点须展开到每一段，不能只画单位柱。
function positions(mesh: THREE.Mesh, source: THREE.BufferGeometry) {
    const position = source.getAttribute('position')
    const count = mesh instanceof THREE.InstancedMesh ? mesh.count : 1
    const data = new Float32Array(count * position.count * 3)
    const transform = new THREE.Matrix4()
    const point = new THREE.Vector3()
    for (let i = 0; i < count; i++) {
        if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(i, transform)
        for (let j = 0; j < position.count; j++) {
            point.fromBufferAttribute(position, j).applyMatrix4(transform).toArray(data, (i * position.count + j) * 3)
        }
    }
    return data
}

function appearance(material: THREE.Material, opacity: number, plane?: THREE.Plane) {
    material.opacity = opacity
    material.transparent = opacity < 1
    material.depthWrite = opacity === 1
    if (plane) material.clippingPlanes = [plane]
    else if (material.userData.axialPlane && material.clippingPlanes?.[0] === material.userData.axialPlane) {
        material.clippingPlanes = []
    }
    material.userData.axialPlane = plane
}

class MeshView {
    private edges?: LineSegments2
    private angle?: number
    private points?: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    private vertexColors: boolean[]
    private colors: THREE.Color[]
    private instances?: THREE.InstancedBufferAttribute | null
    private materials: THREE.MeshLambertMaterial[]

    private mesh: THREE.Mesh
    constructor(mesh: THREE.Mesh) {
        this.mesh = mesh
        this.materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshLambertMaterial[]
        this.vertexColors = this.materials.map(m => m.vertexColors)
        this.colors = this.materials.map(m => m.color.clone())
        if (mesh instanceof THREE.InstancedMesh) this.instances = mesh.instanceColor
    }

    apply(s: VisualStyle, plane?: THREE.Plane) {
        const mesh = this.mesh
        const surface = s.mode === 'Surface' || s.mode === 'Surface With Edges'
        const wire = s.mode === 'Wireframe' || (s.mode === 'Surface' && s.wireframe)
        this.materials.forEach((material, i) => {
            material.visible = surface || wire
            material.wireframe = wire
            const vertexColors = !s.color && this.vertexColors[i]!
            if (material.vertexColors !== vertexColors) {
                material.vertexColors = vertexColors
                material.needsUpdate = true
            }
            material.color.set(s.color ?? this.colors[i]!)
            appearance(material, s.opacity, plane)
        })
        if (mesh instanceof THREE.InstancedMesh) mesh.instanceColor = s.color ? null : this.instances ?? null
        if (s.mode === 'Feature Edges' || s.mode === 'Surface With Edges' || (s.mode === 'Surface' && s.edges)) {
            if (!this.edges || this.angle !== s.featureAngle) {
                release(this.edges)
                const source = new THREE.EdgesGeometry(mesh.geometry, s.featureAngle)
                const geometry = new LineSegmentsGeometry().setPositions(positions(mesh, source))
                source.dispose()
                this.edges = new LineSegments2(geometry, new LineMaterial())
                this.edges.userData.representationHelper = true
                this.edges.name = 'feature-edges'
                this.edges.raycast = () => {}
                this.angle = s.featureAngle
            }
            const m = this.edges.material
            m.color.set(s.edgeColor)
            m.linewidth = s.lineWidth
            appearance(m, s.opacity, plane)
            if (!this.edges.parent) mesh.add(this.edges)
        } else this.edges?.removeFromParent()

        if (s.mode === 'Points') {
            if (!this.points) {
                const geometry = new THREE.BufferGeometry()
                geometry.setAttribute('position', new THREE.BufferAttribute(positions(mesh, mesh.geometry), 3))
                this.points = new THREE.Points(geometry, new THREE.PointsMaterial({ sizeAttenuation: false }))
                this.points.name = 'representation-points'
                this.points.raycast = () => {}
            }
            const m = this.points.material
            m.size = s.pointSize
            m.color.set(s.color ?? this.colors[0]!)
            appearance(m, s.opacity, plane)
            if (!this.points.parent) mesh.add(this.points)
        } else this.points?.removeFromParent()
    }

    geometryChanged() {
        release(this.points)
        release(this.edges)
        this.points = undefined
        this.edges = undefined
    }

    dispose() {
        release(this.points)
        release(this.edges)
    }
}

/** 每个高模/低模只关联一个缓存。仅参数或交互模式变更时更新，渲染循环不建几何。 */
export class RepresentationManager {
    private views: MeshView[] = []
    private outline?: THREE.Box3Helper
    private last = ''
    private plane?: THREE.Plane

    private root: THREE.Object3D
    constructor(root: THREE.Object3D) {
        this.root = root
        root.traverse(child => {
            if (child instanceof THREE.Mesh) {
                child.userData.managedStyle = true
                this.views.push(new MeshView(child))
            }
        })
        root.userData.managedStyle = true
    }

    apply(s: VisualStyle, axial?: THREE.Plane) {
        const plane = s.clip ? axial : undefined
        const signature = JSON.stringify(s)
        if (this.last === signature && this.plane === plane) return
        this.last = signature
        this.plane = plane
        this.root.userData.clipParticipant = s.clip
        this.root.userData.solidSurface = ['Surface', 'Surface With Edges'].includes(s.mode) && !s.wireframe
        for (const view of this.views) view.apply(s, plane)
        if (s.mode === 'Outline') {
            if (!this.outline) {
                // 在根节点局部坐标求一次范围。geoRoot 倍率或方向变化由场景图继承。
                const bounds = new THREE.Box3()
                this.root.updateWorldMatrix(true, true)
                const inverse = this.root.matrixWorld.clone().invert()
                this.root.traverse(obj => {
                    if (!(obj instanceof THREE.Mesh)) return
                    const geometry = obj instanceof THREE.InstancedMesh ? obj : obj.geometry
                    if (!geometry.boundingBox) geometry.computeBoundingBox()
                    if (geometry.boundingBox) bounds.union(geometry.boundingBox.clone()
                        .applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, obj.matrixWorld)))
                })
                this.outline = new THREE.Box3Helper(bounds)
                this.outline.raycast = () => {}
            }
            const material = this.outline.material as THREE.LineBasicMaterial
            material.color.set(s.edgeColor)
            appearance(material, s.opacity, plane)
            if (!this.outline.parent) this.root.add(this.outline)
        } else this.outline?.removeFromParent()
    }

    geometryChanged() {
        for (const view of this.views) view.geometryChanged()
        this.last = ''
    }

    dispose() {
        for (const view of this.views) view.dispose()
        release(this.outline)
        this.views = []
    }
}
