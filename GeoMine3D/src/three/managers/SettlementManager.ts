import * as THREE from 'three'
import { refitBvhForGeometry } from '@/three/core/bvh'

/**
 * 沉陷位移场加载与"沉陷前后"几何变形。
 *
 * 数据来源:`/static/models/settlement/`
 *   - vertex_offsets.index.json  每层位移段的元信息
 *   - vertex_offsets.bin         各层位移数组(连续 float32 三元组)
 *
 * 注意:这套位移数组只对应**旧 14 层基线包**,且是模拟沉陷场
 * (见 `server/static/models/settlement/offset_validation_report.md`,最大沉降 3.199 m);
 * 正式 12-04 融合包没有配套位移数组。论文/界面统一标注“旧 14 层基线包历史演示”,
 * 不得写成正式包成果。
 *
 * 两条渲染路径
 * ------------
 * 1. **CPU 路径(默认,兼容性优先)**:位移直接写回 `geometry.attributes.position`,
 *    着色写入 `color` 顶点属性。它与既有工具(剖切/炸开/拾取/高亮/透明度)天然兼容,
 *    但每个顶点的 position/color 都要在 JS 里重算,顶点多时主线程压力大。
 * 2. **GPU 路径(F5,图 5-8 演示)**:位移存进 `THREE.DataTexture`,顶点着色器
 *    `texture2D` 采样后加到 `transformed`,片元着色器按位移模长映射色带;
 *    **基线 position 属性完全不动**,切换 t/夸大/着色模式只改 uniform,
 *    不再有逐顶点 CPU 写入。代价是拾取、剖切、BVH 仍按基线几何计算
 *    (GPU 变形不回读),所以 CPU 路径保留为默认。
 *
 * 为什么两条路径都保留
 * --------------------
 * 本工程 67~70% 的顶点在沉陷前后严格共面,双模型同屏叠加必然大面积 z-fighting,
 * 所以两条路径都采用"单模型 + 位移"而不是"双模型叠加"。CPU 路径兼容既有工具;
 * GPU 路径用于演示"位移常驻显存、参数只改 uniform"的性能取舍(论文标"历史演示")。
 *
 * 位移语义(两条路径一致):
 *   position_settled = position_base + exaggeration · t · offset
 *   t = 0 沉陷前,t = 1 沉陷后;exaggeration 是**纯显示端**夸大倍数
 *   (真实沉降仅数米,×20 后仍不显眼,故需要额外夸大,图例上必须标注)。
 */

export type SettlementColorMode = 'original' | 'dz' | 'magnitude'

/**
 * 渲染路径。
 * - `cpu`:逐顶点改 geometry.position / color(默认,与拾取/剖切一致);
 * - `gpu`:DataTexture 存位移 + 顶点/片元着色器(基线几何不动,参数只改 uniform)。
 */
export type SettlementRenderMode = 'cpu' | 'gpu'

export interface SettlementLayerMeta {
    code: string
    count: number
    byteOffset: number
    byteLength: number
    baseGlbSha256: string
}

export interface SettlementIndex {
    schemaVersion: string
    generatedUtc: string
    layout: string
    dtype: string
    components: number
    unit: string
    dzSign: string
    originRestore: { x: number; y: number; z: number }
    displayZScale: number
    maxSubsidenceM: number
    maxHorizontalM: number
    workingsFollowSettlement: boolean
    layers: SettlementLayerMeta[]
    statistics?: Record<string, any>
}

/**
 * GPU 路径下逐 mesh 的着色器资源。
 *
 * 位移纹理布局:RGBA32F,每像素 4 个 float = (dx, dy, dz, 1)。
 * 由于单边纹理尺寸上限通常 16384,顶点数可能到 3 万+,所以按 2048 列折行存成 2D:
 *   texel = (v % width, floor(v / width))
 * 顶点上额外挂一个 `aSettleUv`(vec2)属性,存放该顶点的归一化采样坐标;
 * 这样不需要 GLSL3 的 `gl_VertexID`/`texelFetch`,内建材质也能直接注入。
 *
 * uniforms 说明(每个 mesh 一份,公共项共享同一个对象引用):
 *   uSettleOffsetMap       位移纹理(sampler2D)
 *   uSettleTime            变形进程 t,0=沉陷前,1=沉陷后
 *   uSettleExaggeration    纯显示端夸大倍数
 *   uSettleDisplaceActive  是否施加位移(1/0),关闭对比时保留程序、仅置 0
 *   uSettleColorMode       0=地层原色 1=竖向位移 2=位移模长
 *   uSettleColorActive     是否覆盖颜色(1/0)
 *   uSettleMaxDz/MaxMag    色带归一化参考量(真实米制,夸大倍数在分子分母抵消)
 */
