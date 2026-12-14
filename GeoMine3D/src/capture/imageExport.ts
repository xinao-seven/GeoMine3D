/**
 * 出图离屏下采样工具（P6）。
 *
 * 1920×1080 逻辑构图先按 2× 超采样渲染（7680×4320），再高质量下采样到
 * 3840×2160 输出；同时保持白底不透明，保证 PNG 四角为纯 #FFFFFF。
 */
export function loadDataUrlImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => resolve(null)
        image.src = src
    })
}

export async function downsampleDataUrl(
    rawDataUrl: string,
    width: number,
    height: number,
    background = '#ffffff',
): Promise<string> {
    const image = await loadDataUrlImage(rawDataUrl)
    if (!image) return rawDataUrl
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return rawDataUrl
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    return canvas.toDataURL('image/png')
}
