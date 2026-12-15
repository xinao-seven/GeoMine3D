import * as THREE from 'three'

import { installBridgeTelemetry } from './bridgeTelemetry'
import { PickRaycaster } from './bvh'
import { startRemoteBridgeClient } from './remoteBridgeClient'
import { getContextKey, getWorkContext } from '@/api/workContext'
import { DEBUG_UI_ENABLED } from '@/config/features'
import { clipEngineeringToWorld, clipWorldToEngineering } from '@/stores/sceneStore'

/**
 * 远程控制桥：把场景引擎的关键能力暴露到 `window.__geomine`，
 * 供浏览器控制台、自动化截图脚本和演示工具调用。
 *
 * 安装条件（默认关闭）：URL 显式带 `?remote=1`，或构建时 `VITE_DEBUG_UI=1`。
 * 交付构建不安装，界面也不会出现任何调试面板。
 * 启用时还会通过 remoteBridgeClient 连接后端 WS 中继（/api/v1/remote/ws），
 * 使 MCP 服务（backend/mcp_server.py）能远程调用这些命令，见
 * docs/远程调试MCP指南.md。`eval` 逃生舱仅在 URL 显式带 ?remote=1 时放行。
 *
 * 典型用法（浏览器控制台）：
 *   __geomine.setView({ azimuth: 45, elevation: 35, distanceFactor: 1.2 })
 *   __geomine.setStrataColors({ '煤3-1': '#333333' })
 *   __geomine.enableClip({ axis: 'x', position: 0, keepLower: true })
 *   const dataUrl = __geomine.capture({ background: '#ffffff', pixelRatio: 2 })
 */
export interface RemoteControlOptions {
    sceneManager: any
    cameraManager: any
    rendererManager: any
    controlsManager: any
    modelManager: any
    getClipTool: () => any
    getExplodeTool: () => any
    getGizmoTool: () => any
    getSceneStore: () => any
    getSettlementStore?: () => any
    getSettlementManager?: () => any
    getSectionStore?: () => any
    getSectionFillManager?: () => any
    /** F3 剖面线管理器（拖拽端点/保留侧裁剪的取证入口） */
    getSectionLineManager?: () => any
    /** 轴向剖切封口面管理器（cap 取证：层数/环数/三角形/耗时） */
    getAxialCapManager?: () => any
    /** F3 书签 store（保存/恢复/列表的取证入口） */
    getBookmarkStore?: () => any
    /** 测距工具（图 5-5 工程坐标读数取证入口） */
    getMeasureTool?: () => any
    /** 虚拟钻孔 store（图 5-7 Java 接口结果取证入口） */
    getVirtualBoreholeStore?: () => any
    /** 分析工具总开关（P5-1：远程启用时同步切到分析模块并初始化资源） */
    getAnalysisToolStore?: () => any
    /** 当前存活的 BVH 数量/三角形数（F2 拾取加速的释放校验用） */
    getBvhStats?: () => { liveGeometries: number; liveTriangles: number }
    /** 工作上下文 store（U02 版本切换冒烟/远程演示用） */
    getWorkContextStore?: () => any
    /** 工作台模块/底栏 store（P6d 布局验收切换任务用） */
    getWorkspaceStore?: () => any
    /** P5-3a：标量着色管理器（图例/顶点色/透明度映射取证） */
    getScalarManager?: () => any
    /** P5-3a：三维标签当前投影结果 */
    getSceneLabels?: () => any
    /** P5-3a：最近一次悬停信息卡字段 */
    getHoverCard?: () => any
    /** P5-3a：个人显示设置 store（验收脚本读写草稿/保存） */
    getVisualPreferencesStore?: () => any
    /** P5-3a：资源目录 store（验收脚本按需加载一层/一孔） */
    getResourceStore?: () => any
    /** P5-3b：视口 HUD 状态（比例尺/指北针/工程坐标轴） */
    getViewportHud?: () => any
    /** P5-3b：应用预设轴向视图（top/bottom/front/back/left/right） */
    applyViewPreset?: (preset: string) => void
    /** P5-3b：剖面/剖切扫掠会话 store */
    getAnimationStore?: () => any
    /** P6：工作台统计会话 store（验收读取聚合/分箱/错误状态） */
    getStatisticsStore?: () => any
    /** P6c/P6d：分析同屏联动 store（目标/已算/游标/趋势/读数） */
    getAnalysisLinkStore?: () => any
    /** P6b：统计占满中央区时场景 rAF 是否暂停 */
    isRenderActive?: () => boolean
    /** P6b：统计占满中央区时拾取/控制器是否暂停 */
    isPickingEnabled?: () => boolean
    /** P5-3b：单帧截图钩子（P6 扫掠帧序列导出预留） */
    captureSweepFrame?: () => string | null
}

