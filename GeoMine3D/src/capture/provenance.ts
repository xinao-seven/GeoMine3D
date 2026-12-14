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
    position: [number, number, number]
    target: [number, number, number]
    fov: number
    near: number
    far: number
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
}

export interface ExportProvenance {
    figureId: FigureId
    projectId: string
    versionId: string
    source: string
    exportedAt: string
    appCommit: string
    output: ProvenanceOutput
    camera: ProvenanceCamera | null
    displayZScale: number
    visibleLayers: string[]
    visibleObjects: string[]
    dataSources: string[]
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
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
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
    camera: ProvenanceCamera | null
    visibleLayers: string[]
    visibleObjects?: string[]
    dataSources?: string[]
    section?: Record<string, unknown> | null
    virtualBorehole?: Record<string, unknown> | null
    measure?: Record<string, unknown> | null
    package?: Record<string, unknown> | null
    chart?: Record<string, unknown> | null
    legend?: Record<string, unknown> | null
    exportedAt?: Date
}): ExportProvenance {
    const now = input.exportedAt ?? new Date()
    return {
        figureId: input.preset.id,
        projectId: input.projectId,
        versionId: input.versionId,
        source: input.source,
        exportedAt: now.toISOString(),
        appCommit: resolveAppCommit(),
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
        },
        camera: input.camera,
        displayZScale: input.preset.displayZScale,
        visibleLayers: input.visibleLayers,
        visibleObjects: input.visibleObjects ?? input.visibleLayers,
        dataSources: input.dataSources ?? [],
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
