import * as THREE from 'three'
import type { SettlementManifest, SettlementStageInfo } from '@/api/settlement'

/**
 * 正式 8 对象模拟沉陷场的 GPU 位移与着色（P4）。
 *
 * 数据合同（Java `/settlement-fields`）：
 * - manifest.data.layers 按 layer-major → stage-major → vertex-major → xyz 描述字节区间；
 * - data 是 float32 数组，dx=dy=0，dz 为竖向位移（米，负值下沉）；
 * - 生成物 dataKind=simulated，界面必须显示“模拟数据 · 非实测”。
 *
 * GPU 布局
 * --------
 * 每个 mesh 一份 RGBA32F DataTexture，按 2048 列折行，每个阶段占 rowsPerStage 行：
 *
 *   texel = (v % width, stage * rowsPerStage + floor(v / width))
 *   RGBA  = (dx, dy, dz, 1)，单位米
 *
 * 顶点属性 `aSettleUv = (x, 第 0 阶段行坐标)`；切阶段只改 `uSettleStage`，
 * 不重传纹理、不遍历顶点。基线 `position` 永不改写，因此拾取/剖切/BVH
 * 仍按基础网格计算（界面标注该几何基准）。退出时恢复材质并释放纹理。
 */

export type SettlementFieldColorMode = 'original' | 'dz' | 'magnitude'

interface LayerField {
    code: string
    count: number
    /** 长度 = stages * count * 3，stage-major */
    offsets: Float32Array
    /** 全阶段最大 |dz|（真实米） */
    maxDzM: number
    /** 逐阶段最大 |dz|（真实米）；P5-3a 标量 |dz| 图例/着色读取。 */
    stageMaxDzM: Float32Array
}

interface GpuUniforms {
    uSettleOffsetMap: { value: THREE.DataTexture }
    uSettleStage: { value: number }
    uSettleStageStep: { value: number }
    uSettleExaggeration: { value: number }
    uSettleDisplaceActive: { value: number }
    uSettleColorMode: { value: number }
    uSettleColorActive: { value: number }
    uSettleMaxDz: { value: number }
}

interface MeshGpuState {
    texture: THREE.DataTexture
    uniforms: GpuUniforms
    uvAttribute: THREE.BufferAttribute
    patched: Set<THREE.Material>
    originalHooks: Map<THREE.Material, { onBeforeCompile: THREE.Material['onBeforeCompile'] }>
    baseRadius: number
}

interface MeshState {
    mesh: THREE.Mesh
    layerCode: string
    layer: LayerField
    gpu: MeshGpuState | null
}

export interface SettlementFieldBindIssue {
    mesh: string
    layerCode: string
    reason: string
    expected?: number
    actual?: number
}

export interface SettlementFieldMeta {
    fieldName: string
    declaration: string
    generatedUtc: string
    unit: string
    dataKind: string
    maxSubsidenceM: number
    stages: SettlementStageInfo[]
    layerCount: number
    vertexCount: number
    dataSha256: string
}

const VERTEX_DECL = /* glsl */`
attribute vec2 aSettleUv;
uniform sampler2D uSettleOffsetMap;
uniform float uSettleStage;
uniform float uSettleStageStep;
uniform float uSettleExaggeration;
uniform float uSettleDisplaceActive;
varying float vSettleMagnitude;
varying float vSettleDz;
`

const VERTEX_BODY = /* glsl */`
vec2 settleUv = vec2(aSettleUv.x, aSettleUv.y + uSettleStage * uSettleStageStep);
vec4 settleSample = texture2D(uSettleOffsetMap, settleUv);
vSettleMagnitude = length(settleSample.xyz);
vSettleDz = abs(settleSample.z);
transformed += settleSample.xyz * (uSettleExaggeration * uSettleDisplaceActive);
`

const FRAGMENT_DECL = /* glsl */`
uniform float uSettleColorMode;
uniform float uSettleColorActive;
uniform float uSettleMaxDz;
varying float vSettleMagnitude;
varying float vSettleDz;

vec3 settleHsl2Rgb(vec3 hsl) {
    vec3 rgb = clamp(abs(mod(hsl.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return hsl.z + hsl.y * (rgb - 0.5) * (1.0 - abs(2.0 * hsl.z - 1.0));
}
`

