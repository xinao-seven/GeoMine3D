import * as THREE from 'three'
import { PickRaycaster } from '../core/bvh'
import type { HighlightManager } from './HighlightManager'

export type SelectionCallback = (
    object: THREE.Object3D | null,
    point?: THREE.Vector3,
    pick?: HoverPick,
) => void
/** 悬停命中的具体网格与实例（钻孔 InstancedMesh 用它反查层段）。 */
export interface HoverPick {
    object: THREE.Object3D
    instanceId?: number
    /** 命中三角面顶点索引（沉陷 |dz| 悬停读数）；InstancedMesh 不提供。 */
    face?: { a: number; b: number; c: number }
}
export type HoverCallback = (
    object: THREE.Object3D | null,
    event: MouseEvent | null,
    point?: THREE.Vector3,
    pick?: HoverPick,
) => void

export class SelectionManager {
    // firstHitOnly：BVH 命中即返回最近三角形，点击/悬停不必收集全部交点
    private raycaster = new PickRaycaster()
    private pointer = new THREE.Vector2()
    private camera: THREE.Camera
    private scene: THREE.Scene
    private domElement: HTMLElement
    private highlightManager: HighlightManager
    private onSelect: SelectionCallback
    private onHover?: HoverCallback
    private enabled = true
    private hoverEnabled = true
    private hoveredObject: THREE.Object3D | null = null
    private hoveredInstanceId: number | undefined
    private hoverTimerId: ReturnType<typeof setTimeout> | null = null
    private pendingHoverEvent: MouseEvent | null = null
    private lastHoverTime = 0
    private readonly HOVER_THROTTLE_MS = 200
    private pickTargets: THREE.Object3D[] = []

    constructor(
        camera: THREE.Camera,
        scene: THREE.Scene,
        domElement: HTMLElement,
        highlightManager: HighlightManager,
        onSelect: SelectionCallback,
        onHover?: HoverCallback
    ) {
        this.camera = camera
        this.scene = scene
        this.domElement = domElement
        this.highlightManager = highlightManager
        this.onSelect = onSelect
        this.onHover = onHover
        this.domElement.addEventListener('click', this._onClick)
        this.domElement.addEventListener('mousemove', this._onMouseMove)
        this.domElement.addEventListener('mouseleave', this._onMouseLeave)
    }

    // 从命中结果中回溯到业务对象节点（带 type）。
    private _findBusinessObject(intersects: THREE.Intersection[]): THREE.Object3D | null {
        const hit = intersects.find(i => {
            for (let node: THREE.Object3D | null = i.object; node; node = node.parent) {
                if (!node.visible) return false
            }
            let obj: THREE.Object3D | null = i.object
            while (obj) {
                if (obj.userData.type) return true
                obj = obj.parent
            }
            return false
        })

        if (!hit) return null

        let obj: THREE.Object3D | null = hit.object
        while (obj) {
            if (obj.userData.type) return obj
            obj = obj.parent ?? null
        }

        return null
    }

    private _pickObjectByEvent(event: MouseEvent): {
        obj: THREE.Object3D
        point: THREE.Vector3
        pick: HoverPick
    } | null {
        const rect = this.domElement.getBoundingClientRect()
        this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
        this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

        this.raycaster.setFromCamera(this.pointer, this.camera)
        const pickRoots = this.pickTargets.length ? this.pickTargets : this.scene.children
        const intersects = this.raycaster.intersectObjects(pickRoots, true)
        const obj = this._findBusinessObject(intersects)
        if (!obj) return null
        const hit = intersects.find(i => i.object === obj || this._isDescendant(obj, i.object))
        return {
            obj,
            point: (hit?.point ?? intersects[0]?.point)?.clone(),
            pick: hit ? {
                object: hit.object,
                instanceId: hit.instanceId,
                // InstancedMesh（钻孔）的 face 属于实例几何，不能直接当层段顶点索引。
                face: hit.face && !(hit.object as any).isInstancedMesh
                    ? { a: hit.face.a, b: hit.face.b, c: hit.face.c } : undefined,
            } : { object: obj },
        }
    }

    // 判断 node 是否在 ancestor 子树内（用于从命中列表里取业务节点的交点）。
    private _isDescendant(ancestor: THREE.Object3D, node: THREE.Object3D): boolean {
        let current: THREE.Object3D | null = node
        while (current) {
            if (current === ancestor) return true
            current = current.parent
        }
        return false
    }

