/**
 * 地质资产口径（P6）。
 *
 * 统计与白底出图只消费当前版本的地层类资产；巷道、工作面、沉陷场等
 * 辅助/分析资产不进入地质 KPI，也不上白底舞台。这里集中一套判定，
 * 避免统计、白底舞台各自写一份过滤规则造成口径漂移。
 */
import type { JavaAssetView } from '@/api/javaAssets'

const NON_GEOLOGICAL_KINDS = new Set([
    'roadway',
    'roadways',
    'workingface',
    'working_face',
    'workingfaces',
    'working_faces',
    'auxiliary',
    'settlement',
    'settlementfield',
    'settlement_field',
])

/** 是否为地层类资产（Java AssetView kind 为 explicit/implicit/stratum/layer 或缺省）。 */
export function isStratumAsset(asset: Pick<JavaAssetView, 'kind' | 'code' | 'name'> | null | undefined): boolean {
    if (!asset) return false
    const kind = String((asset as any).kind ?? '').trim().toLowerCase()
    if (kind && NON_GEOLOGICAL_KINDS.has(kind)) return false
    return true
}

/** 过滤出地层类资产，保持原层序。 */
export function filterStratumAssets<T extends Pick<JavaAssetView, 'kind' | 'code' | 'name'>>(assets: T[] | null | undefined): T[] {
    if (!Array.isArray(assets)) return []
    return assets.filter(asset => isStratumAsset(asset))
}

/**
 * 地层名称去重键（U03 口径延续）：
 * - 资产带正式层位编码（layerCode / layer_code / metadata.layerCode）时优先用编码；
 * - 否则按目录地层名称去重，名称缺失时退回资产编码。
 */
export function stratumLayerKey(asset: Partial<JavaAssetView> & Record<string, any>): string {
    const formalCode = asset.layerCode ?? asset.layer_code ?? asset.metadata?.layerCode ?? asset.metadata?.layer_code
    if (typeof formalCode === 'string' && formalCode.trim()) return `code:${formalCode.trim()}`
    const name = typeof asset.name === 'string' ? asset.name.trim() : ''
    if (name) return `name:${name}`
    const code = typeof asset.code === 'string' ? asset.code.trim() : ''
    return code ? `code:${code}` : 'unknown'
}
