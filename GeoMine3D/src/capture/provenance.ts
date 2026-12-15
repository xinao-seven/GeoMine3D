/**
 * 论文出图 provenance（U03 / P6）。
 *
 * 每张 PNG 都有同名伴随文件：`<figure>.png` + `<figure>.provenance.json`。
 * 记录图号、项目/版本、包/孔快照与输出哈希、机位、显示倍率、可见对象、分析输入、
 * 数据来源、应用提交与导出时间；PNG 文件 SHA-256 与 provenance.output.sha256 对应。
 */
import type { CapturePreset, FigureId } from './presets'

export interface ProvenanceCamera {
    type: 'perspective' | 'orthographic'
    projection?: 'perspective' | 'orthographic'
    aspect?: number
    position: [number, number, number]
    target: [number, number, number]
    fov: number
    near: number
    far: number
}

export interface ProvenanceRequest {
    method: string
    /** Java API 逻辑路径（/api/v1/...） */
    path: string
    /** 浏览器实际客户端路径（开发代理 /java-api/v1/...） */
    clientPath?: string
    params?: Record<string, unknown> | null
    redacted?: string[]
}

export interface ProvenanceProjection {
    type: 'perspective' | 'orthographic' | '2d'
    aspect: number
    previewWidth: number
    previewHeight: number
    outputWidth: number
    outputHeight: number
}

export interface ProvenanceOrigin {
    x: number
    y: number
    z: number
    displayZScale: number
    source: string
}

export interface ProvenanceOutput {
    file: string
    width: number
    height: number
    previewWidth: number
    previewHeight: number
    dpr: number
    supersample: number
    background: '#FFFFFF'
    format: 'PNG'
    sha256: string
    byteLength?: number
}

export interface ExportProvenance {
    figureId: FigureId
    projectId: string
    versionId: string
    source: string
    exportedAt: string
    appCommit: string
    buildCommit: string
    output: ProvenanceOutput
    camera: ProvenanceCamera | null
    projection: ProvenanceProjection
    origin: ProvenanceOrigin | null
    displayZScale: number
    visibleLayers: string[]
    visibleObjects: string[]
    dataSources: string[]
    requests: ProvenanceRequest[]
    analysis: Record<string, unknown> | null
    boreholeInput: Record<string, unknown> | null
    section?: Record<string, unknown> | null
    virtualBorehole?: Record<string, unknown> | null
    measure?: Record<string, unknown> | null
    package?: Record<string, unknown> | null
    chart?: Record<string, unknown> | null
    legend?: Record<string, unknown> | null
    notes: string
}

declare const __APP_COMMIT__: string

/** 出图文件主名：fig5-6_BB_section_v7_20261210 */
export function buildExportFilename(
    figureId: FigureId,
    slug: string,
    versionId: string,
    date = new Date(),
    suffix = '',
): string {
    const day = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
    ].join('')
    const version = versionId ? `v${versionId}` : 'unversioned'
    const tail = suffix ? `_${suffix}` : ''
    return `${figureId}_${slug}_${version}_${day}${tail}.png`
}

/** PNG 内容哈希（data URL 原始字节 SHA-256） */
export async function sha256Hex(dataUrl: string): Promise<string> {
    const base64 = dataUrl.split(',')[1] ?? ''
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return sha256Bytes(bytes)
}

/** 任意字节/ArrayBuffer 的 SHA-256 小写十六进制 */
export async function sha256Bytes(input: Uint8Array | ArrayBuffer): Promise<string> {
    const bytes = input instanceof Uint8Array
        ? input
        : new Uint8Array(input)
    const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const digest = await crypto.subtle.digest('SHA-256', source)
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** PNG Blob 字节 SHA-256（按实际输出文件字节计算） */
export async function sha256Blob(blob: Blob): Promise<string> {
    return sha256Bytes(await blob.arrayBuffer())
}

/** data URL → Blob（脚本 API 返回真实 PNG Blob，由调用方按文件名保存） */
export function dataUrlToBlob(dataUrl: string): Blob {
    const [head, payload = ''] = dataUrl.split(',')
    const mime = /^data:([^;]+)/.exec(head ?? '')?.[1] || 'image/png'
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type: mime })
}