interface GpuUniforms {
    uSettleOffsetMap: { value: THREE.DataTexture }
    uSettleTime: { value: number }
    uSettleExaggeration: { value: number }
    uSettleDisplaceActive: { value: number }
    uSettleColorMode: { value: number }
    uSettleColorActive: { value: number }
    uSettleMaxDz: { value: number }
    uSettleMaxMag: { value: number }
}

interface MeshGpuState {
    /** 该 mesh 的位移纹理(RGBA32F,2048 列折行) */
    texture: THREE.DataTexture
    uniforms: GpuUniforms
    /** 顶点采样坐标属性;离开 GPU 路径时从 geometry 上摘除 */
    uvAttribute: THREE.BufferAttribute
    /** 已注入着色器的材质(含高亮时临时替换的材质) */
    patched: Set<THREE.Material>
    /** 注入前的 onBeforeCompile,退出 GPU 路径时原样恢复 */
    originalHooks: Map<THREE.Material, { onBeforeCompile: THREE.Material['onBeforeCompile'] }>
    /** 基线包围球半径(GPU 位移不回写几何,需按位移量手动放大用于视锥剔除) */
    baseRadius: number
}

/** 单个 mesh 的变形状态 */
interface MeshState {
    mesh: THREE.Mesh
    base: Float32Array          // 基线顶点(拷贝,不可变)
    offset: Float32Array        // 该顶点对应的位移
    dz: Float32Array            // 竖向位移(着色用,避免每次重算)
    baseColorAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null
    baseVertexColors: boolean
    /** 仅 GPU 路径存在;CPU 路径为 null */
    gpu: MeshGpuState | null
}

/**
 * 单个 mesh 未能绑定位移场的原因。
 *
 * 存在的理由:以前这里只有一句 console.warn,用户侧只能看到“未绑定到地层”,
 * 却不知道究竟是没数据、层号没认出来、还是顶点数不匹配。现在把它结构化,
 * 由工具箱原样展示出来。
 */
export interface SettlementBindIssue {
    mesh: string
    layerCode: string
    reason: string
    /** 位移场里的顶点个数(展示用) */
    expected?: number
    /** GLB 里的顶点个数(展示用) */
    actual?: number
}

const DEFAULT_BASE_URL = '/static/models/settlement'

/**
 * GPU 路径的着色器注入片段。
 *
 * 采用 `onBeforeCompile` 注入内建 Lambert/Standard 材质,而不是换 ShaderMaterial:
 * - 保留原有光照、剖切、贴图与色调映射;
 * - 只替换 `#include <begin_vertex>`(顶点位移)与 `#include <color_fragment>`(色带)。
 * 注意:GLSL 里只写英文注释,避免驱动对非 ASCII 注释的兼容性问题;
 * 中文口径说明集中在本文件的 uniform 注释里。
 */
const SETTLE_GPU_VERTEX_DECL = /* glsl */`
attribute vec2 aSettleUv;          // per-vertex texel coordinate into uSettleOffsetMap
uniform sampler2D uSettleOffsetMap; // RGBA32F: (dx, dy, dz, 1), meters
uniform float uSettleTime;          // 0 = before settlement, 1 = after
uniform float uSettleExaggeration;  // display-only exaggeration
uniform float uSettleDisplaceActive;// 1 = apply displacement, 0 = keep base geometry
varying float vSettleMagnitude;     // |offset| in meters, interpolated to fragment
varying float vSettleDz;            // |vertical offset| in meters
`

const SETTLE_GPU_VERTEX_BODY = /* glsl */`
vec4 settleSample = texture2D(uSettleOffsetMap, aSettleUv);
vSettleMagnitude = length(settleSample.xyz);
vSettleDz = abs(settleSample.z);
transformed += settleSample.xyz * (uSettleTime * uSettleExaggeration * uSettleDisplaceActive);
`

