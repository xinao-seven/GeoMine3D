import * as THREE from 'three'
import type { ModelItem } from '@/types'

interface LodPart {
    mesh: THREE.Mesh
    full: THREE.BufferGeometry
    low: THREE.BufferGeometry
}

interface LodEntry {
    root: THREE.Object3D
    center: THREE.Vector3
    radius: number
    reduced?: LodPart[]
    lowActive: boolean
    loading: boolean
    failed: boolean
}

/**
 * Java 仅发布 render 和 shell。远景使用已鉴权渲染网格的减面副本，原网格和
 * BVH 不变。只交换同一 Mesh 的 geometry，业务键、材质、拾取和可见性不变。
 * 剖切、沉陷、炸开时强制回到全精度。分析接口始终读取后端正式壳。
 */
export class StratumLodController {
    private entries = new Map<string, LodEntry>()
    private timer: ReturnType<typeof setInterval> | null = null
    private camera: THREE.Camera
    private enabled = false
    private suppressed = false
    onChange?: (root: THREE.Object3D) => void

    constructor(camera: THREE.Camera) { this.camera = camera }

    /** 透视/正交切换后更新距离相机（两种相机 position 一致）。 */
    setCamera(camera: THREE.Camera) { this.camera = camera }

    get availableCount() { return this.entries.size }
    get lowActiveCount() { return [...this.entries.values()].filter(entry => entry.lowActive).length }

    register(model: ModelItem, root: THREE.Object3D) {
        if (model.javaAsset?.variant !== 'render') return
        const box = new THREE.Box3().setFromObject(root)
        if (box.isEmpty()) return
        this.entries.set(model.id, {
            root, center: box.getCenter(new THREE.Vector3()),
            radius: Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1),
            loading: false, lowActive: false, failed: false,
        })
    }

    unregister(id: string) {
        const entry = this.entries.get(id)
        if (!entry) return
        this.switchGeometry(entry, false, false)
        this.entries.delete(id)
        for (const part of entry.reduced ?? []) part.low.dispose()
    }

    setEnabled(enabled: boolean) {
        this.enabled = enabled
        if (!enabled) {
            if (this.timer) clearInterval(this.timer)
            this.timer = null
            this.restoreAllHigh()
        } else if (!this.timer) {
            this.timer = setInterval(() => void this.tick(), 800)
            void this.tick()
        }
    }

    setSuppressed(suppressed: boolean) {
        this.suppressed = suppressed
        if (suppressed) this.restoreAllHigh()
    }

    private restoreAllHigh() {
        for (const entry of this.entries.values()) this.switchGeometry(entry, false)
    }

    dispose() {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        this.enabled = false
        for (const id of this.entries.keys()) this.unregister(id)
    }

    private switchGeometry(entry: LodEntry, low: boolean, notify = true) {
        if (entry.lowActive === low || !entry.reduced?.length) return
        for (const part of entry.reduced) part.mesh.geometry = low ? part.low : part.full
        entry.lowActive = entry.root.userData.lowDetail = low
        if (notify) this.onChange?.(entry.root)
    }

    private async reduce(id: string, entry: LodEntry) {
        entry.loading = true
        try {
            const { MeshoptSimplifier } = await import('meshoptimizer')
            await MeshoptSimplifier.ready
            if (this.entries.get(id) !== entry || !this.enabled || this.suppressed) return
            entry.reduced = []
            entry.root.traverse(mesh => {
                if (!(mesh instanceof THREE.Mesh) || mesh.userData.representationHelper) return
                const full = mesh.geometry
                const pos = full.getAttribute('position')
                if (!pos || pos.count < 12) return
                const indices = full.index ? new Uint32Array(full.index.array)
                    : Uint32Array.from({ length: pos.count }, (_, i) => i)
                const xyz = new Float32Array(pos.count * 3)
                for (let i = 0; i < pos.count; i++) {
                    xyz[3*i] = pos.getX(i)
                    xyz[3*i+1] = pos.getY(i)
                    xyz[3*i+2] = pos.getZ(i)
                }
                const [result] = MeshoptSimplifier.simplify(indices, xyz, 3,
                    Math.floor(indices.length / 6) * 3, 0.01, ['LockBorder'])
                const low = full.clone()
                low.setIndex(new THREE.BufferAttribute(result, 1))
                entry.reduced!.push({ mesh, full, low })
            })
        } catch (error) {
            entry.failed = true
            console.warn('远景减面失败，继续使用完整网格', id, error)
        } finally {
            entry.loading = false
        }
    }

    private async tick() {
        if (!this.enabled || this.suppressed) return
        for (const [id, entry] of this.entries) {
            if (!entry.root.parent || entry.failed || entry.loading) continue
            const distance = this.camera.position.distanceTo(entry.center)
            // 两个阈值形成滞回，避免在同一距离反复切换。
            if (distance > entry.radius * 14 && !entry.lowActive) {
                if (!entry.reduced) await this.reduce(id, entry)
                if (!this.enabled || this.suppressed) return
                if (this.entries.get(id) === entry && !entry.failed) this.switchGeometry(entry, true)
            } else if (distance < entry.radius * 9) {
                this.switchGeometry(entry, false)
            }
        }
    }
}
