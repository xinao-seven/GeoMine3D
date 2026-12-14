import * as THREE from 'three'
import type { SceneLabelsSettings } from '@/api/visualPreferences'

/**
 * 三维标签投影（P5-3a）。
 *
 * 不引入 CSS2DRenderer：最多几十个标签，直接把锚点投影到屏幕坐标后交给
 * Vue 渲染成 Element Plus 标签。每帧不跑，由 SceneCanvas 节流（约 7 Hz）。
 *
 * 规则：
 * - 只收集当前已加载的地层/钻孔；
 * - 超过 `distanceM` 的标签丢弃（距离裁剪）；
 * - 按相机距离升序，最多 `maxCount` 个；
 * - 屏幕外或相机背后的点直接丢弃。
 */
export interface SceneLabel {
    id: string
    name: string
    type: 'stratum' | 'borehole'
    x: number
    y: number
    distance: number
}

interface LabelSource {
    id: string
    name: string
    type: 'stratum' | 'borehole'
    position: THREE.Vector3
}

const STRATUM_LIMIT_PER_OBJECT = 12

function meshAnchor(mesh: THREE.Mesh): THREE.Vector3 {
    mesh.updateWorldMatrix(true, false)
    const box = new THREE.Box3().setFromObject(mesh)
    if (box.isEmpty()) return mesh.getWorldPosition(new THREE.Vector3())
    return box.getCenter(new THREE.Vector3())
}

export class SceneLabelManager {
    private projected = new THREE.Vector3()

    collect(
        modelManager: { getAllModels(): Array<{ id: string; name: string; type: string; object: THREE.Object3D }> },
        camera: THREE.Camera,
        width: number,
        height: number,
        settings: SceneLabelsSettings,
    ): SceneLabel[] {
        if (!settings.enabled || width <= 0 || height <= 0) return []
        const sources: LabelSource[] = []
        for (const model of modelManager.getAllModels()) {
            if (model.type === 'stratum' && settings.showStratum) {
                let perObject = 0
                model.object.traverse(child => {
                    if (perObject >= STRATUM_LIMIT_PER_OBJECT) return
                    if (!(child as THREE.Mesh).isMesh) return
                    const mesh = child as THREE.Mesh
                    if (mesh.userData?.representationHelper) return
                    const name = String(mesh.userData?.layerName || mesh.name || model.name).trim()
                    if (!name) return
                    sources.push({
                        id: `stratum:${model.id}:${mesh.uuid}`,
                        name,
                        type: 'stratum',
                        position: meshAnchor(mesh),
                    })
                    perObject += 1
                })
            } else if (model.type === 'borehole' && settings.showBorehole) {
                const position = model.object.getWorldPosition(new THREE.Vector3())
                // 优先用孔口标记球；没有标记时退回对象原点。
                model.object.traverse(child => {
                    if ((child as any).name === 'borehole_collar') {
                        position.copy(child.getWorldPosition(new THREE.Vector3()))
                    }
                })
                sources.push({ id: `borehole:${model.id}`, name: model.name, type: 'borehole', position })
            }
        }

        const origin = camera.position
        const candidates = sources
            .map(source => ({ source, distance: origin.distanceTo(source.position) }))
            .filter(item => item.distance <= settings.distanceM)
            .sort((a, b) => a.distance - b.distance)
            .slice(0, settings.maxCount)

        const labels: SceneLabel[] = []
        for (const { source, distance } of candidates) {
            this.projected.copy(source.position).project(camera)
            if (this.projected.z < -1 || this.projected.z > 1) continue
            const x = (this.projected.x * 0.5 + 0.5) * width
            const y = (-this.projected.y * 0.5 + 0.5) * height
            if (x < -40 || x > width + 40 || y < -20 || y > height + 20) continue
            labels.push({
                id: source.id,
                name: source.name,
                type: source.type,
                x: Math.min(width - 8, Math.max(8, x)),
                y: Math.min(height - 8, Math.max(8, y)),
                distance,
            })
        }
        return labels
    }
}
