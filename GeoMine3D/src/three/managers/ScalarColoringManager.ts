import * as THREE from 'three'
import {
    resolveOpacityRule,
    resolveScalarRule,
    scalarAttributeLabels,
    type OpacityMapping,
    type OpacityRule,
    type ScalarAttribute,
    type ScalarColoring,
    type ScalarRamp,
    type ScalarRule,
} from '@/api/visualPreferences'
import { normalizeValue, quantize, sampleRamp } from '@/three/colorRamps'

/**
 * 标量着色与透明度映射（P5-3a）。
 *
 * 设计要点：
 * - 只在配置/几何/竖向倍率变化时重算，把结果写成几何的 `color` 顶点属性；
 *   渲染循环不重算，也不逐帧改材质。
 * - `color` 为 RGB（仅着色）或 RGBA（着色/透明度映射带 alpha）；three 的
 *   `USE_COLOR_ALPHA` 会把它乘进最终片元 alpha。
 * - 逐对象透明度仍由 RepresentationManager 写在 `material.opacity`；
 *   顶点 alpha 只承载透明度传递函数，两者相乘。
 * - 沉陷对比开启时 P4 的 GPU 色带接管，这里直接清空顶点色，退出后恢复。
 * - 半透明排序：给透明地层网格按相机距离写 `renderOrder`，让远的先画；
 *   同时要求材质 `depthWrite=false`（由 RepresentationManager 处理）。
 */

export interface ScalarContext {
    verticalScale: number
    origin: { x: number; y: number; z: number } | null
    /** 工程地表高程；null 时按当前地层最高点估算。 */
    surfaceZ?: number | null
    /** 当前阶段逐层最大 |dz|（真实米）；null 表示沉陷场未加载。 */
    settlementLayerDz?: Map<string, number> | null
    settlementStageMaxDz?: number | null
    /** 沉陷对比开启时由 P4 接管。 */
    settlementActive: boolean
    /** 透明度映射开关（决定是否启用距离排序）。 */
    opacityActive: boolean
}

/** 传给 RepresentationManager 的解析结果：决定顶点色与辅助图元颜色。 */
export interface ScalarAppearance {
    hasColor: boolean
    hasAlpha: boolean
    representativeColor: THREE.Color | null
    representativeAlpha: number
}

export interface ScalarLegendInfo {
    attribute: Exclude<ScalarAttribute, 'off'>
    attributeLabel: string
    unit: string
    ramp: ScalarRamp
    min: number
    max: number
    bins: number
    rangeMode: 'auto' | 'locked'
    decimals: number
    objectCount: number
    vertexCount: number
    mode: 'scalar' | 'opacity' | 'both'
    note: string
}

interface AutoRange { min: number; max: number }

interface MeshCache {
    signature: string
    generated: THREE.BufferAttribute | null
    original: THREE.BufferAttribute | null
    appearance: ScalarAppearance
    representativeValue: number
    layerCode: string
}

interface MeshInfo {
    mesh: THREE.Mesh
    geometry: THREE.BufferGeometry
    count: number
    layerCode: string
    thickness: number
}

const EMPTY: ScalarAppearance = {
    hasColor: false,
    hasAlpha: false,
    representativeColor: null,
    representativeAlpha: 1,
}

export class ScalarColoringManager {
    private caches = new Map<THREE.BufferGeometry, MeshCache>()
    private scalar: ScalarColoring | undefined
    private opacity: OpacityMapping | undefined
    private context: ScalarContext = {
        verticalScale: 20, origin: null, settlementActive: false, opacityActive: false,
    }
    private autoRanges = new Map<Exclude<ScalarAttribute, 'off'>, AutoRange>()
    private meshInfos: MeshInfo[] = []
    private legend: ScalarLegendInfo | null = null
    private appliedSignature = ''
    private transparentMeshes: THREE.Mesh[] = []
    private cachedSurfaceZ: number | null = null