const FRAGMENT_BODY = /* glsl */`
if (uSettleColorActive > 0.5) {
    float settleT = uSettleColorMode > 1.5
        ? vSettleMagnitude / max(uSettleMaxDz, 1e-6)
        : vSettleDz / max(uSettleMaxDz, 1e-6);
    settleT = clamp(settleT, 0.0, 1.0);
    // 深青（无位移）→ 黄红（当前阶段最大沉降）；归一化参考量是真实米。
    vec3 settleRamp = settleHsl2Rgb(
        vec3(0.62 * (1.0 - settleT), 0.72, 0.30 + 0.32 * settleT));
    diffuseColor.rgb *= settleRamp;
}
`

export class SettlementFieldManager {
    private manifest: SettlementManifest | null = null
    private layers = new Map<string, LayerField>()
    private stages: SettlementStageInfo[] = []
    private states: MeshState[] = []
    private issues: SettlementFieldBindIssue[] = []
    private _stageIndex = 0
    private _exaggeration = 8
    private _colorMode: SettlementFieldColorMode = 'dz'
    private _baselineCompare = false
    private _dataKind = 'simulated'
    private _declaration = ''
    private _fieldName = ''
    private _unit = 'm'
    private _generatedUtc = ''
    private _maxSubsidenceM = 0
    private _vertexCount = 0
    private _dataSha256 = ''

    private shared = {
        uSettleStage: { value: 0 },
        uSettleExaggeration: { value: 8 },
        uSettleDisplaceActive: { value: 1 },
        uSettleColorMode: { value: 1 },
        uSettleColorActive: { value: 1 },
        uSettleMaxDz: { value: 1 },
    }

    get loaded() { return this.manifest !== null && this.layers.size > 0 }
    get meta(): SettlementFieldMeta {
        return {
            fieldName: this._fieldName,
            declaration: this._declaration,
            generatedUtc: this._generatedUtc,
            unit: this._unit,
            dataKind: this._dataKind,
            maxSubsidenceM: this._maxSubsidenceM,
            stages: this.stages,
            layerCount: this.layers.size,
            vertexCount: this._vertexCount,
            dataSha256: this._dataSha256,
        }
    }
    get stagesInfo() { return this.stages }
    get stageIndex() { return this._stageIndex }
    get exaggeration() { return this._exaggeration }
    get colorMode() { return this._colorMode }
    get baselineCompare() { return this._baselineCompare }
    get dataKind() { return this._dataKind }
    get declaration() { return this._declaration }
    get boundLayers() { return this.states.length }
    get lastIssues() { return this.issues }
    get maxSubsidenceM() { return this._maxSubsidenceM }
    get stageMaxSubsidenceM() {
        return this.stages[this._stageIndex]?.maxSubsidenceM ?? this._maxSubsidenceM
    }
    get appliedMaxDz() {
        if (this._baselineCompare) return 0
        return this._exaggeration * this.stageMaxSubsidenceM
    }
    get boundVertices() {
        return this.states.reduce((sum, state) => sum + state.layer.count, 0)
    }
    /** 逐对象当前阶段最大 |dz|（真实米），供 P5-3a 标量着色/图例读取，不要求已 attach。 */
    layerMaxDzAt(stageIndex = this._stageIndex): Map<string, number> {
        const stage = Math.min(this.stages.length - 1, Math.max(0, Math.round(stageIndex)))
        const result = new Map<string, number>()
        for (const layer of this.layers.values()) {
            result.set(layer.code, layer.stageMaxDzM[stage] ?? 0)
        }
        return result
    }

    /** 已加载场在某一阶段的全局最大 |dz|。 */
    stageMaxDzAt(stageIndex = this._stageIndex): number {
        const stage = Math.min(this.stages.length - 1, Math.max(0, Math.round(stageIndex)))
        let max = 0
        for (const layer of this.layers.values()) max = Math.max(max, layer.stageMaxDzM[stage] ?? 0)
        return max
    }

    /**
     * 悬停读数：命中的三角面顶点在某一阶段的竖向位移（真实米，带符号）。
     * 只读 CPU 端 offset 数组，不依赖 GPU 绑定。
     */
    dzAt(mesh: THREE.Mesh, vertexIndex: number, stageIndex = this._stageIndex): number | null {
        const state = this.states.find(item => item.mesh === mesh)
        if (!state) return null
        const stage = Math.min(this.stages.length - 1, Math.max(0, Math.round(stageIndex)))
        if (vertexIndex < 0 || vertexIndex >= state.layer.count) return null
        const index = stage * state.layer.count * 3 + vertexIndex * 3 + 2
        return state.layer.offsets[index] ?? null
    }
    get gpuStats() {
        let meshes = 0
        let texels = 0
        let bytes = 0
        let patchedPrograms = 0
        for (const state of this.states) {
            if (!state.gpu) continue
            meshes += 1
            const image = state.gpu.texture.image as { width: number; height: number }
            texels += image.width * image.height
            bytes += image.width * image.height * 4 * 4
            patchedPrograms += state.gpu.patched.size
        }
        return { meshes, texels, bytes, patchedPrograms }
    }

