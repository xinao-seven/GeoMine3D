/**
 * 默认 8 地层自动加载（第五章 V2 · P2）。
 *
 * 交付首页进入工作台后，中央场景应直接呈现正式版本的 8 个地层对象：
 * 1. 只对 Java 上下文生效（夹具/历史项目没有 Java 资产）；
 * 2. 每个上下文只尝试一次（`sceneStore.autoLoadContextKey`），
 *    模块切换、左右面板重挂都不会重复下载 GLB；
 * 3. 串行请求，避免 `sceneStore.loadRequest` 单槽位被并发覆盖；
 * 4. 切项目/版本期间中止循环，旧响应由 SceneCanvas 的上下文校验丢弃。
 */
import { nextTick } from 'vue'
import { getContextKey, getWorkContext } from '@/api/workContext'
import { listJavaAssets, type JavaAssetView } from '@/api/javaAssets'
import type { JavaVersionInfo } from '@/api/javaClient'
import { useSceneStore } from '@/stores'
import type { ModelItem } from '@/types'

/** 正式 12-04 包默认对象数；后续 P5 的资源调度会接替这里的固定数量。 */
export const DEFAULT_STRATUM_COUNT = 8

function toStratumModel(asset: JavaAssetView, version: JavaVersionInfo): ModelItem {
    const versionId = String(version.id)
    return {
        id: asset.id,
        name: asset.name,
        type: 'stratum',
        version: 'current',
        format: 'glb',
        description: '正式版本地层对象（渲染轨）',
        fileName: `${asset.code}.glb`,
        // 实际下载由 SceneCanvas 走带 Bearer 的资产接口；fileUrl 仅作展示/兼容。
        fileUrl: `/java-api/v1/projects/version/assets/${asset.id}`,
        metadata: {
            code: asset.code,
            layer_index: asset.layerIndex,
            color_hex: asset.colorHex || undefined,
            local_coordinates: true,
            vertical_scale: version.displayZScale ?? 20,
            source_file: `${asset.code}.glb`,
            kind: asset.kind,
            shared_geometry: asset.sharedGeometry,
            java_asset: true,
            java_variant: 'render',
            origin_m: version.originM ?? null,
        },
        javaAsset: { assetId: asset.id, versionId, variant: 'render' },
    }
}

/** 轮询等待某个资产的加载状态离开 loading（成功/失败都返回，失败由资源面板呈现）。 */
function waitLoadSettled(sceneStore: ReturnType<typeof useSceneStore>, id: string, contextKey: string, timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs
    return new Promise<void>((resolve) => {
        const tick = () => {
            if (getContextKey(getWorkContext()) !== contextKey) { resolve(); return }
            const status = sceneStore.getModelLoadStatus('stratum', id)
            if (!status.loading || Date.now() > deadline) { resolve(); return }
            window.setTimeout(tick, 150)
        }
        window.setTimeout(tick, 150)
    })
}

/**
 * 自动加载当前版本的 8 个地层。可重复调用：同一上下文第二次直接返回。
 * 返回实际发起加载的对象数（0 表示已加载/不适用）。
 */
export async function ensureDefaultStrataLoaded(): Promise<number> {
    const context = getWorkContext()
    if (context.source !== 'java' || !context.projectId) return 0
    // `/workspace/local` 是首版验收/夹具直达路由（W405/F1/F3 用它做几何基线），
    // 不属于交付首屏；V2 默认 8 地层只在真实项目路由上自动加载。
    if (context.local) return 0
    const sceneStore = useSceneStore()
    const key = getContextKey(context)
    if (sceneStore.autoLoadContextKey === key) return 0

    // 先占位，避免同时挂载的多个面板各自发起一轮请求。
    sceneStore.autoLoadContextKey = key
    await nextTick()

    let version: JavaVersionInfo
    let assets: JavaAssetView[]
    try {
        const list = await listJavaAssets()
        version = list.version
        assets = list.assets
    } catch {
        // 资产清单失败时释放占位，让资源面板的「刷新」或重新进入可以重试。
        if (sceneStore.autoLoadContextKey === key) sceneStore.autoLoadContextKey = null
        return 0
    }
    if (getContextKey(getWorkContext()) !== key) return 0

    const strata = [...assets]
        .sort((a, b) => (a.layerIndex ?? 0) - (b.layerIndex ?? 0))
        .slice(0, DEFAULT_STRATUM_COUNT)

    let started = 0
    for (const asset of strata) {
        if (getContextKey(getWorkContext()) !== key) break
        const status = sceneStore.getModelLoadStatus('stratum', asset.id)
        if (status.loaded || status.loading) {
            if (status.loading) await waitLoadSettled(sceneStore, asset.id, key)
            continue
        }
        sceneStore.requestLoadModel({
            type: 'stratum',
            id: asset.id,
            name: asset.name,
            model: toStratumModel(asset, version),
        })
        started += 1
        await waitLoadSettled(sceneStore, asset.id, key)
    }
    return started
}
