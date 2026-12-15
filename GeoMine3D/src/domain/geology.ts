/**
 * 地质资产口径（P6a / 统计与白底出图共用）。
 *
 * 规则（P6 返工方案 §2）：
 * - 只消费当前版本的地层类资产；巷道、工作面、沉陷场等辅助资产不进入地质 KPI；
 * - 按 kind 归并为 显式（explicit）/隐式（implicit）/其他（other）三组；
 * - 层位去重优先正式 layerCode，其次目录名称，再退对象 code；
 *   三样全缺时每对象单独记为未识别（unidentified:<id>），不能把所有未识别对象合并成一层；
 * - 哈希齐备只看 renderSha256 与 shellSha256 是否登记（非空字符串），
 *   缺失标“未登记”，不推断文件损坏。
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

export type StratumKindGroup = 'explicit' | 'implicit' | 'other'

export interface StratumLayerSummary {
    key: string
    label: string
    code: string
    count: number
}

export interface StratumCatalogRow {
    id: string
    code: string
    name: string
    kind: string
    kindGroup: StratumKindGroup
    layerIndex: number | null
    layerKey: string
    colorHex: string | null
    renderSha256: string
    shellSha256: string
    hasRenderHash: boolean
    hasShellHash: boolean
    hashesComplete: boolean
    sharedGeometry: boolean
    unidentified: boolean
}

export interface StratumSummary {
    rows: StratumCatalogRow[]
    layers: StratumLayerSummary[]
    objectsCount: number
    layersCount: number
    explicitCount: number
    implicitCount: number
    otherCount: number
    hashesCompleteCount: number
    sharedGeometryCount: number
    unidentifiedCount: number
}

function trimmed(value: unknown): string {
    if (typeof value === 'string') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    return ''
}

/** 是否为地层类资产（Java AssetView kind 为 explicit/implicit/stratum/layer 或缺省）。 */
export function isStratumAsset(asset: Pick<JavaAssetView, 'kind' | 'code' | 'name'> | null | undefined): boolean {
    if (!asset || typeof asset !== 'object') return false
    const kind = trimmed((asset as any).kind).toLowerCase()
    if (kind && NON_GEOLOGICAL_KINDS.has(kind)) return false
    return true
}

/** 过滤出地层类资产，保持原层序。 */
export function filterStratumAssets<T extends Pick<JavaAssetView, 'kind' | 'code' | 'name'>>(
    assets: T[] | null | undefined,
): T[] {
    if (!Array.isArray(assets)) return []
    return assets.filter(asset => isStratumAsset(asset))
}

/** kind → 统计分组（显式 / 隐式 / 其他）。 */
export function stratumKindGroup(kind: unknown): StratumKindGroup {
    const text = trimmed(kind).toLowerCase()
    if (text === 'explicit') return 'explicit'
    if (text === 'implicit') return 'implicit'
    return 'other'
}

/** 是否存在任一可用层位标识（正式层位编码 / 目录名称 / 对象 code）。 */
export function hasStratumIdentifier(asset: Partial<JavaAssetView> & Record<string, any>): boolean {
    const formalCode = asset?.layerCode ?? asset?.layer_code ?? asset?.metadata?.layerCode ?? asset?.metadata?.layer_code
    if (trimmed(formalCode)) return true
    if (trimmed(asset?.name)) return true
    if (trimmed(asset?.code)) return true
    return false
}

/**
 * 地层去重键：
 * - 正式层位编码（layerCode / layer_code / metadata.layerCode）优先；
 * - 其次目录地层名称；
 * - 再次对象 code；
 * - 三样全缺返回 unidentified:<id|fallback>，保证每个未识别对象各自独立。
 */