    /**
     * 每轮 applyStyles 前调用：缓存配置并一次性求出自动范围。
     * 不写几何；后续 prepare() 只处理需要变化的网格。
     */
    begin(scalar: ScalarColoring | undefined, opacity: OpacityMapping | undefined, context: ScalarContext) {
        this.scalar = scalar
        this.opacity = opacity
        // 沉陷接管时同时停用透明度映射与距离排序，退出后由下一轮恢复。
        this.context = {
            ...context,
            opacityActive: context.opacityActive && !context.settlementActive,
        }
        this.cachedSurfaceZ = context.surfaceZ ?? null
        this.autoRanges.clear()
        this.meshInfos = this.collectMeshInfos()
        const needed = new Set<Exclude<ScalarAttribute, 'off'>>()
        const scalarRule = resolveScalarRule(scalar)
        if (scalarRule.attribute !== 'off') needed.add(scalarRule.attribute)
        for (const rule of Object.values(scalar?.objects ?? {})) {
            if (rule?.attribute && rule.attribute !== 'off') needed.add(rule.attribute)
        }
        const opacityRule = resolveOpacityRule(opacity)
        if (opacityRule.enabled) needed.add(opacityRule.attribute)
        for (const rule of Object.values(opacity?.objects ?? {})) {
            if (rule?.enabled && rule.attribute) needed.add(rule.attribute)
        }
        for (const attribute of needed) this.autoRanges.set(attribute, this.computeAutoRange(attribute))
    }

    /** 对一个业务对象下所有 mesh 应用标量顶点色，返回表示方式需要的附加信息。 */
    prepare(root: THREE.Object3D, key: string): ScalarAppearance | null {
        const scalarRule = resolveScalarRule(this.scalar, key)
        const opacityRule = resolveOpacityRule(this.opacity, key)
        const scalarOn = scalarRule.attribute !== 'off'
        const opacityOn = opacityRule.enabled
        if (this.context.settlementActive || (!scalarOn && !opacityOn)) {
            this.clearObject(root)
            return null
        }
        let combined: ScalarAppearance | null = null
        root.traverse(child => {
            if (!(child as THREE.Mesh).isMesh) return
            const mesh = child as THREE.Mesh
            const appearance = this.prepareMesh(mesh, key, scalarRule, opacityRule, scalarOn, opacityOn)
            if (!appearance) return
            if (!combined) combined = { ...appearance }
            else {
                combined.hasColor = combined.hasColor || appearance.hasColor
                combined.hasAlpha = combined.hasAlpha || appearance.hasAlpha
                combined.representativeAlpha = Math.min(combined.representativeAlpha, appearance.representativeAlpha)
            }
        })
        return combined
    }

    /** 当前激活的标量图例；无标量着色或沉陷接管时返回 null。 */
    getLegend(key?: string): ScalarLegendInfo | null {
        if (this.context.settlementActive) return null
        const rule = resolveScalarRule(this.scalar, key)
        if (rule.attribute === 'off') return null
        const range = rule.rangeMode === 'locked'
            ? { min: rule.min, max: rule.max }
            : this.autoRanges.get(rule.attribute) ?? { min: 0, max: 0 }
        const normalized = this.ensureRange(range)
        const opacityRule = resolveOpacityRule(this.opacity, key)
        const mode = opacityRule.enabled ? 'both' : 'scalar'
        let objectCount = 0
        let vertexCount = 0
        for (const model of this.modelModels()) {
            if (model.type !== 'stratum') continue
            const resourceKey = String((model.object.userData as any)?.resourceKey || '')
            const objectScalar = resolveScalarRule(this.scalar, resourceKey || undefined)
            if (objectScalar.attribute !== rule.attribute) continue
            objectCount += 1
            model.object.traverse(child => {
                if (!(child as THREE.Mesh).isMesh) return
                vertexCount += (child as THREE.Mesh).geometry.getAttribute('position')?.count ?? 0
            })
        }
        if (!objectCount) {
            objectCount = Math.max(1, Math.round(this.meshInfos.length / this.meshesPerObject()))
            vertexCount = this.meshInfos.reduce((sum, info) => sum + info.count, 0)
        }
        return {
            attribute: rule.attribute,
            attributeLabel: scalarAttributeLabels[rule.attribute],
            unit: rule.unit || '',
            ramp: rule.ramp,
            min: normalized.min,
            max: normalized.max,
            bins: rule.bins,
            rangeMode: rule.rangeMode,
            decimals: 2,
            objectCount,
            vertexCount,
            mode,
            note: this.legendNote(rule),
        }
    }

