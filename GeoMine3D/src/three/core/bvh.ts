import * as THREE from 'three'
import {
    acceleratedRaycast,
    computeBoundsTree,
    disposeBoundsTree,
} from 'three-mesh-bvh'

/**
 * BVH 拾取加速（F2）
 *
 * 为什么需要：本工程合并地层 GLB 约 740k 三角形，井巷再叠 330k，
 * three.js 默认的射线拾取要逐三角形测试。低端机上点一下/悬停一次就要几十上百毫秒。
 * 这里给每个可拾取网格建一棵 BVH（Bounding Volume Hierarchy），
 * 射线先在包围盒树里剪枝，只对真正可能相交的叶子三角形做精确求交。
 *
 * 改造边界：场景/相机/控制器/模型加载/图层/拾取流程全部复用既有引擎；
 * 本文件只负责“把 three-mesh-bvh 装进 three.js 原型 + 建树/释放/refit”，
 * 拾取语义（命中对象、命中点、测距读数）保持与改造前一致。
 *
 * 一致性：
 * - `acceleratedRaycast` 在几何没有 boundsTree 时会自动回退到 three.js 原生实现；
 * - `firstHitOnly` 只是让每个网格提前结束“找全部交点”，仍返回最近交点；
 * - `intersectObjects` 依旧按距离全局排序，因此“最近的可选对象”不变。
 */

let installed = false

/**
 * 把 three-mesh-bvh 的扩展函数挂到 three.js 原型上（幂等）。
 * 只替换 Mesh.prototype.raycast；InstancedMesh（钻孔柱体）有自己的 raycast，
 * 不走这里，保持原生行为。
 */
export function installBvhExtensions() {
    if (installed) return
    THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
    THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree
    THREE.Mesh.prototype.raycast = acceleratedRaycast
    installed = true
}

/**
 * 拾取专用射线器：开启 firstHitOnly。
 * 对 BVH 网格只取射线方向的第一个交点；对没有 BVH 的网格等价于原生行为。
 */
export class PickRaycaster extends THREE.Raycaster {
    firstHitOnly = true
}

export interface BvhBuildStats {
    /** 本次实际建树的网格数 */
    meshCount: number
    /** 本次建树覆盖的三角形数 */
    triangleCount: number
    /** 建树耗时（毫秒），用于评估加载期一次性成本 */
    buildMs: number
}

/** 记录每个几何体建树时的三角形数，释放时用于扣减全局计数 */
const bvhTriangles = new WeakMap<THREE.BufferGeometry, number>()
let liveBvhCount = 0
let liveBvhTriangleCount = 0

/**
 * 为对象树里的每个普通 Mesh 建 BVH。
 *
 * 跳过：非 Mesh、InstancedMesh（共享几何 + 自己的 raycast，BVH 用不上）、
 * 没有 position 的几何、已经建过树的几何。
 * 返回本次建树统计，便于在加载日志/性能面板里看到真实成本。
 */
export function buildBvhForObject(root: THREE.Object3D): BvhBuildStats {
    installBvhExtensions()

    const stats: BvhBuildStats = { meshCount: 0, triangleCount: 0, buildMs: 0 }
    const start = performance.now()

    root.traverse((child) => {
        const mesh = child as THREE.Mesh
        if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return

        const geometry = mesh.geometry as THREE.BufferGeometry | undefined
        if (!geometry || geometry.boundsTree) return
        if (!geometry.getAttribute('position')) return

        geometry.computeBoundsTree()
        const index = geometry.getIndex()
        const triangles = index
            ? index.count / 3
            : geometry.getAttribute('position').count / 3

        bvhTriangles.set(geometry, triangles)
        liveBvhCount += 1
        liveBvhTriangleCount += triangles
        stats.meshCount += 1
        stats.triangleCount += triangles
    })

    stats.buildMs = performance.now() - start
    return stats
}

/**
 * 释放单个几何体的 BVH。ResourceTracker 在销毁几何前调用，
 * 保证切换项目/卸载模型后 BVH 不随几何体泄漏。
 */
export function disposeBvhForGeometry(geometry: THREE.BufferGeometry) {
    if (!geometry.boundsTree) return
    const triangles = bvhTriangles.get(geometry) ?? 0
    bvhTriangles.delete(geometry)
    geometry.disposeBoundsTree()
    liveBvhCount = Math.max(0, liveBvhCount - 1)
    liveBvhTriangleCount = Math.max(0, liveBvhTriangleCount - triangles)
}

/**
 * 顶点位置被原地修改后（目前只有沉陷位移场会这样做），
 * 用 refit 更新树节点的包围盒，避免 BVH 与几何脱节导致漏拾取。
 * 注意：refit 不会改变三角形拓扑，比重新建树便宜得多。
 */
export function refitBvhForGeometry(geometry: THREE.BufferGeometry) {
    geometry.boundsTree?.refit()
}

/** 当前进程内仍然存活的 BVH 概况，供远程控制桥/实测脚本核对释放是否彻底 */
export function getBvhStats() {
    return {
        liveGeometries: liveBvhCount,
        liveTriangles: liveBvhTriangleCount,
    }
}