    /**
     * 解析 Java manifest 与 float32 数组，建立逐对象位移视图。
     * 既不读 `/static`，也不在浏览器端生成/改写位移。
     */
    load(manifest: SettlementManifest, buffer: ArrayBuffer) {
        const dataMeta = manifest?.data
        if (!dataMeta) throw new Error('沉陷场 manifest 缺少 data 段')
        const expectedBytes = Number(dataMeta.byteLength || 0)
        if (expectedBytes && buffer.byteLength !== expectedBytes) {
            throw new Error(`沉陷场数组长度不符：manifest ${expectedBytes} B / 实际 ${buffer.byteLength} B`)
        }
        const floats = new Float32Array(buffer)
        const stages = Array.isArray(manifest.stages)
            ? manifest.stages.map((item, index) => ({
                index: Number(item.index ?? index),
                months: Number(item.months ?? 0),
                label: String(item.label ?? `${item.months ?? 0} 个月`),
                progress: Number(item.progress ?? 1),
                maxSubsidenceM: Number(item.maxSubsidenceM ?? 0),
                meanSubsidenceM: Number(item.meanSubsidenceM ?? 0),
                affectedVertices: Number(item.affectedVertices ?? 0),
                influenceRadiusM: Number(item.influenceRadiusM ?? 0),
                radiusScale: Number(item.radiusScale ?? 1),
            }))
            : []
        if (!stages.length) throw new Error('沉陷场 manifest 缺少 stages')

        const layers = new Map<string, LayerField>()
        for (const meta of dataMeta.layers || []) {
            const code = String(meta.code || '').toUpperCase()
            const count = Number(meta.vertexCount || 0)
            const stageStrideBytes = Number(meta.stageStrideBytes || count * 3 * 4)
            const stageFloats = Math.floor(stageStrideBytes / 4)
            const startFloat = Math.floor(Number(meta.byteOffset || 0) / 4)
            if (!code || count <= 0 || stageFloats < count * 3) continue
            const view = floats.subarray(startFloat, startFloat + stageFloats * stages.length)
            if (view.length < count * 3 * stages.length) continue
            let maxDzM = 0
            const stageMaxDzM = new Float32Array(stages.length)
            for (let stage = 0; stage < stages.length; stage += 1) {
                const base = stage * count * 3
                let stageMax = 0
                for (let vertex = 0; vertex < count; vertex += 1) {
                    const abs = Math.abs(view[base + vertex * 3 + 2])
                    if (abs > stageMax) stageMax = abs
                }
                stageMaxDzM[stage] = stageMax
                if (stageMax > maxDzM) maxDzM = stageMax
            }
            layers.set(code, { code, count, offsets: view, maxDzM, stageMaxDzM })
        }
        if (!layers.size) throw new Error('沉陷场 manifest 没有可用的 data.layers')

        this.manifest = manifest
        this.layers = layers
        this.stages = stages
        this._fieldName = String(manifest.fieldName || '')
        this._declaration = String(manifest.declaration || '模拟数据 · 非实测')
        this._dataKind = String(manifest.dataKind || 'simulated')
        this._unit = String(manifest.unit || 'm')
        this._generatedUtc = String(manifest.generatedUtc || '')
        this._maxSubsidenceM = Number(manifest.maxSubsidenceM || 0)
        this._vertexCount = Number((manifest.modelPackage || {}).totalVertices || 0)
        this._dataSha256 = String((manifest.data || {}).sha256 || '')
        this._colorMode = 'dz'
        this._baselineCompare = false
        this._stageIndex = Math.max(0, stages.length - 1)
        this.apply()
    }