    get active() {
        return Boolean(this.legend)
    }

    /** 调试/验收：当前配置解析出的每对象规则与网格缓存数量。 */
    debugInfo() {
        const samples = this.meshInfos.slice(0, 8).map(info => {
            const attribute = info.geometry.getAttribute('color') as THREE.BufferAttribute | null
            const material = (Array.isArray(info.mesh.material) ? info.mesh.material[0] : info.mesh.material) as any
            return {
                layerCode: info.layerCode,
                itemSize: attribute?.itemSize ?? 0,
                vertexColors: Boolean(material?.vertexColors),
                color: attribute && attribute.count
                    ? [attribute.getX(0), attribute.getY(0), attribute.getZ(0)].map(v => Number(v.toFixed(4)))
                    : null,
                alpha: attribute && attribute.itemSize === 4 && attribute.count ? attribute.getW(0) : null,
                materialOpacity: material?.opacity ?? null,
                transparent: material?.transparent ?? null,
                depthWrite: material?.depthWrite ?? null,
                renderOrder: info.mesh.renderOrder,
            }
        })
        return {
            settlementActive: this.context.settlementActive,
            opacityActive: this.context.opacityActive,
            autoRanges: Object.fromEntries([...this.autoRanges].map(([key, value]) => [key, value])),
            meshes: this.meshInfos.length,
            coloredMeshes: samples.filter(item => item.vertexColors).length,
            cachedMeshes: this.caches.size,
            legend: this.getLegend(),
            category: resolveScalarRule(this.scalar),
            opacityCategory: resolveOpacityRule(this.opacity),
            samples,
        }
    }

    /**
     * 按相机距离重排透明地层网格：远的先画，近的后画。
     * 只在透明度映射/半透明时执行，且由 SceneCanvas 节流调用。
     */
    updateTransparencyOrder(camera: THREE.Camera) {
        if (!this.context.opacityActive) {
            for (const mesh of this.transparentMeshes) mesh.renderOrder = 0
            this.transparentMeshes = []
            return
        }
        const center = new THREE.Vector3()
        const entries = this.meshInfos.map(info => {
            info.mesh.updateWorldMatrix(true, false)
            new THREE.Box3().setFromObject(info.mesh).getCenter(center)
            return { mesh: info.mesh, distance: camera.position.distanceTo(center) }
        })
        entries.sort((a, b) => b.distance - a.distance)
        entries.forEach((entry, index) => { entry.mesh.renderOrder = index + 1 })
        this.transparentMeshes = entries.map(entry => entry.mesh)
    }

    /** 清理所有顶点色并恢复原始 color 属性。 */
    clear() {
        for (const [geometry, cache] of this.caches) this.restoreGeometry(geometry, cache)
        this.caches.clear()
        for (const mesh of this.transparentMeshes) mesh.renderOrder = 0
        this.transparentMeshes = []
        this.legend = null
        this.appliedSignature = ''
    }

    dispose() { this.clear() }

    // ==================== 内部实现 ====================

    private clearObject(root: THREE.Object3D) {
        root.traverse(child => {
            if (!(child as THREE.Mesh).isMesh) return
            const mesh = child as THREE.Mesh
            const cache = this.caches.get(mesh.geometry)
            if (!cache) return
            this.restoreGeometry(mesh.geometry, cache)
            mesh.renderOrder = 0
        })
    }

    private restoreGeometry(geometry: THREE.BufferGeometry, cache: MeshCache) {
        if (cache.generated && geometry.getAttribute('color') === cache.generated) {
            if (cache.original) geometry.setAttribute('color', cache.original)
            else geometry.deleteAttribute('color')
        }
        cache.generated = null
    }

