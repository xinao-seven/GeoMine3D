/**
 * 论文出图 provenance（U03）。
 *
 * 业主口径（U01 设计稿 §6.6）：每张 PNG 必须能回答“这是哪个项目、哪个版本、
 * 什么数据源、什么时候导出的”。实现采用**同名伴随文件**：
 *   fig5-4_...png
 *   fig5-4_...provenance.json
 * 不改动 PNG 二进制；伴随文件在浏览器内与图片一起下载，可直接交给论文排版。
 */
import type { CapturePreset, FigureId } from './presets'

export interface ProvenanceCamera {
    type: 'perspective'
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
    dpr: number
    background: '#FFFFFF'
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
    section?: Record<string, unknown> | null
    virtualBorehole?: Record<string, unknown> | null
    measure?: Record<string, unknown> | null
    settlement?: Record<string, unknown> | null
    package?: Record<string, unknown> | null
    chart?: Record<string, unknown> | null
    legend?: Record<string, unknown> | null
    notes: string
}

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

/** PNG 内容哈希：用于 provenance 与“重复导出像素差”核对 */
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
    section?: Record<string, unknown> | null
    virtualBorehole?: Record<string, unknown> | null
    measure?: Record<string, unknown> | null
    settlement?: Record<string, unknown> | null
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
        // 前端构建没有注入 git sha；保留可回查的占位标记，正式发布可替换
        appCommit: (import.meta as any).env?.VITE_APP_COMMIT || 'dev',
        output: {
            file: input.file,
            width: input.preset.output.width,
            height: input.preset.output.height,
            dpr: input.dpr,
            background: '#FFFFFF',
            sha256: input.sha256,
        },
        camera: input.camera,
        displayZScale: input.preset.displayZScale,
        visibleLayers: input.visibleLayers,
        section: input.section ?? null,
        virtualBorehole: input.virtualBorehole ?? null,
        measure: input.measure ?? null,
        settlement: input.settlement ?? null,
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
    'fig5-8': 'settlement',
}