const SETTLE_GPU_FRAGMENT_DECL = /* glsl */`
uniform float uSettleColorMode;     // 1 = vertical displacement, 2 = displacement magnitude
uniform float uSettleColorActive;   // 1 = override color, 0 = original stratum color
uniform float uSettleMaxDz;         // normalization reference, meters
uniform float uSettleMaxMag;        // normalization reference, meters
varying float vSettleMagnitude;
varying float vSettleDz;

vec3 settleHsl2Rgb(vec3 hsl) {
    vec3 rgb = clamp(abs(mod(hsl.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return hsl.z + hsl.y * (rgb - 0.5) * (1.0 - abs(2.0 * hsl.z - 1.0));
}
`

const SETTLE_GPU_FRAGMENT_BODY = /* glsl */`
if (uSettleColorActive > 0.5) {
    float settleT = uSettleColorMode > 1.5
        ? vSettleMagnitude / max(uSettleMaxMag, 1e-6)
        : vSettleDz / max(uSettleMaxDz, 1e-6);
    settleT = clamp(settleT, 0.0, 1.0);
    // Keep the exact CPU-path semantics: THREE.Color.setHSL() writes into the
    // working (linear-sRGB) color space by default, so no sRGB transfer here.
    vec3 settleRamp = settleHsl2Rgb(
        vec3(0.62 * (1.0 - settleT), 0.72, 0.30 + 0.32 * settleT));
    // CPU path writes the ramp into a vertex color, which three multiplies with the
    // material diffuse color. Multiplying here reproduces that result exactly.
    diffuseColor.rgb *= settleRamp;
}
`

export class SettlementManager {
    private baseUrl: string
    private index: SettlementIndex | null = null
    private offsetBlob: ArrayBuffer | null = null
    private offsetByLayer = new Map<string, Float32Array>()
    private states: MeshState[] = []
    private _t = 0
    private _exaggeration = 1
    private _colorMode: SettlementColorMode = 'original'
    private _renderMode: SettlementRenderMode = 'cpu'
    /** 已应用的最大竖向位移(显示单位),供图例与相机取景使用 */
    private _appliedMaxDz = 0
    /** 着色归一化的参考量(真实尺度,夸大倍数在分子分母上抵消) */
    private _maxDzReal = 1
    private _maxMagReal = 1
    private issues: SettlementBindIssue[] = []
    /**
     * GPU 路径各 mesh 共享的 uniform 对象。
     *
     * 这里刻意把 t / 夸大 / 着色模式等公共量做成**同一个对象引用**:
     * 每帧或每次拖滑块只改这些对象的 `.value`,不需要重新编译着色器,
     * 也不需要遍历顶点数组。这正是 F5 相对 CPU 路径的核心取舍。
     */
    private gpuShared = {
        uSettleTime: { value: 0 },
        uSettleExaggeration: { value: 1 },
        uSettleDisplaceActive: { value: 1 },
        uSettleColorMode: { value: 1 },
        uSettleColorActive: { value: 0 },
        uSettleMaxDz: { value: 1 },
        uSettleMaxMag: { value: 1 },
    }


    constructor(baseUrl: string = DEFAULT_BASE_URL) {
        this.baseUrl = baseUrl
    }

    /** 只拉了索引(几 KB),尚未拉位移数据 */
    get indexLoaded() { return this.index !== null }
    /**
     * 位移数据是否就绪。
     *
     * 注意:这里**不能**用 `index !== null` 判断。页面挂载时会预取索引
     * (为了在启用前就显示最大沉降等读数),若把“有索引”当成“已就绪”,
     * 启用时就会跳过 4.4 MB 数据的加载,最终表现为“已加载地层却提示未绑定”。
     */
    get loaded() { return this.offsetBlob !== null }
    get meta(): SettlementIndex | null { return this.index }
    /** 上一次 attach 的逐条结果,供 UI 展示“为什么没绑上” */
    get lastIssues(): SettlementBindIssue[] { return this.issues }
    get time() { return this._t }
    get exaggeration() { return this._exaggeration }
    get colorMode() { return this._colorMode }
    get renderMode() { return this._renderMode }
    get attachedCount() { return this.states.length }
    get appliedMaxDz() { return this._appliedMaxDz }
    get maxDzReal() { return this._maxDzReal }
    get maxMagReal() { return this._maxMagReal }

