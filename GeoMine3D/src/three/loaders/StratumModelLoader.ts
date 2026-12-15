import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader'
import type { ModelItem } from '@/types'

// DRACO 解码器路径（CDN，支持 Draco 压缩的 GLB 文件）
const DRACO_DECODER_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/'

// 创建带 DRACO 支持的 GLTF 加载器。
function createLoader(): GLTFLoader {
    const loader = new GLTFLoader()
    const dracoLoader = new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    loader.setDRACOLoader(dracoLoader)
    return loader
}

export class StratumModelLoader {
    private loader = createLoader()

    // 为地层分层按索引生成稳定颜色。
    private generateLayerColor(index: number): number {
        const colors = [
            0x2e8b57,
            0xdaa520,
            0x2e8b57,
            0x000000,
            0xd2691e,
            0x20b2aa,
            0xcd853f,
            0x20b2aa,
            0x778899,
            0xf0e68c,
        ]
        return colors[index % colors.length]
    }

    // 加载地层模型并为每个网格注入渲染样式与业务元数据。
    // catalog 交付包模型携带 color_hex / local_coordinates / vertical_scale 元数据:
    // 单层模型直接使用地层配色与名称,局部高程按建议比例做竖向夸张(仅显示);
    // 合并模型通过 layer_colors / layer_names 按 mesh 名(L01…)映射每层样式。
    async load(model: ModelItem): Promise<THREE.Group> {
        return new Promise((resolve, reject) => {
            this.loader.load(
                model.fileUrl,
                (gltf) => resolve(this.decorate(gltf.scene, model)),
                undefined,
                reject
            )
        })
    }

    /**
     * 从内存 GLB（Java 资产接口 fetch 到的 ArrayBuffer）加载。
     *
     * Java 资产下载要求 Bearer 令牌，GLTFLoader.load(url) 拿不到登录态；
     * 因此由 api/javaAssets 先带令牌 fetch 成 ArrayBuffer，再用 GLTFLoader.parse。
     * 解析后的样式与坐标系处理与 load() 完全一致（同一 decorate）。
     */
    async loadFromArrayBuffer(buffer: ArrayBuffer, model: ModelItem): Promise<THREE.Group> {
        return new Promise((resolve, reject) => {
            this.loader.parse(
                buffer,
                '',
                (gltf) => resolve(this.decorate(gltf.scene, model)),
                (error) => reject(error)
            )
        })
    }

    /** 统一注入配色、层名、边缘线与元数据；两种加载路径共用 */
    private decorate(group: THREE.Group, model: ModelItem): THREE.Group {
        const meta: Record<string, any> = model.metadata ?? {}
        // 双轨几何:shell = 闭合壳(空心版本),图层名/节点名加后缀以区分,并跳过 LOD
        const isShellVariant = meta.geometry_variant === 'shell'
        const variantLabel = isShellVariant ? '（闭合壳）' : ''
        const catalogColor = typeof meta.color_hex === 'string' && meta.color_hex
            ? new THREE.Color(meta.color_hex)
            : null
        const layerColors: Record<string, string> = meta.layer_colors ?? {}
        const layerNames: Record<string, string> = meta.layer_names ?? {}
        const verticalScale = typeof meta.vertical_scale === 'number' ? meta.vertical_scale : 1

        group.name = `stratum_${model.id}`
        // 根节点保留模型信息，但不作为选中目标，避免一选全亮
        group.userData = { id: model.id, name: model.name, type: 'stratum', modelData: model }

        const meshes: THREE.Mesh[] = []
        group.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
                meshes.push(child as THREE.Mesh)
            }
        })

        let meshIndex = 0
        // 版本内 objectCode 对齐资产 A.code（P6e）：单对象资产取 metadata.code（如 L01），
        // 合并模型逐 mesh 取 mesh 名（L01…）；场景悬停/拾取与剖面 objectCode 用同一编码。
        const assetCode = String(meta.code || '').trim().toUpperCase()
        const assetObjectCode = assetCode && assetCode !== 'COMBINED' ? assetCode : ''

        meshes.forEach((mesh, index) => {
            mesh.visible = true

            const originalMaterial = Array.isArray(mesh.material)
                ? mesh.material[0]
                : mesh.material
            const meshCode = (mesh.name || '').trim().toUpperCase()
            const mappedColor = typeof layerColors[meshCode] === 'string' && layerColors[meshCode]
                ? new THREE.Color(layerColors[meshCode])
                : null
            const layerColor = mappedColor ?? catalogColor ?? this.generateLayerColor(index)

            const lambertMaterial = new THREE.MeshLambertMaterial({
                color: layerColor,
                transparent: true,
                opacity: 1,
                side: THREE.DoubleSide,
                emissive: 0x0d121f,
                emissiveIntensity: 0.08,
                clipShadows: true,
            })
            lambertMaterial.clippingPlanes = []

            if ((originalMaterial as any)?.map) {
                lambertMaterial.map = (originalMaterial as any).map
                if (lambertMaterial.map) lambertMaterial.map.colorSpace = THREE.SRGBColorSpace
            }

            mesh.material = lambertMaterial

            // 表示方式由 RepresentationManager 按需建边；首屏不扫描三角形。
            originalMaterial?.dispose()

            const baseLayerName = layerNames[meshCode]
                || (meshes.length === 1
                    ? model.name
                    : (mesh.name?.trim() || `${model.name}_layer_${meshIndex + 1}`))
            // 双轨几何：空心壳版本的图层名追加后缀，避免与含壁版在图层树里重名
            const layerName = variantLabel && !baseLayerName.endsWith(variantLabel)
                ? `${baseLayerName}${variantLabel}`
                : baseLayerName
            const objectCode = assetObjectCode || meshCode || undefined
            mesh.userData = {
                id: `${model.id}::${meshIndex}`,
                name: layerName,
                type: 'stratum',
                modelData: model,
                modelId: model.id,
                layerIndex: meshIndex,
                layerName,
                objectCode,
            }
            meshIndex += 1
        })

        if (assetObjectCode) group.userData.objectCode = assetObjectCode

        // catalog 交付包为局部米制、Z-up、真实竖向比例：显示层统一乘 z_scale(20×)。
        // Java 资产与 fixture 使用同一约定，故 Java 模式也走这一段。
        if (meta.local_coordinates && verticalScale !== 1) {
            group.scale.z = verticalScale
        }

        return group
    }
}