/** 稳定键序 JSON，保证同一响应/输入得到可复现摘要哈希 */
export function stableStringify(value: unknown): string {
    if (value === null || value === undefined) return 'null'
    if (typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

/** 响应/数据摘要哈希：SHA-256(stableStringify(data)) */
export async function sha256Json(value: unknown): Promise<string> {
    const text = stableStringify(value)
    return sha256Bytes(new TextEncoder().encode(text))
}

/** 触发浏览器下载（PNG dataURL） */
export function downloadDataUrl(dataUrl: string, filename: string) {
    const link = document.createElement('a')
    link.href = dataUrl
    link.download = filename
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
}

/** 触发浏览器下载（JSON 伴随文件） */
export function downloadJson(data: unknown, filename: string) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
    // 部分浏览器在连续自动下载时会取消后一个；延迟释放对象 URL
    setTimeout(() => URL.revokeObjectURL(url), 4000)
}

function resolveAppCommit(): string {
    const compiled = typeof __APP_COMMIT__ !== 'undefined' ? __APP_COMMIT__ : ''
    if (compiled) return compiled
    const envCommit = (import.meta as any).env?.VITE_APP_COMMIT
    return typeof envCommit === 'string' && envCommit ? envCommit : 'dev'
}

/** 组装 provenance；调用方只提供本图真正用到的字段 */
export function buildProvenance(input: {
    preset: CapturePreset
    projectId: string
    versionId: string
    source: string
    file: string
    dpr: number
    sha256: string
    byteLength?: number
    camera: ProvenanceCamera | null
    origin?: ProvenanceOrigin | null
    visibleLayers: string[]
    visibleObjects?: string[]
    dataSources?: string[]
    requests?: ProvenanceRequest[]
    analysis?: Record<string, unknown> | null
    boreholeInput?: Record<string, unknown> | null
    section?: Record<string, unknown> | null
    virtualBorehole?: Record<string, unknown> | null
    measure?: Record<string, unknown> | null
    package?: Record<string, unknown> | null
    chart?: Record<string, unknown> | null
    legend?: Record<string, unknown> | null
    exportedAt?: Date
}): ExportProvenance {
    const now = input.exportedAt ?? new Date()
    const commit = resolveAppCommit()
    const projection: ProvenanceProjection = {
        type: input.preset.kind === '2d' ? '2d' : (input.camera?.type ?? 'perspective'),
        aspect: input.preset.preview.width / input.preset.preview.height,
        previewWidth: input.preset.preview.width,
        previewHeight: input.preset.preview.height,
        outputWidth: input.preset.output.width,
        outputHeight: input.preset.output.height,
    }
    return {
        figureId: input.preset.id,
        projectId: input.projectId,
        versionId: input.versionId,
        source: input.source,
        exportedAt: now.toISOString(),
        appCommit: commit,
        buildCommit: commit,
        output: {
            file: input.file,
            width: input.preset.output.width,
            height: input.preset.output.height,
            previewWidth: input.preset.preview.width,
            previewHeight: input.preset.preview.height,
            dpr: input.dpr,
            supersample: input.preset.output.supersample,
            background: '#FFFFFF',
            format: 'PNG',
            sha256: input.sha256,
            ...(typeof input.byteLength === 'number' ? { byteLength: input.byteLength } : {}),
        },
        camera: input.camera,
        projection,
        origin: input.origin ?? null,
        displayZScale: input.preset.displayZScale,
        visibleLayers: input.visibleLayers,
        visibleObjects: input.visibleObjects ?? input.visibleLayers,
        dataSources: input.dataSources ?? [],
        requests: input.requests ?? [],
        analysis: input.analysis ?? null,
        boreholeInput: input.boreholeInput ?? null,
        section: input.section ?? null,
        virtualBorehole: input.virtualBorehole ?? null,
        measure: input.measure ?? null,
        package: input.package ?? null,
        chart: input.chart ?? null,
        legend: input.legend ?? null,
        notes: input.preset.notes,
    }
}

/** 各图号的英文短名（文件命名用） */
export const FIGURE_SLUGS: Record<FigureId, string> = {
    'fig5-4': '3d_section',
    'fig5-5': 'measure',
    'fig5-6': 'BB_section',
    'fig5-7': 'virtual_borehole',
}