    /**
     * GPU 路径统计(供证据脚本/面板核对"位移确实在显存里"):
     * - meshes:已挂载位移纹理的 mesh 数
     * - texels:纹理像素总数(= 顶点数,含 2048 列折行的 padding)
     * - bytes:RGBA32F 纹理字节数
     * - patchedPrograms:已注入着色器的材质数
     */
    get gpuStats() {
        let meshes = 0
        let texels = 0
        let bytes = 0
        let patchedPrograms = 0
        for (const st of this.states) {
            if (!st.gpu) continue
            meshes += 1
            const image = st.gpu.texture.image as { width: number; height: number }
            texels += image.width * image.height
            bytes += image.width * image.height * 4 * 4
            patchedPrograms += st.gpu.patched.size
        }
        return { meshes, texels, bytes, patchedPrograms }
    }


    /** 拉取索引(仅几 KB)。用于在尚未启用时就能显示最大沉降等元信息 */
    async loadIndex(): Promise<SettlementIndex> {
        if (this.index) return this.index
        const idxResp = await fetch(`${this.baseUrl}/vertex_offsets.index.json`,
            { cache: 'no-store' })
        if (!idxResp.ok) {
            throw new Error(
                `位移场索引 HTTP ${idxResp.status}：${this.baseUrl}/vertex_offsets.index.json`)
        }
        // 常见坑：后端未挂载 /static 时会被 SPA 兜底路由接管，返回 index.html。
        // 这类响应 res.ok 为 true，必须靠 content-type 识别，否则会报难以理解的 JSON 解析错误。
        const idxType = idxResp.headers.get('content-type') || ''
        if (!idxType.includes('json')) {
            const len = idxResp.headers.get('content-length') || '(无)'
            const age = idxResp.headers.get('age') || '(无)'
            throw new Error(
                `位移场路径未指向静态文件（返回 ${idxType || '未知类型'}，content-length ${len}，age ${age}）。` +
                '若地址栏直接打开该 URL 是正常 JSON，说明浏览器缓存了旧的失败响应，' +
                '请 Ctrl+Shift+R 强刷。否则请确认后端已挂载 /static/models（backend/app/main.py）并重启。')
        }
        this.index = (await idxResp.json()) as SettlementIndex
        return this.index
    }

    /** 拉取位移场数据(一次即可,约 4 MB) */
    async load(): Promise<SettlementIndex> {
        const index = this.index ?? await this.loadIndex()
        if (this.offsetBlob) return index

        const binResp = await fetch(`${this.baseUrl}/vertex_offsets.bin`, { cache: 'no-store' })
        if (!binResp.ok) {
            throw new Error(
                `位移场数据 HTTP ${binResp.status}：${this.baseUrl}/vertex_offsets.bin`)
        }
        this.offsetBlob = await binResp.arrayBuffer()
        if (this.offsetBlob.byteLength < 12) {
            throw new Error('位移场二进制文件异常（长度不足），请检查文件是否完整。')
        }
        for (const layer of index.layers) {
            this.offsetByLayer.set(
                layer.code.toUpperCase(),
                new Float32Array(this.offsetBlob, layer.byteOffset, layer.count * 3),
            )
        }
        return index
    }