    /** 绑定到已加载的地层模型。按 metadata.code / catalog_code 或 mesh 名匹配。 */
    attach(modelManager: {
        getAllModels(): Array<{ id: string; type: string; object: THREE.Object3D }>
    }): number {
        if (!this.loaded) return 0
        const existing = new Map<THREE.Mesh, MeshState>(this.states.map(state => [state.mesh, state]))
        const previous = this.states
        const next: MeshState[] = []
        this.issues = []

        const models = modelManager.getAllModels().filter(model => model.type === 'stratum')
        for (const model of models) {
            const metadata = ((model.object.userData?.modelData as any)?.metadata ?? {}) as Record<string, any>
            // Java 资产面板归一化为 code；旧 Python 资产用 catalog_code。
            const catalogCode = String(metadata.catalog_code ?? metadata.code ?? '').toUpperCase()
            const meshes: THREE.Mesh[] = []
            model.object.traverse(child => {
                if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh)
            })
            meshes.forEach((mesh, index) => {
                const known = existing.get(mesh)
                if (known) {
                    next.push(known)
                    return
                }
                const meshName = String(mesh.name || '').toUpperCase()
                const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | null
                if (!posAttr) return

                let layer: LayerField | undefined
                if (catalogCode.startsWith('COMBINED')) {
                    layer = this.layers.get(meshName)
                } else if (catalogCode && this.layers.has(catalogCode)) {
                    layer = this.layers.get(catalogCode)
                }
                // 回退：按顶点数唯一匹配（旧库 catalog_code 缺失时）。
                if (!layer) {
                    const candidates = [...this.layers.values()].filter(item => item.count === posAttr.count)
                    if (candidates.length === 1) layer = candidates[0]
                }
                if (!layer) {
                    this.issues.push({
                        mesh: mesh.name || `#${index}`,
                        layerCode: catalogCode || '(未识别)',
                        reason: '沉陷场里没有与该网格匹配的对象编码或顶点数',
                        actual: posAttr.count,
                    })
                    return
                }
                if (layer.count !== posAttr.count) {
                    this.issues.push({
                        mesh: mesh.name || `#${index}`,
                        layerCode: layer.code,
                        reason: '位移个数与顶点数不一致（沉陷场与这份 GLB 可能不是一对）',
                        expected: layer.count,
                        actual: posAttr.count,
                    })
                    return
                }
                next.push({ mesh, layerCode: layer.code, layer, gpu: null })
            })
        }
        this.states = next
        for (const state of previous) {
            if (!next.includes(state)) this.disposeGpuState(state)
        }
        this.apply()
        return this.states.length
    }

    setStage(index: number) {
        if (!this.stages.length) return
        this._stageIndex = Math.min(this.stages.length - 1, Math.max(0, Math.round(index)))
        this.apply()
    }

    setExaggeration(value: number) {
        this._exaggeration = Math.max(1, value)
        this.apply()
    }

    setColorMode(mode: SettlementFieldColorMode) {
        this._colorMode = mode
        this.apply()
    }

    setBaselineCompare(enabled: boolean) {
        this._baselineCompare = enabled
        this.apply()
    }

    /** 阶段/夸大/着色/基线都只改 uniform，不碰 position。 */
    private apply() {
        const stage = this.stages[this._stageIndex]
        this.shared.uSettleStage.value = this._stageIndex
        this.shared.uSettleExaggeration.value = this._exaggeration
        this.shared.uSettleDisplaceActive.value = this._baselineCompare ? 0 : 1
        this.shared.uSettleColorMode.value = this._colorMode === 'magnitude' ? 2 : 1
        this.shared.uSettleColorActive.value =
            this._baselineCompare || this._colorMode === 'original' ? 0 : 1
        this.shared.uSettleMaxDz.value = Math.max(Number(stage?.maxSubsidenceM || 0), 1e-6)

        const maxShift = this._exaggeration * this.stageMaxSubsidenceM
        for (const state of this.states) {
            if (!state.gpu) this.prepareGpuState(state)
            const sphere = state.mesh.geometry.boundingSphere
            if (state.gpu && sphere) sphere.radius = state.gpu.baseRadius + maxShift
        }
        this.syncGpuMaterials()
    }

    /** 为一个 mesh 建位移纹理与 `aSettleUv` 采样属性。 */
    private prepareGpuState(state: MeshState) {
        if (state.gpu) return
        const { count, offsets } = state.layer
        const stageCount = this.stages.length
        const width = Math.min(2048, Math.max(1, count))
        const rowsPerStage = Math.max(1, Math.ceil(count / width))
        const height = rowsPerStage * stageCount
        const data = new Float32Array(width * height * 4)
        const uv = new Float32Array(count * 2)
        for (let stage = 0; stage < stageCount; stage += 1) {
            const stageBase = stage * count * 3
            for (let vertex = 0; vertex < count; vertex += 1) {
                const source = stageBase + vertex * 3
                const row = Math.floor(vertex / width)
                const col = vertex % width
                const target = ((stage * rowsPerStage + row) * width + col) * 4
                data[target] = offsets[source]
                data[target + 1] = offsets[source + 1]
                data[target + 2] = offsets[source + 2]
                data[target + 3] = 1
                if (stage === 0) {
                    uv[vertex * 2] = (col + 0.5) / width
                    uv[vertex * 2 + 1] = (row + 0.5) / height
                }
            }
        }
        const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType)
        texture.minFilter = THREE.NearestFilter
        texture.magFilter = THREE.NearestFilter
        texture.generateMipmaps = false
        texture.flipY = false
        texture.needsUpdate = true

        const uvAttribute = new THREE.BufferAttribute(uv, 2)
        state.mesh.geometry.setAttribute('aSettleUv', uvAttribute)
        state.mesh.geometry.computeBoundingSphere()
        const baseRadius = state.mesh.geometry.boundingSphere?.radius ?? 1
        state.gpu = {
            texture,
            uvAttribute,
            patched: new Set(),
            originalHooks: new Map(),
            baseRadius,
            uniforms: {
                uSettleOffsetMap: { value: texture },
                uSettleStage: this.shared.uSettleStage,
                uSettleStageStep: { value: rowsPerStage / height },
                uSettleExaggeration: this.shared.uSettleExaggeration,
                uSettleDisplaceActive: this.shared.uSettleDisplaceActive,
                uSettleColorMode: this.shared.uSettleColorMode,
                uSettleColorActive: this.shared.uSettleColorActive,
                uSettleMaxDz: this.shared.uSettleMaxDz,
            },
        }
    }

    /** 注入当前材质（含高亮时临时替换的材质）；可重复调用。 */
    syncGpuMaterials() {
        for (const state of this.states) {
            if (!state.gpu) this.prepareGpuState(state)
            const materials = Array.isArray(state.mesh.material)
                ? state.mesh.material
                : [state.mesh.material]
            for (const material of materials as THREE.Material[]) {
                if (material) this.patchMaterial(state, material)
            }
        }
    }

    private patchMaterial(state: MeshState, material: THREE.Material) {
        const gpu = state.gpu
        if (!gpu || gpu.patched.has(material)) return
        const original = { onBeforeCompile: material.onBeforeCompile }
        gpu.originalHooks.set(material, original)
        material.onBeforeCompile = (shader: any) => {
            original.onBeforeCompile.call(material, shader, undefined as any)
            Object.assign(shader.uniforms, gpu.uniforms)
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', `#include <common>\n${VERTEX_DECL}`)
                .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`)
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>\n${FRAGMENT_DECL}`)
                .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_BODY}`)
        }
        gpu.patched.add(material)
        material.needsUpdate = true
    }

    private disposeGpuState(state: MeshState) {
        const gpu = state.gpu
        if (!gpu) return
        for (const material of gpu.patched) {
            const original = gpu.originalHooks.get(material)
            if (!original) continue
            material.onBeforeCompile = original.onBeforeCompile
            material.needsUpdate = true
        }
        gpu.patched.clear()
        gpu.originalHooks.clear()
        gpu.texture.dispose()
        const geometry = state.mesh.geometry
        if (geometry.getAttribute('aSettleUv') === gpu.uvAttribute) {
            geometry.deleteAttribute('aSettleUv')
        }
        geometry.computeBoundingSphere()
        state.gpu = null
    }

    /**
     * 退出沉陷渲染，但保留 CPU 端 manifest / 逐层位移数组。
     * P5-3a 的 |dz| 标量着色在沉陷对比关闭后仍需要逐对象最大 |dz|；
     * GPU 纹理、aSettleUv 与着色器注入仍全部释放。
     */
    releaseRenderBinding() {
        for (const state of this.states) this.disposeGpuState(state)
        this.states = []
        this.issues = []
        this._baselineCompare = false
    }

    /** 退出沉陷：摘除注入、释放纹理、移除采样属性。 */
    detach() {
        this.releaseRenderBinding()
        this.manifest = null
        this.layers.clear()
        this.stages = []
    }
}