    private prepareMesh(
        mesh: THREE.Mesh, objectKey: string, scalarRule: ScalarRule, opacityRule: OpacityRule,
        scalarOn: boolean, opacityOn: boolean,
    ): ScalarAppearance | null {
        const geometry = mesh.geometry
        const position = geometry.getAttribute('position') as THREE.BufferAttribute | null
        if (!position) return null
        const layerCode = this.layerCodeOf(mesh)
        const signature = this.signature(mesh, objectKey, scalarRule, opacityRule, scalarOn, opacityOn, layerCode)
        const cached = this.caches.get(geometry)
        if (cached && cached.signature === signature && cached.generated) {
            this.tagMesh(mesh, objectKey)
            return cached.appearance
        }

        const count = position.count
        const values = new Float32Array(count)
        const thickness = this.meshThickness(mesh)
        const dz = layerCode ? this.context.settlementLayerDz?.get(layerCode) : undefined
        const scalarAttribute = scalarRule.attribute === 'off' ? null : scalarRule.attribute
        const activeAttribute = (scalarAttribute ?? opacityRule.attribute) as Exclude<ScalarAttribute, 'off'>
        const ruleRange = scalarAttribute
            ? (scalarRule.rangeMode === 'locked'
                ? this.ensureRange({ min: scalarRule.min, max: scalarRule.max })
                : this.ensureRange(this.autoRanges.get(scalarAttribute) ?? { min: 0, max: 0 }))
            : { min: 0, max: 0 }
        let sum = 0
        let dzMissing = false
        for (let index = 0; index < count; index += 1) {
            const value = this.valueAt(activeAttribute, index, position, mesh, thickness, dz)
            if (!Number.isFinite(value)) { dzMissing = true; values[index] = 0 } else values[index] = value
            sum += values[index]
        }
        const representativeValue = count ? sum / count : 0
        const useAlpha = opacityOn
        const itemSize = useAlpha ? 4 : 3
        const data = new Float32Array(count * itemSize)
        const repColor = new THREE.Color(1, 1, 1)

        for (let index = 0; index < count; index += 1) {
            const value = values[index]
            let rgb: [number, number, number] = [1, 1, 1]
            if (scalarOn) {
                const t = quantize(normalizeValue(value, ruleRange.min, ruleRange.max), scalarRule.bins)
                rgb = sampleRamp(scalarRule.ramp, t)
            }
            const offset = index * itemSize
            data[offset] = rgb[0]
            data[offset + 1] = rgb[1]
            data[offset + 2] = rgb[2]
            if (useAlpha) data[offset + 3] = this.opacityAt(opacityRule, value)
            if (index === 0 || scalarOn) {
                // 代表色取平均值的颜色；对只启用透明度映射的对象使用原材质色。
                if (scalarOn) {
                    const t = quantize(normalizeValue(representativeValue, ruleRange.min, ruleRange.max), scalarRule.bins)
                    const [r, g, b] = sampleRamp(scalarRule.ramp, t)
                    repColor.setRGB(r, g, b)
                }
            }
        }
        const representativeAlpha = useAlpha ? this.opacityAt(opacityRule, representativeValue) : 1
        if (!scalarOn) repColor.setRGB(1, 1, 1)

        const generated = new THREE.BufferAttribute(data, itemSize)
        generated.setUsage(THREE.StaticDrawUsage)
        const original = (geometry.getAttribute('color') as THREE.BufferAttribute | undefined) ?? null
        if (cached?.generated && geometry.getAttribute('color') === cached.generated) {
            geometry.setAttribute('color', generated)
        } else {
            geometry.setAttribute('color', generated)
        }
        generated.needsUpdate = true

        const appearance: ScalarAppearance = {
            hasColor: scalarOn,
            hasAlpha: useAlpha,
            representativeColor: scalarOn ? repColor.clone() : null,
            representativeAlpha,
        }
        this.caches.set(geometry, {
            signature, generated, original, appearance, representativeValue, layerCode,
        })
        this.tagMesh(mesh, objectKey)
        if (dzMissing) {
            // |dz| 场未加载：恢复原始 color 属性，不写假色；图例 note 会提示。
            const latest = this.caches.get(geometry)
            if (latest) {
                this.restoreGeometry(geometry, latest)
                this.caches.delete(geometry)
            } else {
                geometry.deleteAttribute('color')
            }
            return null
        }
        this.legend = this.getLegend(objectKey)
        return appearance
    }