    /** 把位移场绑定到已加载的地层模型上 */
    attach(modelManager: { getAllModels(): Array<{ id: string; type: string; object: THREE.Object3D }> }): number {
        const index = this.index
        if (!index) return 0
        // 增量绑定:已绑定的 mesh 必须复用原状态。
        // 否则新增一层模型时会重新挂载全量,把“已变形后的位置”当成新基线,越拉越远。
        const existing = new Map<THREE.Mesh, MeshState>(this.states.map(s => [s.mesh, s]))
        const previousStates = this.states
        const next: MeshState[] = []
        this.issues = []
        this._maxDzReal = 1
        this._maxMagReal = 1
        if (!this.offsetBlob) {
            // 只拉了索引、位移数据未到时会走到这里。必须显式报出,
            // 否则现场表现就是“地层已加载但提示未绑定”。
            this.issues.push({
                mesh: '-', layerCode: '-',
                reason: '位移场数据尚未加载(仅拉取了索引),请关闭后重新启用沉陷对比。',
            })
            return 0
        }
        const models = modelManager.getAllModels().filter(m => m.type === 'stratum')
        for (const model of models) {
            const code = String((model.object.userData?.modelData as any)?.metadata?.catalog_code ?? '')
                .toUpperCase()
            const meshes: THREE.Mesh[] = []
            model.object.traverse(child => {
                if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh)
            })
            meshes.forEach((mesh, i) => {
                const known = existing.get(mesh)
                if (known) {
                    next.push(known)
                    let layerMaxDz = 0
                    let layerMaxMag = 0
                    for (let v = 0; v < known.dz.length; v += 1) {
                        const ad = Math.abs(known.dz[v])
                        if (ad > layerMaxDz) layerMaxDz = ad
                        const ii = v * 3
                        const m = Math.hypot(known.offset[ii], known.offset[ii + 1], known.offset[ii + 2])
                        if (m > layerMaxMag) layerMaxMag = m
                    }
                    this._maxDzReal = Math.max(this._maxDzReal, layerMaxDz)
                    this._maxMagReal = Math.max(this._maxMagReal, layerMaxMag)
                    return
                }
                // 单层模型:整包共用该层位移;合并模型:按 GLB mesh 名(L01..L14)匹配
                const meshCode = (mesh.name || '').trim().toUpperCase()
                let layerCode = ''
                if (/^L\d{2}$/.test(code) && meshes.length === 1) layerCode = code
                else if (/^L\d{2}$/.test(meshCode)) layerCode = meshCode
                else if (/^L\d{2}$/.test(code)) layerCode = code
                const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
                if (!posAttr) return
                let offset = layerCode ? this.offsetByLayer.get(layerCode) : undefined
                if (!offset || offset.length !== posAttr.count * 3) {
                    // 回退:按顶点数唯一匹配。
                    // 用于 metadata.catalog_code 缺失(旧库导入)或层号写错的情况;
                    // 每层表面顶点数基本唯一,匹配到唯一候选才采纳。
                    const cands = index.layers.filter(l => l.count === posAttr.count)
                    if (cands.length === 1) {
                        const chosen = cands[0].code
                        const alt = this.offsetByLayer.get(chosen)
                        if (alt) {
                            if (layerCode && layerCode !== chosen) {
                                console.warn(
                                    `[Settlement] ${layerCode} 位移与顶点数不符,` +
                                    `按顶点数改判为 ${chosen}`)
                            }
                            layerCode = chosen
                            offset = alt
                        }
                    }
                }
                if (!offset) {
                    const expected = this.offsetByLayer.get(layerCode)?.length
                    this.issues.push({
                        mesh: mesh.name || `#${i}`,
                        layerCode: layerCode || '(未识别)',
                        reason: layerCode
                            ? '位移场里没有该层的位移数据'
                            : '未能从 catalog_code / mesh 名 / 顶点数识别出层号',
                        expected: expected ? expected / 3 : undefined,
                        actual: posAttr.count,
                    })
                    return
                }
                if (offset.length !== posAttr.count * 3) {
                    this.issues.push({
                        mesh: mesh.name || `#${i}`,
                        layerCode,
                        reason: '位移个数与顶点数不一致(位移场与这份 GLB 可能不是一对)',
                        expected: offset.length / 3,
                        actual: posAttr.count,
                    })
                    return
                }
                const base = new Float32Array(posAttr.array as ArrayLike<number>)
                const dz = new Float32Array(posAttr.count)
                let layerMaxDz = 0
                let layerMaxMag = 0
                for (let v = 0; v < posAttr.count; v += 1) {
                    const i3 = v * 3
                    dz[v] = offset[i3 + 2]
                    const ad = Math.abs(offset[i3 + 2])
                    if (ad > layerMaxDz) layerMaxDz = ad
                    const m = Math.hypot(offset[i3], offset[i3 + 1], offset[i3 + 2])
                    if (m > layerMaxMag) layerMaxMag = m
                }
                this._maxDzReal = Math.max(this._maxDzReal, layerMaxDz)
                this._maxMagReal = Math.max(this._maxMagReal, layerMaxMag)
                const colorAttr = mesh.geometry.getAttribute('color')
                const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
                next.push({
                    mesh,
                    base,
                    offset,
                    dz,
                    baseColorAttr: colorAttr ?? null,
                    baseVertexColors: material ? Boolean((material as any).vertexColors) : false,
                    gpu: null,
                })
            })
        }
        this.states = next
        // 增量绑定会丢掉已卸载的 mesh；其 GPU 纹理/材质注入必须显式释放，
        // 否则反复加载/卸载地层时纹理计数会持续增长（F5 的显存泄漏点）。
        for (const st of previousStates) {
            if (!next.includes(st)) this.disposeGpuState(st)
        }
        this.apply()
        return this.states.length
    }

    /** 把位置恢复到基线(卸载前必须调,否则再加载会以变形位置为基线) */
    restoreBase() {
        for (const st of this.states) {
            const posAttr = st.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
            ;(posAttr.array as Float32Array).set(st.base)
            posAttr.needsUpdate = true
            st.mesh.geometry.computeBoundingSphere()
            st.mesh.geometry.computeBoundingBox()
            // 顶点被原地挪动后 BVH 的节点包围盒会过期,必须 refit,
            // 否则沉陷对比开启时射线可能漏掉已经移出旧包围盒的三角形。
            refitBvhForGeometry(st.mesh.geometry)
            // 同步还原原始颜色属性与顶点色开关(与 applyVertexColors 的改动对称),
            // 否则关闭对比后模型会停留在上一次的着色状态。
            if (st.baseColorAttr) {
                if (st.mesh.geometry.getAttribute('color') !== st.baseColorAttr) {
                    st.mesh.geometry.setAttribute('color', st.baseColorAttr)
                }
            } else if (st.mesh.geometry.getAttribute('color')) {
                st.mesh.geometry.deleteAttribute('color')
            }
            const mats = Array.isArray(st.mesh.material) ? st.mesh.material : [st.mesh.material]
            for (const mat of mats as any[]) {
                if (mat.vertexColors !== st.baseVertexColors) {
                    mat.vertexColors = st.baseVertexColors
                    mat.needsUpdate = true
                }
            }
        }
    }

    detach() {
        this.restoreBase()
        this.disposeAllGpu()
        this.states = []
        this.issues = []
        this._t = 0
        this._appliedMaxDz = 0
        this._maxDzReal = 1
        this._maxMagReal = 1
    }

    /**
     * 切换渲染路径。
     *
     * 切换前必须先 `restoreBase()`:CPU 路径可能已经把 position 改成"沉陷后",
     * 若直接切到 GPU,着色器会在变形后的基线上再叠一次位移(双重位移)。
     * GPU 路径本身从不改 position,所以 CPU 切 GPU 时 restoreBase 是幂等的。
     */
    setRenderMode(mode: SettlementRenderMode) {
        if (mode === this._renderMode) return
        const wasGpu = this._renderMode === 'gpu'
        this.restoreBase()
        if (wasGpu) this.disposeAllGpu()
        this._renderMode = mode
        this.apply()
        if (mode === 'gpu') this.syncGpuMaterials()
    }


    setTime(t: number) {
        this._t = Math.min(1, Math.max(0, t))
        this.apply()
    }

    setExaggeration(x: number) {
        this._exaggeration = Math.max(1, x)
        this.apply()
    }

    setColorMode(mode: SettlementColorMode) {
        this._colorMode = mode
        this.apply()
    }

    /** 重置到沉陷前 */
    reset() {
        this._t = 0
        this.apply()
    }

    // ------------------------------------------------------------------
    private apply() {
        if (this._renderMode === 'gpu') {
            this.applyGpu()
            return
        }
        const k = this._exaggeration * this._t
        let maxDz = 0
        for (const st of this.states) {
            const posAttr = st.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
            const arr = posAttr.array as Float32Array
            const n = posAttr.count
            for (let v = 0; v < n; v += 1) {
                const i3 = v * 3
                const ox = st.offset[i3]
                const oy = st.offset[i3 + 1]
                const oz = st.offset[i3 + 2]
                arr[i3] = st.base[i3] + k * ox
                arr[i3 + 1] = st.base[i3 + 1] + k * oy
                arr[i3 + 2] = st.base[i3 + 2] + k * oz
                const a = Math.abs(k * oz)
                if (a > maxDz) maxDz = a
            }
            posAttr.needsUpdate = true
            // 位移会改变包围体,必须重算,否则视锥剔除/相机取景会出错
            st.mesh.geometry.computeBoundingSphere()
            st.mesh.geometry.computeBoundingBox()
            // 同步 refit BVH,保证沉陷位移后拾取仍然命中变形后的表面
            refitBvhForGeometry(st.mesh.geometry)
            this.applyVertexColors(st)
        }
        this._appliedMaxDz = maxDz
    }

    // ==================== GPU 路径(F5,图 5-8) ====================

    /**
     * GPU 路径的"应用":只更新 uniform 与包围球,不遍历顶点。
     *
     * 与 CPU 路径的 `apply()` 对比:CPU 每次拖滑块要重算全部 position/color,
     * 这里只有 7 个 float uniform + 逐 mesh 半径,顶点数再大也不增加主线程开销。
     */
    private applyGpu() {
        const k = this._exaggeration * this._t
        const shared = this.gpuShared
        shared.uSettleTime.value = this._t
        shared.uSettleExaggeration.value = this._exaggeration
        shared.uSettleDisplaceActive.value = 1
        shared.uSettleColorMode.value = this._colorMode === 'magnitude' ? 2 : 1
        shared.uSettleColorActive.value = this._colorMode === 'original' ? 0 : 1
        shared.uSettleMaxDz.value = Math.max(this._maxDzReal, 1e-6)
        shared.uSettleMaxMag.value = Math.max(this._maxMagReal, 1e-6)

        for (const st of this.states) {
            if (!st.gpu) this.prepareGpuState(st)
            // GPU 位移不回写几何,视锥剔除仍用基线包围球;按最大位移把半径放大,
            // 否则夸大倍数较大时模型边缘可能被误剔除。
            const sphere = st.mesh.geometry.boundingSphere
            if (st.gpu && sphere) {
                sphere.radius = st.gpu.baseRadius + k * this._maxMagReal
            }
        }
        this._appliedMaxDz = k * this._maxDzReal
        this.syncGpuMaterials()
    }

    /**
     * 为一个 mesh 准备位移纹理与采样属性。
     *
     * 纹理为 RGBA32F(width×height),RGBA 分别存 (dx, dy, dz, 1)。
     * 顶点数是 3 万量级,超过常见 16384 的单边上限,所以按 2048 列折行。
     * 采样用 NearestFilter:位移是逐顶点的精确值,不能做线性插值,
     * 否则顶点会采样到相邻顶点的位移而产生"涂抹"。
     */
    private prepareGpuState(st: MeshState) {
        if (st.gpu) return
        const count = st.offset.length / 3
        const width = Math.min(2048, Math.max(1, count))
        const height = Math.max(1, Math.ceil(count / width))
        const data = new Float32Array(width * height * 4)
        const uv = new Float32Array(count * 2)
        for (let v = 0; v < count; v += 1) {
            const s = v * 3
            const d = v * 4
            data[d] = st.offset[s]
            data[d + 1] = st.offset[s + 1]
            data[d + 2] = st.offset[s + 2]
            data[d + 3] = 1
            uv[v * 2] = ((v % width) + 0.5) / width
            uv[v * 2 + 1] = (Math.floor(v / width) + 0.5) / height
        }
        const texture = new THREE.DataTexture(
            data, width, height, THREE.RGBAFormat, THREE.FloatType)
        texture.minFilter = THREE.NearestFilter
        texture.magFilter = THREE.NearestFilter
        texture.generateMipmaps = false
        texture.flipY = false
        texture.needsUpdate = true

        const mesh = st.mesh
        const uvAttribute = new THREE.BufferAttribute(uv, 2)
        mesh.geometry.setAttribute('aSettleUv', uvAttribute)
        mesh.geometry.computeBoundingSphere()
        const baseRadius = mesh.geometry.boundingSphere?.radius ?? 1
        st.gpu = {
            texture,
            uniforms: { uSettleOffsetMap: { value: texture }, ...this.gpuShared },
            uvAttribute,
            patched: new Set(),
            originalHooks: new Map(),
            baseRadius,
        }
    }

    /**
     * 把位移/着色注入当前材质。
     *
     * 本工程的 `HighlightManager` 会把材质整块替换成临时高亮材质;
     * 因此这里不缓存"材质对象",而是每次 sync 时检查当前材质的注入集合,
     * 新材质(含高亮临时材质)会补注入同一套 uniforms;退出时逐个恢复
     * 注入前的 `onBeforeCompile`。
     */
    syncGpuMaterials() {
        if (this._renderMode !== 'gpu') return
        for (const st of this.states) {
            if (!st.gpu) this.prepareGpuState(st)
            const mats = Array.isArray(st.mesh.material) ? st.mesh.material : [st.mesh.material]
            for (const mat of mats as THREE.Material[]) {
                if (mat) this.patchGpuMaterial(st, mat)
            }
        }
    }

    private patchGpuMaterial(st: MeshState, material: THREE.Material) {
        const gpu = st.gpu
        if (!gpu || gpu.patched.has(material)) return
        const original = { onBeforeCompile: material.onBeforeCompile }
        gpu.originalHooks.set(material, original)
        material.onBeforeCompile = (shader: any) => {
            // 先执行材质原有的注入(可能是别处挂的剖切/自定义逻辑),再叠加沉陷
            original.onBeforeCompile.call(material, shader, undefined as any)
            Object.assign(shader.uniforms, gpu.uniforms)
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', `#include <common>\n${SETTLE_GPU_VERTEX_DECL}`)
                .replace('#include <begin_vertex>', `#include <begin_vertex>\n${SETTLE_GPU_VERTEX_BODY}`)
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>\n${SETTLE_GPU_FRAGMENT_DECL}`)
                .replace('#include <color_fragment>', `#include <color_fragment>\n${SETTLE_GPU_FRAGMENT_BODY}`)
        }
        gpu.patched.add(material)
        material.needsUpdate = true
    }

    /** 摘除注入、释放纹理与采样属性(只在该 mesh 退出 GPU 路径时调用) */
    private disposeGpuState(st: MeshState) {
        const gpu = st.gpu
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
        const geometry = st.mesh.geometry
        if (geometry.getAttribute('aSettleUv') === gpu.uvAttribute) {
            geometry.deleteAttribute('aSettleUv')
        }
        geometry.computeBoundingSphere()
        st.gpu = null
    }

    private disposeAllGpu() {
        for (const st of this.states) this.disposeGpuState(st)
    }


    private applyVertexColors(st: MeshState) {
        const geo = st.mesh.geometry
        const posCount = (geo.getAttribute('position') as THREE.BufferAttribute).count
        let colorAttr = geo.getAttribute('color') as THREE.BufferAttribute | null

        if (this._colorMode === 'original') {
            // 恢复原始颜色属性对象与材质顶点色开关(类型/归一化语义都不变)
            if (st.baseColorAttr) {
                if (colorAttr !== st.baseColorAttr) geo.setAttribute('color', st.baseColorAttr)
            } else if (colorAttr) {
                geo.deleteAttribute('color')
            }
        } else {
            // 着色写入必须用 Float32 RGBA:GLB 自带的 COLOR_0 可能是 Uint8 归一化,
            // 直接按 0~1 浮点写进去会被截断成 0,着色表现为完全失效。
            if (!colorAttr || colorAttr.count !== posCount || !(colorAttr.array instanceof Float32Array)) {
                colorAttr = new THREE.BufferAttribute(new Float32Array(posCount * 4), 4)
                geo.setAttribute('color', colorAttr)
            }
            const arr = colorAttr.array as Float32Array
            const ref = this._colorMode === 'dz' ? this._maxDzReal : this._maxMagReal
            const tmp = new THREE.Color()
            for (let v = 0; v < posCount; v += 1) {
                let u: number
                if (this._colorMode === 'dz') {
                    u = Math.abs(st.dz[v]) / ref
                } else {
                    const i3 = v * 3
                    u = Math.hypot(st.offset[i3], st.offset[i3 + 1], st.offset[i3 + 2]) / ref
                }
                u = Math.min(1, Math.max(0, u))
                // 深青(无位移)→ 黄红(最大沉降)
                tmp.setHSL(0.62 * (1 - u), 0.72, 0.30 + 0.32 * u)
                arr[v * 4] = tmp.r
                arr[v * 4 + 1] = tmp.g
                arr[v * 4 + 2] = tmp.b
                arr[v * 4 + 3] = 1
            }
            colorAttr.needsUpdate = true
        }
        // 材质的 vertexColors 开关必须与着色模式联动:
        // 关闭时 three.js 不读取 color attribute,dz/magnitude 着色会完全无效;
        // 而对没有原始顶点色的 GLB 常开它会把模型渲染成黑面。
        const wantVertexColors = this._colorMode !== 'original' || st.baseVertexColors
        const mats = Array.isArray(st.mesh.material) ? st.mesh.material : [st.mesh.material]
        for (const mat of mats as any[]) {
            if (mat.vertexColors !== wantVertexColors) {
                mat.vertexColors = wantVertexColors
                mat.needsUpdate = true
            }
        }
    }
}