export function stratumLayerKey(
    asset: Partial<JavaAssetView> & Record<string, any>,
    fallback?: string | number,
): string {
    const formalCode = asset?.layerCode ?? asset?.layer_code ?? asset?.metadata?.layerCode ?? asset?.metadata?.layer_code
    if (trimmed(formalCode)) return `code:${trimmed(formalCode)}`
    const name = trimmed(asset?.name)
    if (name) return `name:${name}`
    const code = trimmed(asset?.code)
    if (code) return `code:${code}`
    const ident = trimmed(asset?.id) || trimmed(fallback)
    return `unidentified:${ident || 'unknown'}`
}

/** 汇总地层资产构成、层位去重与逐对象目录。 */
export function summarizeStratumAssets(assets: JavaAssetView[] | null | undefined): StratumSummary {
    const filtered = filterStratumAssets(assets)
    const rows: StratumCatalogRow[] = filtered.map((asset, index) => {
        const formalCode = (asset as any)?.layerCode ?? (asset as any)?.layer_code
            ?? (asset as any)?.metadata?.layerCode ?? (asset as any)?.metadata?.layer_code
        const code = trimmed(asset?.code)
        const name = trimmed(asset?.name)
        const kind = trimmed(asset?.kind)
        const layerIndexRaw = Number((asset as any)?.layerIndex)
        const layerIndex = Number.isFinite(layerIndexRaw) ? layerIndexRaw : null
        const unidentified = !trimmed(formalCode) && !name && !code
        const layerKey = stratumLayerKey(asset, String(index))
        const renderSha256 = trimmed((asset as any)?.renderSha256)
        const shellSha256 = trimmed((asset as any)?.shellSha256)
        const hasRenderHash = Boolean(renderSha256)
        const hasShellHash = Boolean(shellSha256)
        return {
            id: trimmed((asset as any)?.id) || `row:${index}`,
            code,
            name,
            kind,
            kindGroup: stratumKindGroup(kind),
            layerIndex,
            layerKey,
            colorHex: typeof asset?.colorHex === 'string' ? asset.colorHex : null,
            renderSha256,
            shellSha256,
            hasRenderHash,
            hasShellHash,
            hashesComplete: hasRenderHash && hasShellHash,
            sharedGeometry: (asset as any)?.sharedGeometry === true,
            unidentified,
        }
    }).sort((a, b) => {
        const ai = a.layerIndex ?? Number.MAX_SAFE_INTEGER
        const bi = b.layerIndex ?? Number.MAX_SAFE_INTEGER
        if (ai !== bi) return ai - bi
        return a.code.localeCompare(b.code) || a.id.localeCompare(b.id)
    })

    const layerMap = new Map<string, StratumLayerSummary>()
    for (const row of rows) {
        const existing = layerMap.get(row.layerKey)
        if (existing) {
            existing.count += 1
            if (!existing.code && row.code) existing.code = row.code
            if (!existing.label || existing.label === '未识别') existing.label = row.code || row.name || '未识别'
            continue
        }
        layerMap.set(row.layerKey, {
            key: row.layerKey,
            label: row.code || row.name || (row.unidentified ? '未识别' : '未命名层位'),
            code: row.code,
            count: 1,
        })
    }

    let explicitCount = 0
    let implicitCount = 0
    let otherCount = 0
    let hashesCompleteCount = 0
    let sharedGeometryCount = 0
    let unidentifiedCount = 0
    for (const row of rows) {
        if (row.kindGroup === 'explicit') explicitCount += 1
        else if (row.kindGroup === 'implicit') implicitCount += 1
        else otherCount += 1
        if (row.hashesComplete) hashesCompleteCount += 1
        if (row.sharedGeometry) sharedGeometryCount += 1
        if (row.unidentified) unidentifiedCount += 1
    }

    return {
        rows,
        layers: [...layerMap.values()],
        objectsCount: rows.length,
        layersCount: layerMap.size,
        explicitCount,
        implicitCount,
        otherCount,
        hashesCompleteCount,
        sharedGeometryCount,
        unidentifiedCount,
    }
}