    private tagMesh(mesh: THREE.Mesh, objectKey: string) {
        ;(mesh.userData as any).__scalarObjectKey = objectKey
    }

    private valueAt(
        attribute: Exclude<ScalarAttribute, 'off'>, index: number, position: THREE.BufferAttribute,
        mesh: THREE.Mesh, thickness: number, dz: number | undefined,
    ): number {
        if (attribute === 'thickness') return thickness
        if (attribute === 'settlementDz') return dz ?? Number.NaN
        const worldY = this.worldY(position, index, mesh)
        const z = this.engineeringZ(worldY)
        if (attribute === 'burialDepth') return (this.surfaceZ() ?? 0) - z
        return z
    }

    private worldY(position: THREE.BufferAttribute, index: number, mesh: THREE.Mesh): number {
        mesh.updateWorldMatrix(true, false)
        const e = mesh.matrixWorld.elements
        const x = position.getX(index)
        const y = position.getY(index)
        const z = position.getZ(index)
        return e[1] * x + e[5] * y + e[9] * z + e[13]
    }

    private engineeringZ(worldY: number): number {
        const origin = this.context.origin
        const scale = this.context.verticalScale > 0 ? this.context.verticalScale : 1
        return origin ? origin.z + worldY / scale : worldY
    }

    private surfaceZ(): number | null {
        if (this.context.surfaceZ != null) return this.context.surfaceZ
        if (this.cachedSurfaceZ != null) return this.cachedSurfaceZ
        let max: number | null = null
        for (const info of this.meshInfos) {
            const box = this.worldBox(info.mesh)
            const z = this.engineeringZ(box.max.y)
            if (max == null || z > max) max = z
        }
        this.cachedSurfaceZ = max
        return max
    }

    private opacityAt(rule: OpacityRule, value: number): number {
        if (!rule.enabled) return 1
        const t = normalizeValue(value, rule.min, rule.max)
        const mapped = rule.mode === 'inverse'
            ? rule.highOpacity + (rule.lowOpacity - rule.highOpacity) * t
            : rule.lowOpacity + (rule.highOpacity - rule.lowOpacity) * t
        return Math.min(1, Math.max(0, mapped))
    }

    private collectMeshInfos(): MeshInfo[] {
        const result: MeshInfo[] = []
        for (const model of this.modelModels()) {
            if (model.type !== 'stratum') continue
            model.object.updateWorldMatrix(true, true)
            model.object.traverse(child => {
                if (!(child as THREE.Mesh).isMesh) return
                const mesh = child as THREE.Mesh
                const position = mesh.geometry.getAttribute('position')
                if (!position) return
                result.push({
                    mesh,
                    geometry: mesh.geometry,
                    count: position.count,
                    layerCode: this.layerCodeOf(mesh),
                    thickness: this.meshThickness(mesh),
                })
            })
        }
        return result
    }

    private modelModels(): Array<{ type: string; object: THREE.Object3D }> {
        const manager = this.modelManager
        return manager?.getAllModels?.() ?? []
    }

    private modelManager: {
        getAllModels?: () => Array<{ type: string; object: THREE.Object3D }>
    } | null = null

    setModelManager(manager: { getAllModels?: () => Array<{ type: string; object: THREE.Object3D }> }) {
        this.modelManager = manager
    }