    // 基于鼠标点击执行射线拾取，并向上回溯到业务对象节点。
    private _onClick = (event: MouseEvent) => {
        if (!this.enabled) return

        const picked = this._pickObjectByEvent(event)
        if (picked) {
            this.highlightManager.select(picked.obj)
            this.onSelect(picked.obj, picked.point, picked.pick)
            return
        }

        this.highlightManager.select(null)
        this.onSelect(null)
    }

    // 鼠标移动时执行轻量拾取，仅用于悬停提示（带 120ms 时间节流）。
    private _onMouseMove = (event: MouseEvent) => {
        if (!this.enabled || !this.hoverEnabled) {
            if (this.hoveredObject) {
                this.hoveredObject = null
                this.hoveredInstanceId = undefined
                this.onHover?.(null, null)
            }
            return
        }

        this.pendingHoverEvent = event
        if (this.hoverTimerId !== null) return

        this.hoverTimerId = setTimeout(() => {
            this.hoverTimerId = null
            const e = this.pendingHoverEvent
            this.pendingHoverEvent = null
            if (!e || !this.enabled || !this.hoverEnabled) return

            const now = performance.now()
            if (now - this.lastHoverTime < this.HOVER_THROTTLE_MS) return

            this.lastHoverTime = now
            const picked = this._pickObjectByEvent(e)
            const obj = picked?.obj ?? null
            const nextUuid = obj?.uuid ?? null
            const nextInstanceId = picked?.pick.instanceId
            if (nextUuid === (this.hoveredObject?.uuid ?? null) &&
                nextInstanceId === this.hoveredInstanceId) return

            this.hoveredObject = obj
            this.hoveredInstanceId = nextInstanceId
            this.onHover?.(obj, obj ? e : null, picked?.point, picked?.pick)
        }, this.HOVER_THROTTLE_MS)
    }

    // 鼠标离开画布时清理悬停状态。
    private _onMouseLeave = () => {
        this.pendingHoverEvent = null
        if (this.hoverTimerId !== null) {
            clearTimeout(this.hoverTimerId)
            this.hoverTimerId = null
        }
        if (!this.hoveredObject) return
        this.hoveredObject = null
        this.hoveredInstanceId = undefined
        this.onHover?.(null, null)
    }

    // 启停选择能力，关闭时会清空当前选中状态。
    setEnabled(enabled: boolean, silent = false) {
        this.enabled = enabled
        if (!enabled) {
            // 程序性暂停拾取（如切统计隐藏场景）不应清空业务选中/锁定状态；
            // 仅真实点击空白处才通过 _onClick 触发 onSelect(null)。
            if (!silent) {
                this.highlightManager.select(null)
                this.onSelect(null)
            }
            if (this.hoveredObject) {
                this.hoveredObject = null
                this.hoveredInstanceId = undefined
                this.onHover?.(null, null)
            }
            this.pendingHoverEvent = null
            if (this.hoverTimerId !== null) {
                clearTimeout(this.hoverTimerId)
                this.hoverTimerId = null
            }
        }
    }

    // 控制悬停拾取能力，不影响点击选择。
    setHoverEnabled(enabled: boolean) {
        this.hoverEnabled = enabled
        if (!enabled) {
            this.pendingHoverEvent = null
            if (this.hoverTimerId !== null) {
                clearTimeout(this.hoverTimerId)
                this.hoverTimerId = null
            }
            if (this.hoveredObject) {
                this.hoveredObject = null
                this.hoveredInstanceId = undefined
                this.onHover?.(null, null)
            }
        }
    }

    /** 当前是否可交互（点击与悬停均启用）；统计占满中央区时关闭并暂停拾取。 */
    isInteractive() {
        return this.enabled && this.hoverEnabled
    }

    /** 透视/正交切换后更新射线相机，拾取/悬停与透视保持一致。 */
    setCamera(camera: THREE.Camera) {
        this.camera = camera
    }

    // 设置用于拾取的对象根节点白名单。
    setPickTargets(targets: THREE.Object3D[]) {
        this.pickTargets = targets
    }

    // 解绑事件监听。
    dispose() {
        this.pendingHoverEvent = null
        if (this.hoverTimerId !== null) {
            clearTimeout(this.hoverTimerId)
            this.hoverTimerId = null
        }
        this.domElement.removeEventListener('click', this._onClick)
        this.domElement.removeEventListener('mousemove', this._onMouseMove)
        this.domElement.removeEventListener('mouseleave', this._onMouseLeave)
    }
}
