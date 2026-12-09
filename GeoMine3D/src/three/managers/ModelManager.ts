import * as THREE from 'three'
import type { SceneManager } from '../core/SceneManager'
import { ResourceTracker } from '../core/ResourceTracker'
import { buildBvhForObject } from '../core/bvh'
import type { BvhBuildStats } from '../core/bvh'

export interface ManagedModel {
    id: string
    name: string
    type: string
    object: THREE.Object3D
    /** 注册时建 BVH 的统计（F2 拾取加速） */
    bvh?: BvhBuildStats
}

export class ModelManager {
    private models = new Map<string, ManagedModel>()
    private sceneManager: SceneManager
    private resources = new ResourceTracker()

    constructor(sceneManager: SceneManager) {
        this.sceneManager = sceneManager
    }

    // 注册模型并加入场景。
    addModel(model: ManagedModel) {
        if (this.models.has(model.id)) this.removeModel(model.id)
        // 加载完成即建 BVH：拾取时不再逐三角形扫描。建树是同步的一次性成本，
        // 发生在“模型加载中”遮罩期间；没有 position 的辅助对象会被自动跳过。
        model.bvh = buildBvhForObject(model.object)
        this.models.set(model.id, model)
        this.resources.trackObject(model.object)
        this.sceneManager.addObject(model.object)
    }

    // 按 id 移除模型并从场景解绑。
    removeModel(id: string) {
        const model = this.models.get(id)
        if (model) {
            this.sceneManager.removeObject(model.object)
            this.resources.releaseObject(model.object)
            this.models.delete(id)
        }
    }

    // 查询单个模型。
    getModel(id: string): ManagedModel | undefined {
        return this.models.get(id)
    }

    // 获取当前全部已管理模型。
    getAllModels(): ManagedModel[] {
        return Array.from(this.models.values())
    }

    // 按类型筛选模型。
    getModelsByType(type: string): ManagedModel[] {
        return Array.from(this.models.values()).filter(m => m.type === type)
    }

    // 清空全部模型并释放场景引用。
    clear() {
        for (const model of this.models.values()) {
            this.sceneManager.removeObject(model.object)
            this.resources.releaseObject(model.object)
        }
        this.models.clear()
        this.resources.disposeAll()
    }
}