export function installRemoteControl(options: RemoteControlOptions): () => void {
    const params = new URLSearchParams(window.location.search)
    // 默认关闭：只有 URL 显式 ?remote=1，或构建时显式 VITE_DEBUG_UI=1 才安装。
    // 交付界面不暴露 window.__geomine，验收/排障脚本按需开启。
    const explicitRemote = params.has('remote')
    const enabled = explicitRemote || DEBUG_UI_ENABLED
    if (!enabled) return () => {}

    const { sceneManager, cameraManager, rendererManager, controlsManager, modelManager } = options
    const telemetry = installBridgeTelemetry()

    const scene = () => sceneManager.scene as THREE.Scene
    const camera = () => cameraManager.camera as THREE.PerspectiveCamera
    const cameraFov = () => Number(cameraManager.fov ?? cameraManager.perspective?.fov ?? camera().fov ?? 50)
    const store = () => options.getSceneStore()

    function modelBox(): THREE.Box3 {
        const box = new THREE.Box3()
        for (const m of modelManager.getAllModels()) box.expandByObject(m.object)
        // 剖面填充面（若已启用）也算“全场景”，供取景与截图定位
        const fillRoot = options.getSectionFillManager?.()?.getRoot?.()
        if (fillRoot) box.expandByObject(fillRoot)
        return box
    }

    function fitParams(box: THREE.Box3, factor: number) {
        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const maxDim = Math.max(size.x, size.y, size.z)
        const fov = THREE.MathUtils.degToRad(cameraFov())
        const fitDistance = Math.max(Math.abs(maxDim / 2 / Math.tan(fov / 2)) * 2.0, 300) * factor
        return { center, fitDistance }
    }

    function applyPose(position: THREE.Vector3, target: THREE.Vector3) {
        const box = modelBox()
        if (!box.isEmpty()) {
            const fit = cameraManager.fitToBox(box)
            if (fit) {
                camera().near = fit.near
                camera().far = fit.far
                cameraManager.setOrthoFromFitDistance?.(fit.fitDistance)
            }
        }
        camera().position.copy(position)
        camera().updateProjectionMatrix()
        controlsManager.controls.target.copy(target)
        controlsManager.controls.update()
    }

    const api = {
        /**
         * 当前工作上下文（U02 冒烟/取证入口）。
         * 只返回运行时上下文与键，不触发任何请求，便于脚本断言路由→上下文映射。
         */
        context() {
            const context = getWorkContext()
            return { ...context, key: getContextKey(context) }
        },

        /**
         * 切换版本（U02 冒烟/远程演示入口）。
         * 与版本选择器走同一条 store 链路：ready 置 false → 卸载旧三维 → 加载新版本 → 重挂。
         * URL 回写由页面上的版本选择器负责；远程调用只验证上下文与资源切换。
         */
        async setVersion(versionId: string | null) {
            const store = options.getWorkContextStore?.()
            if (!store) return { error: 'work context store not ready' }
            await store.selectVersion(versionId ? String(versionId) : null)
            return {
                ...api.context(),
                versionSummary: store.versionSummary,
                activeVersionId: store.activeVersionId,
                loading: store.loading,
                error: store.error?.title ?? null,
            }
        },

        /** 当前统一设置的应用状态（P5-1 取证：Z 缩放/悬停/背景/网格） */
        settings() {
            const s = store()
            return {
                verticalScale: s.verticalScale,
                hoverLabelEnabled: s.hoverLabelEnabled,
                hoverLabelContent: s.hoverLabelContent,
                backgroundEnabled: s.backgroundEnabled,
                gridVisible: s.gridVisible,
                sceneBackground: s.sceneBackground,
            }
        },

        /** P5-3a 标量着色/透明度映射/图例状态（验收读取实际应用结果）。 */
        scalar() {
            const manager = options.getScalarManager?.()
            if (!manager) return { error: 'scalar manager not ready' }
            return manager.debugInfo()
        },

        /** P5-3a 三维标签：当前投影结果与设置。 */
        labels() {
            const list = options.getSceneLabels?.() ?? []
            return {
                count: Array.isArray(list) ? list.length : 0,
                items: Array.isArray(list) ? list : [],
            }
        },

        /** P5-3a 最近一次悬停信息卡字段。 */
        hover() {
            return options.getHoverCard?.() ?? null
        },

        /** P5-3a 个人显示草稿/保存入口（仅调试桥；正式界面仍走设置模态框）。 */
        preferences: {
            get() {
                const prefs = options.getVisualPreferencesStore?.()
                return prefs ? {
                    preferences: prefs.preferences,
                    revision: prefs.revision,
                    saved: prefs.savedPreferences,
                    dirty: prefs.hasUnsavedChanges,
                    conflict: prefs.conflict,
                    error: prefs.error,
                } : { error: 'preferences store not ready' }
            },
            setScalar(patch: Record<string, unknown>, target: string | null = null) {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                prefs.updateScalarRule(target, patch)
                return api.preferences.get()
            },
            resetScalar(target: string | null = null) {
                options.getVisualPreferencesStore?.()?.resetScalarRule(target)
                return api.preferences.get()
            },
            setOpacity(patch: Record<string, unknown>, target: string | null = null) {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                prefs.updateOpacityRule(target, patch)
                return api.preferences.get()
            },
            resetOpacity(target: string | null = null) {
                options.getVisualPreferencesStore?.()?.resetOpacityRule(target)
                return api.preferences.get()
            },
            setLabels(patch: Record<string, unknown>) {
                options.getVisualPreferencesStore?.()?.updateLabels(patch)
                return api.preferences.get()
            },
            resetLabels() {
                options.getVisualPreferencesStore?.()?.resetLabels()
                return api.preferences.get()
            },
            setLegend(patch: Record<string, unknown>) {
                options.getVisualPreferencesStore?.()?.updateLegend(patch)
                return api.preferences.get()
            },
            /** 设置类别/对象 representation（逐对象不透明度与标量叠加验收）。 */
            setStyle(kind: string, key: string | undefined, patch: Record<string, unknown>) {
                options.getVisualPreferencesStore?.()?.changeStyle(kind, key, patch)
                return api.preferences.get()
            },
            resetLegend() {
                options.getVisualPreferencesStore?.()?.resetLegend()
                return api.preferences.get()
            },
            setViewport(patch: Record<string, unknown>) {
                options.getVisualPreferencesStore?.()?.updateViewport(patch)
                return api.preferences.get()
            },
            resetViewport() {
                options.getVisualPreferencesStore?.()?.resetViewport()
                return api.preferences.get()
            },
            setAnimation(patch: Record<string, unknown>) {
                options.getVisualPreferencesStore?.()?.updateAnimation(patch)
                return api.preferences.get()
            },
            resetAnimation() {
                options.getVisualPreferencesStore?.()?.resetAnimation()
                return api.preferences.get()
            },
            async save() {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                const ok = await prefs.save()
                return { ok, ...api.preferences.get() }
            },
            async reload() {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                await prefs.reload()
                return api.preferences.get()
            },
        },

        /** P5-3a 资源按需加载（悬停钻孔验收用；正式入口仍是资源树）。 */
        resources: {
            async loadFirstBorehole() {
                const resources = options.getResourceStore?.()
                if (!resources) return { error: 'resource store not ready' }
                await resources.ensure('borehole')
                const row = resources.rows?.borehole?.[0]
                if (!row) return { error: 'no borehole rows' }
                resources.load(row)
                return { key: row.key, name: row.name }
            },
            list() {
                const resources = options.getResourceStore?.()
                return {
                    stratum: (resources?.rows?.stratum ?? []).map((r: any) => ({ key: r.key, code: r.code, name: r.name })),
                    borehole: (resources?.rows?.borehole ?? []).slice(0, 5).map((r: any) => ({ key: r.key, name: r.name })),
                }
            },
        },

        /** 五个分析工具的开关状态（P5-1 取证：默认全关、逐个开关） */
        analysisTools() {
            const tools = options.getAnalysisToolStore?.()
            return tools ? { ...tools.enabledState } : null
        },

        /** 场景概况：已加载模型、地层控制项、相机与坐标原点 */
        info() {
            const box = modelBox()
            return {
                models: modelManager.getAllModels().map((m: any) => ({
                    id: m.id, name: m.name, type: m.type,
                    key: m.object?.userData?.resourceKey ?? null,
                })),
                context: api.context(),
                strata: api.listStrata(),
                camera: {
                    position: camera().position.toArray(),
                    target: controlsManager.controls.target.toArray(),
                    fov: cameraFov(),
                    projection: cameraManager.mode ?? (cameraManager.isOrthographic ? 'orthographic' : 'perspective'),
                    zoom: camera().zoom ?? 1,
                },
                box: box.isEmpty() ? null : {
                    min: box.min.toArray(), max: box.max.toArray(),
                    center: box.getCenter(new THREE.Vector3()).toArray(),
                    size: box.getSize(new THREE.Vector3()).toArray(),
                },
                origin: store().coordinateOrigin,
                verticalScale: store().verticalScale,
                bvh: options.getBvhStats?.() ?? null,
                rendering: options.isRenderActive?.() ?? true,
                pickingEnabled: options.isPickingEnabled?.() ?? true,
            }
        },

        /** 拾取加速状态：存活 BVH 的几何体数与覆盖三角形数 */
        bvhStats() {
            return options.getBvhStats?.() ?? null
        },

        /** 业务对象包围盒中心投影到页面坐标（悬停/标签验收用）。 */
        projectModel(id: string) {
            const model = modelManager.getModel(String(id))
            if (!model) return null
            const box = new THREE.Box3().setFromObject(model.object)
            if (box.isEmpty()) return null
            const point = box.getCenter(new THREE.Vector3()).project(camera())
            const rect = rendererManager.renderer.domElement.getBoundingClientRect()
            return {
                x: (point.x * 0.5 + 0.5) * rect.width + rect.left,
                y: (-point.y * 0.5 + 0.5) * rect.height + rect.top,
                visible: point.z >= -1 && point.z <= 1,
            }
        },

        /** 当前地层单元控制项（key/layerName/颜色/透明度/显隐） */
        listStrata() {
            return (store().stratumLayers || []).map((l: any) => ({
                key: l.key, layerName: l.layerName, visible: l.visible, opacity: l.opacity, color: l.color,
            }))
        },

        /**
         * 球坐标设置相机。azimuth 为绕世界竖轴的方位角（度），
         * elevation 为仰角（度，0 = 平视，90 = 正俯视），distanceFactor 相对“适配全场景”距离的倍数。
         */
        setView(opts: { azimuth?: number; elevation?: number; distanceFactor?: number; target?: number[] } = {}) {
            const { azimuth = 45, elevation = 35, distanceFactor = 1.15, target } = opts
            const box = modelBox()
            if (box.isEmpty()) return { error: 'no models loaded' }
            const { center, fitDistance } = fitParams(box, distanceFactor)
            const t = target ? new THREE.Vector3(...target) : center
            const az = THREE.MathUtils.degToRad(azimuth)
            const el = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(elevation, -89, 89))
            const position = new THREE.Vector3(
                t.x + fitDistance * Math.cos(el) * Math.cos(az),
                t.y + fitDistance * Math.sin(el),
                t.z + fitDistance * Math.cos(el) * Math.sin(az),
            )
            applyPose(position, t)
            return { position: position.toArray(), target: t.toArray(), fitDistance }
        },

        /** 适配全场景（factor>1 更远，<1 更近） */
        fitView(factor = 1) {
            const box = modelBox()
            if (box.isEmpty()) return { error: 'no models loaded' }
            const { center, fitDistance } = fitParams(box, factor)
            const dir = camera().position.clone().sub(center).normalize()
            applyPose(center.clone().add(dir.multiplyScalar(fitDistance)), center)
            return { position: camera().position.toArray(), target: center.toArray() }
        },

        /** 读取当前相机位姿（可用 setCamera 恢复） */
        getView() {
            return {
                position: camera().position.toArray(),
                target: controlsManager.controls.target.toArray(),
                up: camera().up.toArray(),
                zoom: camera().zoom ?? 1,
                projection: cameraManager.mode ?? (cameraManager.isOrthographic ? 'orthographic' : 'perspective'),
            }
        },

        /** 直接设置相机位置与观察点 */
        setCamera(position: number[], target: number[]) {
            applyPose(new THREE.Vector3(...position), new THREE.Vector3(...target))
            return api.getView()
        },

        /** 场景背景色（hex）；传 null 恢复默认 */
        setBackground(hex: string | null) {
            const prev = scene().background
            scene().background = hex ? new THREE.Color(hex) : null
            return prev
        },

        /** 色调映射曝光（1 = 默认） */
        setExposure(value: number) {
            rendererManager.renderer.toneMappingExposure = value
        },

        /**
         * 渲染一帧并导出 PNG dataURL。
         * background/pixelRatio/exposure/hideGizmo 仅在本帧生效，调用后恢复。
         */
        capture(opts: { background?: string | null; pixelRatio?: number; exposure?: number; hideGizmo?: boolean } = {}) {
            const { background = null, pixelRatio = 0, exposure = 0, hideGizmo = true } = opts
            const renderer = rendererManager.renderer
            const prevBg = scene().background
            const prevExposure = renderer.toneMappingExposure
            const prevRatio = renderer.getPixelRatio()
            const gizmo = options.getGizmoTool()
            const gizmoSupportsHide = gizmo && typeof gizmo.setHidden === 'function'

            if (background) scene().background = new THREE.Color(background)
            if (exposure) renderer.toneMappingExposure = exposure
            if (gizmoSupportsHide && hideGizmo) gizmo.setHidden(true)

            const size = renderer.getSize(new THREE.Vector2())
            if (pixelRatio && pixelRatio !== prevRatio) {
                renderer.setPixelRatio(pixelRatio)
                rendererManager.resize(size.x, size.y)
            }

            rendererManager.render(scene(), camera())
            const url = renderer.domElement.toDataURL('image/png')

            if (pixelRatio && pixelRatio !== prevRatio) {
                renderer.setPixelRatio(prevRatio)
                rendererManager.resize(size.x, size.y)
            }
            scene().background = prevBg
            renderer.toneMappingExposure = prevExposure
            if (gizmoSupportsHide && hideGizmo) gizmo.setHidden(false)
            return url
        },

        /** 批量设置地层颜色：{ 层名子串: '#rrggbb' } */
        setStrataColors(map: Record<string, string>) {
            for (const [name, color] of Object.entries(map)) {
                api.setStratumColor(name, color)
            }
            return api.listStrata()
        },

        /** 按层名/key 子串匹配（不区分大小写）设置单个地层颜色 */
        setStratumColor(match: string, color: string) {
            for (const key of findLayerKeys(match)) store().updateStratumLayer(key, { color })
        },

        setStratumOpacity(match: string, opacity: number) {
            for (const key of findLayerKeys(match)) store().updateStratumLayer(key, { opacity })
        },

        setStratumVisible(match: string, visible: boolean) {
            for (const key of findLayerKeys(match)) store().updateStratumLayer(key, { visible })
        },

        /** 一级图层显隐：type ∈ stratum | borehole | workingface | roadway */
        setLayerVisible(type: string, visible: boolean) {
            store().setLayerVisible(type, visible)
        },

        /** 一级图层整体透明度系数（0.05~1） */
        setGroupOpacity(type: string, value: number) {
            store().setGroupOpacity(type, value)
        },

        /** 地层边缘线 */
        setShowEdges(visible: boolean) {
            store().setShowEdges(visible)
        },

        /** 全场景竖向夸张倍数（基准值见 info().origin.verticalScale） */
        setVerticalScale(value: number) {
            store().setVerticalScale(value)
        },

        /** 启用三轴剖切；position 为场景局部坐标（y 轴为夸张后高程） */
        enableClip(opts: { axis?: 'x' | 'y' | 'z'; position?: number; keepLower?: boolean } = {}) {
            const { axis = 'x', position = 0, keepLower = true } = opts
            store().activateTool('clip')
            store().setClipAxis(axis)
            store().setClipHeight(position)
            store().setClipKeepLower(keepLower)
            return store().toolState
        },

        disableClip() {
            store().activateTool(null)
            return store().toolState
        },

        /** 地层炸开（gap 为世界显示单位） */
        setExplode(on?: boolean, gap?: number) {
            const tool = options.getExplodeTool()
            if (!tool) return { error: 'explode tool not ready' }
            if (gap !== undefined) tool.setGap(Number(gap))
            if (on !== undefined && tool.isExploded() !== Boolean(on)) tool.toggle()
            return { exploded: tool.isExploded(), gap: tool.gap }
        },

        /** 选中一个地层（属性检查器 + 描边高亮） */
        selectByLayer(match: string) {
            const key = findLayerKeys(match)[0]
            if (!key) return { error: `layer not found: ${match}` }
            let found: THREE.Mesh | null = null
            for (const m of modelManager.getModelsByType('stratum')) {
                m.object.traverse((child: any) => {
                    if (!found && child.isMesh && String(child.userData?.id) === key) found = child
                })
            }
            if (!found) return { error: `mesh not found for key: ${key}` }
            const mesh = found as unknown as THREE.Mesh
            store().selectObject({
                id: mesh.userData.id,
                name: String(mesh.userData.name ?? mesh.userData.layerName ?? key),
                type: 'stratum',
                data: mesh.userData.modelData ?? {},
            })
            rendererManager.setOutlineEnabled(true)
            rendererManager.setOutlineSelectedObjects([mesh])
            return { id: key, name: String(mesh.userData.name ?? key) }
        },

        clearSelection() {
            store().selectObject(null)
            rendererManager.setOutlineSelectedObjects([])
        },

        /** 求某地层包围盒中心的屏幕坐标（配合外部坐标点击） */
        projectLayer(match: string) {
            const key = findLayerKeys(match)[0]
            if (!key) return null
            let found: THREE.Mesh | null = null
            for (const m of modelManager.getModelsByType('stratum')) {
                m.object.traverse((child: any) => {
                    if (!found && child.isMesh && String(child.userData?.id) === key) found = child
                })
            }
            if (!found) return null
            const mesh = found as unknown as THREE.Mesh
            const center = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3())
            return api.projectWorld(center.toArray())
        },

        /**
         * 世界坐标 → 页面像素坐标（CDP 派发真实鼠标事件用）。
         * 与 section.endpointScreen 一致，已加上 canvas 在页面中的偏移。
         */
        projectWorld(point: number[]) {
            const world = new THREE.Vector3(point[0], point[1], point[2])
            const ndc = world.clone().project(camera())
            const rect = rendererManager.renderer.domElement.getBoundingClientRect()
            return {
                x: rect.left + ((ndc.x + 1) / 2) * rect.width,
                y: rect.top + ((1 - ndc.y) / 2) * rect.height,
                world: world.toArray(),
            }
        },

        /** 渲染统计：draw calls/三角面/几何与纹理数/程序数/视口与 FPS */
        renderStats() {
            const renderer = rendererManager.renderer
            const info = renderer.info
            const size = renderer.getSize(new THREE.Vector2())
            return {
                render: {
                    calls: info.render.calls,
                    triangles: info.render.triangles,
                    lines: info.render.lines,
                    points: info.render.points,
                },
                memory: { geometries: info.memory.geometries, textures: info.memory.textures },
                programs: info.programs?.length ?? 0,
                viewport: { width: size.x, height: size.y, pixelRatio: renderer.getPixelRatio() },
                fps: telemetry.fps(),
            }
        },

        /** 页面控制台日志（含未捕获异常/Promise 拒绝）；level ∈ all|log|info|warn|error */
        getConsoleLogs(level = 'all', limit = 200) {
            return telemetry.getLogs(level, limit)
        },

        clearConsoleLogs() {
            telemetry.clearLogs()
            return { cleared: true }
        },

        /** 引擎原始句柄（调试用，仅限浏览器控制台；不会经桥暴露） */
        handles: {
            sceneManager, cameraManager, rendererManager, controlsManager, modelManager,
            get store() { return store() },
            get clipTool() { return options.getClipTool() },
            get explodeTool() { return options.getExplodeTool() },
            get gizmoTool() { return options.getGizmoTool() },
            get settlementStore() { return options.getSettlementStore?.() },
            get visualPreferencesStore() { return options.getVisualPreferencesStore?.() },
            get resourceStore() { return options.getResourceStore?.() },
            get settlementManager() { return options.getSettlementManager?.() },
            get scalarManager() { return options.getScalarManager?.() },
            get sectionStore() { return options.getSectionStore?.() },
            get sectionFillManager() { return options.getSectionFillManager?.() },
            get sectionLineManager() { return options.getSectionLineManager?.() },
            get axialCapManager() { return options.getAxialCapManager?.() },
            get bookmarkStore() { return options.getBookmarkStore?.() },
            get measureTool() { return options.getMeasureTool?.() },
            get virtualBoreholeStore() { return options.getVirtualBoreholeStore?.() },
            get animationStore() { return options.getAnimationStore?.() },
            get analysisToolStore() { return options.getAnalysisToolStore?.() },
            get analysisLinkStore() { return options.getAnalysisLinkStore?.() },
            get workContextStore() { return options.getWorkContextStore?.() },
            get workspaceStore() { return options.getWorkspaceStore?.() },
            get statisticsStore() { return options.getStatisticsStore?.() },
        },

        /** 沉陷位移场对比控制（P4：0/3/6/12 月阶段 + 基线开关） */
        settlement: {
            enable(on: boolean) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                const tools = options.getAnalysisToolStore?.()
                if (tools) {
                    if (on) void tools.enable('settlement')
                    else tools.disable('settlement')
                } else {
                    s.enabled = Boolean(on)
                }
                return { enabled: s.enabled }
            },
            /**
             * stage/stageIndex: 阶段序号；time 为旧脚本兼容（0→首期，1→末期）；
             * exaggeration: 纯显示端夸大；colorMode: original|dz|magnitude；baseline: 基线开关。
             */
            set(opts: {
                stage?: number; stageIndex?: number; time?: number; exaggeration?: number
                colorMode?: 'original' | 'dz' | 'magnitude'; baseline?: boolean
            } = {}) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                const stage = opts.stage ?? opts.stageIndex
                if (stage !== undefined) s.setStage(stage)
                else if (opts.time !== undefined) {
                    s.setStage(opts.time <= 0 ? 0 : Math.max(0, s.stages.length - 1))
                }
                if (opts.exaggeration !== undefined) s.setExaggeration(opts.exaggeration)
                if (opts.colorMode) s.setColorMode(opts.colorMode)
                if (opts.baseline !== undefined) s.setBaselineCompare(Boolean(opts.baseline))
                return api.settlement.info()
            },
            info() {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                const prefs = options.getVisualPreferencesStore?.()
                return {
                    enabled: s.enabled, playing: Boolean(s.playing), stageIndex: s.stageIndex, stageLabel: s.stageLabel,
                    stageMonths: s.activeStage?.months ?? null,
                    stageCount: s.stages.length,
                    stages: (s.stages ?? []).map((item: any) => ({
                        index: item.index, months: item.months, label: item.label,
                    })),
                    speed: prefs?.preferences?.animation?.speed ?? 1,
                    stageMaxSubsidenceM: s.stageMaxSubsidenceM, exaggeration: s.exaggeration,
                    colorMode: s.colorMode, baselineCompare: s.baselineCompare,
                    dataKind: s.dataKind, declaration: s.declaration,
                    fieldName: s.fieldName, capability: s.capability,
                    maxSubsidenceM: s.maxSubsidenceM,
                    boundLayers: s.boundLayers, boundVertices: s.boundVertices,
                    appliedMaxDz: s.appliedMaxDz, loadError: s.loadError,
                    bindIssues: s.bindIssues,
                    gpu: options.getSettlementManager?.()?.gpuStats ?? null,
                    // P6e：当前层/可采样层/共享 s/四期缓存与预取状态
                    layerCode: s.layerCode,
                    availableLayers: [...(s.availableLayers ?? [])],
                    hoverS: s.hoverS,
                    hoverOrigin: s.hoverOrigin,
                    profileLineKey: s.profileLineKey,
                    profileMatchKey: s.profileMatchKey,
                    profileSummary: s.profile ? {
                        layer: s.profile.layer, stageIndex: s.profile.stageIndex,
                        stageLabel: s.profile.stageLabel, lengthM: s.profile.lengthM,
                        direction: s.profile.direction, directionLabel: s.profile.directionLabel,
                        source: s.profile.source, dataKind: s.profile.dataKind,
                        minDzM: s.profile.minDzM, maxAbsDzM: s.profile.maxAbsDzM,
                        sampleCount: s.profile.sampleCount,
                        firstS: s.profile.points?.[0]?.s ?? null,
                        lastS: s.profile.points?.[s.profile.points.length - 1]?.s ?? null,
                    } : null,
                    profileCache: { ...s.profileCacheInfo, keys: [...(s.profileCacheInfo?.keys ?? [])] },
                    prefetch: { ...s.prefetchState, stages: [...(s.prefetchState?.stages ?? [])] },
                    profileLoading: s.profileLoading,
                    profileError: s.profileError,
                }
            },
            /** P6e：切换沉陷当前层（manifest 登记层，如 L01/L06） */
            setLayer(layer: string) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                s.setLayer(String(layer))
                return api.settlement.info()
            },
            /** P6e：按当前/指定线同步当前期曲线（走缓存，当前优先） */
            async syncProfile(line?: { a: { x: number; y: number }; b: { x: number; y: number } }) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                const sec = options.getSectionStore?.()
                const target = line ?? {
                    a: { x: sec.line.a.x, y: sec.line.a.y }, b: { x: sec.line.b.x, y: sec.line.b.y },
                }
                const profile = await s.syncProfileFor(target, { prefetch: true })
                return { profile: profile ? { layer: profile.layer, stageIndex: profile.stageIndex, lengthM: profile.lengthM, points: profile.points.length } : null, ...api.settlement.info() }
            },
            /** P6e：等待空闲预取结束（四期缓存核对） */
            async waitPrefetch(timeoutMs = 8000) {
                const s = options.getSettlementStore?.()
                const ok = s?.waitForPrefetchIdle ? await s.waitForPrefetchIdle(timeoutMs) : false
                return { ok, ...api.settlement.info() }
            },
            /** P6e：查询缓存中某一期的曲线（当前线/层，或最近匹配） */
            cachedProfile(stage?: number, layer?: string, line?: { a: { x: number; y: number }; b: { x: number; y: number } }) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                const sec = options.getSectionStore?.()
                const target = line ?? {
                    a: { x: sec.line.a.x, y: sec.line.a.y }, b: { x: sec.line.b.x, y: sec.line.b.y },
                }
                const found = s.nearestCachedProfile(target, layer ?? s.layerCode, stage ?? s.stageIndex)
                if (!found) return null
                const p = found.profile
                const mid = p.points[Math.floor(p.points.length / 2)] ?? null
                return {
                    exact: found.exact, layer: p.layer, stageIndex: p.stageIndex,
                    lengthM: p.lengthM, points: p.points.length, minDzM: p.minDzM,
                    maxAbsDzM: p.maxAbsDzM,
                    firstS: p.points[0]?.s ?? null, lastS: p.points[p.points.length - 1]?.s ?? null,
                    midS: mid?.s ?? null, midDz: mid?.dz ?? null,
                    direction: p.direction, dataKind: p.dataKind,
                }
            },
            /** P6e：沉陷曲线/三维共享里程 s（null 清除） */
            setHoverS(s: number | null, origin = 'remote') {
                const store = options.getSettlementStore?.()
                if (!store) return { error: 'settlement store not ready' }
                store.setHoverS(s === null ? null : Number(s), origin)
                return { hoverS: store.hoverS, hoverOrigin: store.hoverOrigin }
            },
            /** P6e：清除曲线缓存（测试缓存失效/重取） */
            clearCache() {
                const store = options.getSettlementStore?.()
                store?.clearProfileCache?.()
                return api.settlement.info()
            },
            /** P5-3b：阶段动画播放/暂停（仅沉陷对比开启时允许）。 */
            play(playing = true) {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                s.setPlaying(Boolean(playing))
                return api.settlement.info()
            },
            togglePlayback() {
                const s = options.getSettlementStore?.()
                if (!s) return { error: 'settlement store not ready' }
                s.togglePlayback()
                return api.settlement.info()
            },
        },

        /** 测距工具与最近一次工程坐标读数（图 5-5 取证用） */
        measure: {
            enable(on = true) {
                const tools = options.getAnalysisToolStore?.()
                if (tools) {
                    if (on) void tools.enable('records')
                    else tools.disable('records')
                } else {
                    store().activateTool(on ? 'measure' : null)
                }
                return { enabled: store().toolState.measureEnabled }
            },
            clear() {
                options.getMeasureTool?.()?.clear()
                store().clearMeasurements()
                return { count: 0 }
            },
            info() {
                const list = store().measurements || []
                const tool = options.getMeasureTool?.()
                return {
                    enabled: store().toolState.measureEnabled,
                    count: list.length,
                    lastDistance: store().lastMeasurementDistance,
                    last: list.length ? { ...list[list.length - 1] } : null,
                    records: list.map((item: any) => ({ ...item })),
                    highlightedId: store().measurementHighlightedId ?? null,
                    toolHighlightedId: tool?.getHighlightedId ? tool.getHighlightedId() : null,
                    toolResultCount: tool?.getResults ? tool.getResults().length : null,
                    highlight: tool?.getHighlightInfo ? tool.getHighlightInfo() : null,
                    pending: tool?.getPendingInfo ? tool.getPendingInfo() : null,
                }
            },
            /** P6e：点记录高亮三维线段（null 清除） */
            highlight(id: string | null) {
                store().setMeasurementHighlighted(id ? String(id) : null)
                return api.measure.info()
            },
        },

        /** 虚拟钻孔（Java W4-03 接口结果，图 5-7 取证用） */
        virtualBorehole: {
            info() {
                const s = options.getVirtualBoreholeStore?.()
                if (!s) return { error: 'virtual borehole store not ready' }
                return {
                    loading: s.loading,
                    error: s.error,
                    point: { ...s.point },
                    autoFollowLine: s.autoFollowLine,
                    source: s.sourceInfo,
                    requestInfo: { ...s.requestInfo },
                    result: s.result,
                    // P6e：选段/邻孔标记/确认记录（仅确认点发请求、不混入统计孔数）
                    layers: s.layers ? s.layers.map((layer: any) => ({ ...layer })) : [],
                    keyLayer: s.keyLayerForDisplay ? { ...s.keyLayerForDisplay } : null,
                    selectedLayerName: s.selectedLayerName,
                    selectedLayer: s.selectedLayer ? { ...s.selectedLayer } : null,
                    selectedNeighborCode: s.selectedNeighborCode,
                    neighborMark: s.neighborMark ? { ...s.neighborMark } : null,
                    neighborsEmpty: s.neighborsEmpty,
                    totalDepthM: s.totalDepthM,
                    lastConfirmed: { ...s.lastConfirmed },
                }
            },
            /** P6e：选段（标亮虚拟柱对应深度） */
            selectLayer(name: string | null) {
                const s = options.getVirtualBoreholeStore?.()
                if (!s) return { error: 'virtual borehole store not ready' }
                s.selectLayer(name ? String(name) : null)
                return api.virtualBorehole.info()
            },
            /** P6e：点邻孔（标记同源实孔 / 未加载只标位置） */
            selectNeighbor(code: string | null) {
                const s = options.getVirtualBoreholeStore?.()
                if (!s) return { error: 'virtual borehole store not ready' }
                s.selectNeighbor(code ? String(code) : null)
                return api.virtualBorehole.info()
            },
            async sample(point?: number[]) {
                const s = options.getVirtualBoreholeStore?.()
                if (!s) return { error: 'virtual borehole store not ready' }
                const target = point ? { x: Number(point[0]), y: Number(point[1]) } : undefined
                const ok = await s.sample(target, 'remote')
                return { ok, ...api.virtualBorehole.info() }
            },
            setProvider(provider: any) {
                const s = options.getVirtualBoreholeStore?.()
                if (!s) return { error: 'virtual borehole store not ready' }
                s.setProvider(typeof provider === 'function' ? provider : null)
                return { hasCustomProvider: typeof provider === 'function' }
            },
        },

        /** 剖面填充面控制与统计（环数据、按对象显隐/透明度/高亮、构建结果） */
        section: {
            /** 启用开关会触发 SceneCanvas 的构建/释放链路（含全链路 dispose） */
            enable(on: boolean) {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                const tools = options.getAnalysisToolStore?.()
                if (tools) {
                    if (on) void tools.enable('section')
                    else tools.disable('section')
                } else {
                    s.setEnabled(Boolean(on))
                }
                return { enabled: s.enabled }
            },
            setVisible(objectCode: string, visible: boolean) {
                const s = options.getSectionStore?.()
                s?.setObjectVisible(objectCode, Boolean(visible))
                return { objectStates: { ...s?.objectStates } }
            },
            setOpacity(objectCode: string, opacity: number) {
                const s = options.getSectionStore?.()
                s?.setObjectOpacity(objectCode, Number(opacity))
                return { objectStates: { ...s?.objectStates } }
            },
            highlight(objectCode: string | null) {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                if (objectCode === null) s.setHighlighted(null)
                else s.setHighlighted(objectCode)
                return { highlightedObjectCode: s.highlightedObjectCode }
            },
            /** F3：端点编辑开关（fixture 下需先注入 provider） */
            setLineEditing(on: boolean) {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                s.setLineEditing(Boolean(on))
                return { lineEditing: s.lineEditing, canEditLine: s.canEditLine }
            },
            /** F3：直接设置剖面线并发一次立即请求（书签/自动化用） */
            setLine(a: any, b: any, opts: { request?: boolean } = {}) {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                s.setLine(a, b)
                if (opts.request !== false) s.queueSectionRequest('remote', true)
                return { line: { ...s.line }, requestInfo: { ...s.requestInfo } }
            },
            setRetainedSide(side: 'LEFT' | 'RIGHT') {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                s.setRetainedSide(side)
                return { retainedSide: s.line.retainedSide }
            },
            /** F3：注入测试 provider（模拟 Java 任意线响应/网络延迟） */
            setProvider(provider: any) {
                const s = options.getSectionStore?.()
                if (!s) return { error: 'section store not ready' }
                s.setSectionProvider(typeof provider === 'function' ? provider : null)
                return { hasCustomProvider: s.hasCustomProvider, canEditLine: s.canEditLine }
            },
            /** F3：当前剖面线/裁剪状态 */
            line() {
                const manager = options.getSectionLineManager?.()
                return manager ? manager.getInfo() : null
            },
            /** F3：请求流水账（issued/applied/aborted/dropped） */
            requestInfo() {
                const s = options.getSectionStore?.()
                return s ? { ...s.requestInfo } : null
            },
            /** F3：端点屏幕坐标（CDP 派发真实鼠标事件用） */
            endpointScreen(which: 'A' | 'B' = 'B') {
                const manager = options.getSectionLineManager?.()
                return manager ? manager.getEndpointScreenPosition(which) : null
            },
            /** P6d：整线平移手柄屏幕坐标 */
            wholeLineScreen() {
                const manager = options.getSectionLineManager?.()
                return manager && manager.getWholeLineScreenPosition ? manager.getWholeLineScreenPosition() : null
            },
            /** F3：三维填充对象内部的屏幕坐标（三维点击→二维高亮取证用） */
            objectScreen(objectCode: string) {
                const fillManager = options.getSectionFillManager?.()
                const root = fillManager?.getRoot?.()
                const s = options.getSectionStore?.()
                if (!root || !s?.line) return null
                let group: THREE.Object3D | null = null
                root.traverse((child: any) => {
                    if (child.name === `section_fill_${objectCode}`) group = child
                })
                if (!group) return null
                let mesh: THREE.Mesh | null = null
                ;(group as THREE.Object3D).traverse((child: any) => {
                    if (!mesh && child.isMesh && child.geometry?.getAttribute) mesh = child as THREE.Mesh
                })
                if (!mesh) return null

                root.updateMatrixWorld(true)
                const origin = fillManager?.getStats?.().origin
                const a = s.line.a
                const b = s.line.b
                const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
                const ux = (b.x - a.x) / length
                const uy = (b.y - a.y) / length
                const rect = rendererManager.renderer.domElement.getBoundingClientRect()

                // 取面积最大的若干个三角形重心作为候选点：重心一定落在真实填充区域内，
                // 大三角形还能尽量远离多边形边界，避免屏幕像素四舍五入后点到相邻对象。
                const position = (mesh as THREE.Mesh).geometry.getAttribute('position')
                const candidates: Array<{ point: THREE.Vector3; area: number }> = []
                for (let i = 0; i + 2 < position.count; i += 3) {
                    const ax = position.getX(i), ay = position.getY(i), az = position.getZ(i)
                    const bx = position.getX(i + 1), by = position.getY(i + 1), bz = position.getZ(i + 1)
                    const cx = position.getX(i + 2), cy = position.getY(i + 2), cz = position.getZ(i + 2)
                    const ux1 = bx - ax, uy1 = by - ay, uz1 = bz - az
                    const vx1 = cx - ax, vy1 = cy - ay, vz1 = cz - az
                    const nx = uy1 * vz1 - uz1 * vy1
                    const ny = uz1 * vx1 - ux1 * vz1
                    const nz = ux1 * vy1 - uy1 * vx1
                    candidates.push({
                        point: new THREE.Vector3(
                            (ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3,
                        ),
                        area: Math.hypot(nx, ny, nz),
                    })
                }
                candidates.sort((left, right) => right.area - left.area)
                const shortlist = candidates.slice(0, 24).map(item => item.point)

                const project = (local: THREE.Vector3) => {
                    const world = root.localToWorld(local.clone())
                    const ndc = world.clone().project(camera())
                    return {
                        x: rect.left + ((ndc.x + 1) / 2) * rect.width,
                        y: rect.top + ((1 - ndc.y) / 2) * rect.height,
                        world,
                    }
                }
                /** 该屏幕点经射线拾取命中的剖面对象（与 SelectionManager 的语义一致） */
                const pickCodeAt = (screenX: number, screenY: number) => {
                    // 与 SelectionManager 使用同一条 firstHitOnly 拾取路径，
                    // 否则共面剖面对象在取证脚本里可能预测到与真实点击不同的对象。
                    const raycaster = new PickRaycaster()
                    raycaster.setFromCamera(new THREE.Vector2(
                        ((screenX - rect.left) / rect.width) * 2 - 1,
                        -((screenY - rect.top) / rect.height) * 2 + 1,
                    ), camera())
                    const hits = raycaster.intersectObject(root, true)
                    for (const hit of hits) {
                        let node: THREE.Object3D | null = hit.object
                        while (node && !node.userData?.type) node = node.parent
                        if (node?.userData?.type === 'section-fill') {
                            return {
                                code: String(node.userData.objectCode),
                                local: root.worldToLocal(hit.point.clone()),
                            }
                        }
                    }
                    return null
                }
                const offsets = [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [4, 3], [-4, 3], [4, -3], [-4, -3]]
                for (const candidate of shortlist) {
                    const projected = project(candidate)
                    for (const [dx, dy] of offsets) {
                        // CDP 鼠标事件最终落在整数像素：这里先取整再预测，
                        // 避免“预测命中 U04F3、真实点击却命中 U04F1”的亚像素偏差。
                        const screenX = Math.round(projected.x + dx)
                        const screenY = Math.round(projected.y + dy)
                        const hit = pickCodeAt(screenX, screenY)
                        if (hit?.code !== objectCode) continue
                        // 射线命中点在填充面几何坐标系里，反算 (s,z) 供二维图定位
                        const local = hit.local
                        const gx = local.x + (origin?.x ?? 0)
                        const gy = local.y + (origin?.y ?? 0)
                        return {
                            x: screenX,
                            y: screenY,
                            world: project(local).world.toArray(),
                            sectionPoint: {
                                sM: (gx - a.x) * ux + (gy - a.y) * uy,
                                zM: local.z + (origin?.z ?? 0),
                            },
                        }
                    }
                }
                return null
            },
            info() {
                const s = options.getSectionStore?.()
                const manager = options.getSectionFillManager?.()
                const result = s?.result
                return {
                    enabled: s?.enabled ?? false,
                    highlighted: s?.highlightedObjectCode ?? null,
                    highlightSource: s?.highlightSource ?? null,
                    lineEditing: s?.lineEditing ?? false,
                    picking: s?.picking ?? false,
                    canEditLine: s?.canEditLine ?? false,
                    hasCustomProvider: s?.hasCustomProvider ?? false,
                    line: s?.line ? { ...s.line } : null,
                    pinnedModelVersionId: s?.pinnedModelVersionId ?? null,
                    requestInfo: s?.requestInfo ? { ...s.requestInfo } : null,
                    loading: s?.loading ?? false,
                    loadError: s?.loadError ?? null,
                    ringError: s?.ringError ?? null,
                    corridorError: s?.corridorError ?? null,
                    // 数据源与响应标识：闸门取证脚本据此断言浏览器确实消费 Java 响应
                    source: s?.sourceInfo ?? null,
                    modelVersionId: result?.modelVersionId ?? null,
                    crsKey: result?.crsKey ?? null,
                    algorithmVersion: result?.algorithmVersion ?? null,
                    a: result?.a ?? null,
                    b: result?.b ?? null,
                    objectCount: result?.objectCount ?? 0,
                    ringCount: result?.ringCount ?? 0,
                    netAreaM2: result?.netAreaM2 ?? null,
                    zRangeM: result?.zRangeM ?? null,
                    lengthM: result?.lengthM ?? null,
                    // 走廊独立请求的摘要与孔序列，供 P1 取证断言 12 孔 / 268 层段
                    corridor: s?.corridor
                        ? {
                            modelVersionId: s.corridor.modelVersionId,
                            lengthM: s.corridor.lengthM,
                            corridorHalfWidthM: s.corridor.corridorHalfWidthM,
                            holeCount: s.corridor.holeCount,
                            segmentCount: s.corridor.segmentCount,
                            holes: s.corridor.holes.map((hole: { code: string; sM: number; offsetM: number; segments: unknown[] }) => ({
                                code: hole.code,
                                sM: hole.sM,
                                offsetM: hole.offsetM,
                                segments: hole.segments.length,
                            })),
                        }
                        : null,
                    objectStates: { ...(s?.objectStates ?? {}) },
                    built: manager ? manager.getStats() : null,
                    sessionEpoch: s?.sessionEpoch ?? null,
                    targetSeq: s?.targetSeq ?? null,
                    ringSnapshotKey: s?.ringSnapshotKey ?? '',
                    corridorSnapshotKey: s?.corridorSnapshotKey ?? '',
                    pairedSnapshotKey: s?.pairedSnapshotKey ?? '',
                    cacheStats: s?.cacheStats ? { ...s.cacheStats } : null,
                    stale: s?.stale ?? false,
                    resultLine: result ? { a: result.a, b: result.b } : null,
                    corridorLine: s?.corridor ? { a: s.corridor.a, b: s.corridor.b } : null,
                }
            },
        },

        /** P6c/P6d：同屏联动状态与动作（目标/已算/游标/趋势/读数） */
        link: {
            state() {
                const store = options.getAnalysisLinkStore?.()
                return store ? JSON.parse(JSON.stringify(store.sessionState)) : { error: 'analysisLink store not ready' }
            },
            trend() {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                return JSON.parse(JSON.stringify({
                    summary: store.trendSummary,
                    status: store.trendStatus,
                    points: store.trendPoints,
                    series: store.trendSeries,
                }))
            },
            readout() {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                return JSON.parse(JSON.stringify(store.readout))
            },
            events() {
                const store = options.getAnalysisLinkStore?.()
                return store ? JSON.parse(JSON.stringify(store.eventLog ?? [])) : []
            },
            seek(s: number, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.seek(Number(s), origin)
                return api.link.state()
            },
            hoverS(s: number | null, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.hoverSAt(s === null ? null : Number(s), origin)
                return api.link.readout()
            },
            hover(code: string | null, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.hover(code, origin)
                return api.link.state()
            },
            pin(code: string | null, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.pin(code, origin)
                return api.link.state()
            },
            setMetric(metric: string, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.setMetric(metric as any, origin)
                return api.link.trend().summary
            },
            dragLine(a: any, b: any, phase: 'drag' | 'end' = 'end', origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.dragLine(a, b, phase, origin)
                return api.link.state()
            },
            setSweep(d: number, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.setSweepOffset(Number(d), origin, true)
                return api.link.state()
            },
            play(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.play(origin)
                return api.link.state()
            },
            async pause(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                await store.pause(origin)
                return api.link.state()
            },
            reset(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.reset(origin)
                return api.link.state()
            },
            selectPoint(d: number, origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.selectTrendPoint(Number(d), origin)
                return api.link.state()
            },
            /** P6d 方案 A：浮动扫掠趋势卡片状态与显隐控制（自动出现/固定/收起/展开） */
            card() {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                return JSON.parse(JSON.stringify(store.sessionState.trendCard))
            },
            pinCard(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.toggleTrendCardPin(origin)
                return api.link.card()
            },
            collapseCard(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.collapseTrendCard(origin)
                return api.link.card()
            },
            expandCard(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.expandTrendCard(origin)
                return api.link.card()
            },
            showCard(origin = 'remote') {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.showTrendCard(origin)
                return api.link.card()
            },
            resetCardPos() {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                store.setTrendCardPos(null, null)
                return api.link.card()
            },
            sampleAt(s: number, code?: string | null) {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                return JSON.parse(JSON.stringify(store.sampleAt(Number(s), code ?? undefined)))
            },
            readoutAt(s: number, code?: string | null) {
                const store = options.getAnalysisLinkStore?.()
                if (!store) return { error: 'analysisLink store not ready' }
                return JSON.parse(JSON.stringify(store.readoutAt(Number(s), code ?? undefined)))
            },
        },

        /** 轴向三轴剖切封口面（不再依赖“含内部面”的合并模型） */
        axialCap: {
            /** 当前封口面统计：层数/环数/三角形/构建耗时/被节流丢弃次数 */
            info() {
                const manager = options.getAxialCapManager?.()
                return manager ? manager.getStats() : null
            },
        },

        /** P6e：三轴剖切目标/已算/阶梯采样点与封口状态 */
        clip: {
            info() {
                const s = store()
                const tool = options.getClipTool?.()
                const axis = s.toolState.clipAxis as 'x' | 'y' | 'z'
                const keepLower = Boolean(s.toolState.clipKeepLower)
                const origin = s.coordinateOrigin
                const scale = Number(s.verticalScale) || 1
                const world = Number(s.toolState.clipHeight) || 0
                const engPosition = clipWorldToEngineering(axis, world, origin, scale)
                return {
                    enabled: Boolean(s.toolState.clipEnabled),
                    axis,
                    keepLower,
                    origin: origin ? { ...origin } : null,
                    verticalScale: scale,
                    target: { axis, keepLower, worldPosition: world, engPosition },
                    applied: s.clipApplied ? { ...s.clipApplied } : null,
                    pending: s.clipPending ? { ...s.clipPending } : null,
                    building: Boolean(s.clipPending),
                    samples: (s.clipSamples ?? []).map((item: any) => ({ ...item })),
                    capEnabled: Boolean(s.clipCapEnabled),
                    capStats: s.clipCapStats ? { ...s.clipCapStats } : null,
                    capInfo: options.getAxialCapManager?.()?.getStats?.() ?? null,
                    clipToolEnabled: Boolean(tool?.isEnabled?.()),
                    clipPlane: tool?.getPlane ? (() => {
                        const plane = tool.getPlane()
                        return { normal: plane.normal.toArray(), constant: plane.constant }
                    })() : null,
                }
            },
            /** 以工程坐标定位剖切面（与滑块同一目标线；同步扫掠当前值） */
            seekEngineering(value: number) {
                const s = store()
                const axis = s.toolState.clipAxis as 'x' | 'y' | 'z'
                const origin = s.coordinateOrigin
                const scale = Number(s.verticalScale) || 1
                const world = clipEngineeringToWorld(axis, Number(value), origin, scale)
                s.setClipHeight(world)
                const animation = options.getAnimationStore?.()
                if (animation?.sweep?.target === 'clip') animation.setCurrent(world)
                return api.clip.info()
            },
            /** 在当前工程轴上定位（供测试把采样点落到可预期位置） */
            setAxis(axis: 'x' | 'y' | 'z') {
                store().setClipAxis(axis)
                return api.clip.info()
            },
            clearSamples() {
                store().clearClipSamples()
                return api.clip.info()
            },
        },

        /** P5-3b：视图/投影/叠加参照（比例尺、指北针、工程坐标轴、预设视图） */
        viewport: {
            info() {
                const prefs = options.getVisualPreferencesStore?.()?.preferences
                return {
                    projection: cameraManager.mode ?? (cameraManager.isOrthographic ? 'orthographic' : 'perspective'),
                    settings: prefs?.viewport ?? null,
                    animation: prefs?.animation ?? null,
                    hud: options.getViewportHud?.() ?? null,
                }
            },
            scaleBar() {
                return options.getViewportHud?.()?.scale ?? null
            },
            compass() {
                return options.getViewportHud?.()?.compass ?? null
            },
            axes() {
                return options.getViewportHud?.()?.axes ?? null
            },
            /** 切换投影（写入统一设置草稿，保存后持久化）。 */
            setProjection(mode: 'perspective' | 'orthographic') {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                prefs.updateViewport({ projection: mode === 'orthographic' ? 'orthographic' : 'perspective' })
                return api.viewport.info()
            },
            /** 开关叠加参照（scaleBar / compass / axes）。 */
            setOverlay(patch: Record<string, boolean>) {
                const prefs = options.getVisualPreferencesStore?.()
                if (!prefs) return { error: 'preferences store not ready' }
                prefs.updateViewport(patch)
                return api.viewport.info()
            },
            /** 预设轴向视图：top/bottom/front/back/left/right。 */
            preset(name: string) {
                if (!['top', 'bottom', 'front', 'back', 'left', 'right'].includes(name)) {
                    return { error: `unknown preset: ${name}` }
                }
                options.applyViewPreset?.(name)
                return { preset: name, ...api.getView() }
            },
            /** 适配全场景（重置视角）。 */
            fit() {
                return api.fitView(1)
            },
        },

        /** P6：工作台统计（4 KPI + 2 直方图，前端聚合 Java 同版本响应）。 */
        statistics: {
            info() {
                const store = options.getStatisticsStore?.()
                return store?.debugInfo?.() ?? { error: 'statistics store not ready' }
            },
            reload() {
                const store = options.getStatisticsStore?.()
                if (!store?.load) return { error: 'statistics store not ready' }
                void store.load()
                return api.statistics.info()
            },
            setSource(source: string) {
                const store = options.getStatisticsStore?.()
                if (!store?.setSource) return { error: 'statistics store not ready' }
                void store.setSource(source === 'RESOURCE' ? 'RESOURCE' : 'SNAPSHOT')
                return api.statistics.info()
            },
        },

        /** P5-3b：剖面/剖切扫掠动画（播放/暂停/复位/步进参数 + 单帧导出钩子） */
        animation: {
            sweep() {
                const store = options.getAnimationStore?.()
                return store ? JSON.parse(JSON.stringify(store.sweep)) : null
            },
            setSweep(patch: Record<string, number>) {
                const store = options.getAnimationStore?.()
                if (!store) return { error: 'animation store not ready' }
                store.updateSweep(patch)
                return api.animation.sweep()
            },
            playSweep() {
                const store = options.getAnimationStore?.()
                if (!store) return { error: 'animation store not ready' }
                store.setPlaying(true)
                return api.animation.sweep()
            },
            pauseSweep() {
                const store = options.getAnimationStore?.()
                if (!store) return { error: 'animation store not ready' }
                store.setPlaying(false)
                return api.animation.sweep()
            },
            resetSweep() {
                const store = options.getAnimationStore?.()
                if (!store) return { error: 'animation store not ready' }
                store.requestReset()
                return api.animation.sweep()
            },
            /** 当前帧 PNG（P6 扫掠帧序列导出预留：本轮只提供单帧钩子）。 */
            captureFrame() {
                return options.captureSweepFrame?.() ?? null
            },
            /** P6：导出阶段动画（0/3/6/12 月）或剖面/剖切扫掠 PNG 序列 + manifest。 */
            async exportFrames(opts?: Record<string, unknown>) {
                const animation = options.getAnimationStore?.()
                if (animation?.exportFrames) return animation.exportFrames(opts ?? {})
                return { supported: false, error: 'animation store not ready' }
            },
        },

        /** F3 剖面书签：保存/恢复/删除与状态读取（自动化取证入口） */
        bookmarks: {
            info() {
                const b = options.getBookmarkStore?.()
                if (!b) return { error: 'bookmark store not ready' }
                return {
                    mode: b.mode,
                    storage: b.storageLabel,
                    projectId: b.projectId,
                    count: b.list.length,
                    loading: b.loading,
                    saving: b.saving,
                    error: b.error,
                    lastSavedId: b.lastSavedId,
                    lastRestoredId: b.lastRestoredId,
                    autoRestoredId: b.autoRestoredId,
                    autoRestoreError: b.autoRestoreError,
                }
            },
            list() {
                const b = options.getBookmarkStore?.()
                return b ? b.list.map((item: any) => ({ ...item })) : []
            },
            save(name?: string) {
                const b = options.getBookmarkStore?.()
                if (!b) return { error: 'bookmark store not ready' }
                return b.saveCurrent(name)
            },
            restore(id: string) {
                const b = options.getBookmarkStore?.()
                if (!b) return { error: 'bookmark store not ready' }
                return b.restoreById(id)
            },
            remove(id: string) {
                const b = options.getBookmarkStore?.()
                if (!b) return { error: 'bookmark store not ready' }
                return b.removeById(id)
            },
        },
    }

    function findLayerKeys(match: string): string[] {
        const needle = String(match).toLowerCase()
        return (store().stratumLayers || [])
            .filter((l: any) =>
                String(l.layerName).toLowerCase().includes(needle) ||
                String(l.key).toLowerCase().includes(needle))
            .map((l: any) => l.key)
    }

    ;(window as any).__geomine = api
    console.info('[GeoMine3D] 远程控制桥已安装：window.__geomine')

    // 桥接到后端中继，供 MCP 服务远程调用；返回清理函数随画布卸载。
    // 说明：window.__geomine 在版本切换的卸载/重挂间隙保留旧引用，避免过渡期脚本读取报错；
    // 白底路由不挂载 SceneCanvas，并在 ThesisCaptureView 挂载时主动清理该对象（P6f 不开放调试桥）。
    return startRemoteBridgeClient({
        api: api as unknown as Record<string, unknown>,
        telemetry,
        getProjectId: parseWorkspaceProjectId,
        getAllowEval: () => explicitRemote,
    })
}

/** 从路由路径取 projectId（workspace/overview/thesis/modeling 共用），取不到时用 default */
function parseWorkspaceProjectId(): string {
    const match = /^\/(?:workspace|overview|thesis|projects)\/([^/?#]+)/.exec(window.location.pathname)
    return match?.[1] ? decodeURIComponent(match[1]) : 'default'
}