    private computeAutoRange(attribute: Exclude<ScalarAttribute, 'off'>): AutoRange {
        let min = Number.POSITIVE_INFINITY
        let max = Number.NEGATIVE_INFINITY
        const consider = (value: number) => {
            if (!Number.isFinite(value)) return
            if (value < min) min = value
            if (value > max) max = value
        }
        if (attribute === 'settlementDz') {
            // |dz| 是幅值，图例固定从 0 起；最大值优先取沉陷场阶段值，未加载时用清单摘要。
            let max = 0
            for (const value of this.context.settlementLayerDz?.values() ?? []) {
                if (Number.isFinite(value) && value > max) max = value
            }
            if (this.context.settlementStageMaxDz != null && this.context.settlementStageMaxDz > max) {
                max = this.context.settlementStageMaxDz
            }
            return { min: 0, max }
        }
        for (const info of this.meshInfos) {
            if (attribute === 'thickness') {
                consider(info.thickness)
            } else if (attribute === 'burialDepth') {
                const box = this.worldBox(info.mesh)
                const top = this.engineeringZ(box.max.y)
                const bottom = this.engineeringZ(box.min.y)
                consider((this.surfaceZ() ?? top) - top)
                consider((this.surfaceZ() ?? top) - bottom)
            } else {
                const box = this.worldBox(info.mesh)
                consider(this.engineeringZ(box.max.y))
                consider(this.engineeringZ(box.min.y))
            }
        }
        if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 0 }
        return { min, max }
    }

    private worldBox(mesh: THREE.Mesh): THREE.Box3 {
        mesh.updateWorldMatrix(true, false)
        return new THREE.Box3().setFromObject(mesh)
    }

    /** 层厚（工程米）：世界包围盒高度 / 当前竖向显示倍率。 */
    private meshThickness(mesh: THREE.Mesh): number {
        const box = this.worldBox(mesh)
        const scale = this.context.verticalScale > 0 ? this.context.verticalScale : 1
        return Math.max(0, (box.max.y - box.min.y) / scale)
    }

    private layerCodeOf(mesh: THREE.Mesh): string {
        const metadata = (mesh.userData as any)?.modelData?.metadata ?? {}
        // 沉陷场按 code 建索引：优先选能命中当前场层的候选，避免 GLB 节点名
        // （如 mesh_0）被误当作层编码。
        const candidates = [
            metadata.code,
            metadata.catalog_code,
            (mesh.userData as any)?.layerName,
            mesh.name,
        ]
        const codes = this.context.settlementLayerDz
        const normalized = candidates
            .map(candidate => String(candidate ?? '').trim().toUpperCase())
            .filter(value => value && /^[A-Z][A-Z0-9_-]*$/.test(value))
        if (codes?.size) {
            for (const value of normalized) {
                if (codes.has(value)) return value
            }
        }
        return normalized[0] ?? ''
    }

    private ensureRange(range: AutoRange): AutoRange {
        const min = Number.isFinite(range.min) ? range.min : 0
        const max = Number.isFinite(range.max) ? range.max : 0
        if (max > min) return { min, max }
        const pad = Math.abs(min) > 1e-6 ? Math.abs(min) * 0.01 : 0.5
        return { min: min - pad, max: max + pad }
    }

    private signature(
        mesh: THREE.Mesh, objectKey: string, scalarRule: ScalarRule, opacityRule: OpacityRule,
        scalarOn: boolean, opacityOn: boolean, layerCode: string,
    ): string {
        const e = mesh.matrixWorld.elements
        const matrix = `${e[1]},${e[5]},${e[9]},${e[13]}`
        const dx = layerCode ? (this.context.settlementLayerDz?.get(layerCode) ?? 'x') : 'x'
        return [
            objectKey, mesh.geometry.uuid, mesh.geometry.getAttribute('position')?.count ?? 0,
            matrix, this.context.verticalScale, this.context.origin?.z ?? 'x',
            this.context.surfaceZ ?? 'x', dx, scalarOn ? JSON.stringify(scalarRule) : 'off',
            opacityOn ? JSON.stringify(opacityRule) : 'off',
        ].join('|')
    }

    private meshesPerObject(): number {
        return Math.max(1, Math.round(this.meshInfos.length / 8))
    }

    private legendNote(rule: ScalarRule): string {
        if (rule.attribute === 'settlementDz') {
            if (!this.context.settlementLayerDz?.size) return '沉陷场尚未加载：|dz| 着色需要 Java 沉陷场数据'
            return '|dz| 为当前阶段逐对象最大竖向位移（真实米，模拟数据）'
        }
        if (rule.rangeMode === 'locked') return `范围锁定 ${rule.min}–${rule.max} ${rule.unit}`
        return `范围自动跟随当前 ${rule.unit || '数值'} 数据`
    }
}

export const EMPTY_SCALAR_APPEARANCE = EMPTY
