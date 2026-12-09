export interface ModelBbox {
  min: [number, number, number]
  max: [number, number, number]
}

export type ModelType = 'stratum' | 'borehole' | 'workingface' | 'roadway'

/**
 * java 模式下模型不从静态目录取 GLB，而是凭 Java 资产接口流式下载。
 * 放在 ModelItem 上，SceneCanvas 据此选择 fetch + parse 的加载路径。
 */
export interface JavaAssetRef {
  assetId: string
  versionId: string
  variant: 'render' | 'shell' | 'vtu'
}

export interface ModelItem {
  id: string
  name: string
  type: ModelType
  version: string
  format: string
  description: string
  fileName: string
  fileUrl: string
  bbox?: ModelBbox
  metadata?: Record<string, any>
  /** 非空时表示从 Java 资产接口加载（fixture/Python 项目路径保持 undefined） */
  javaAsset?: JavaAssetRef
}

export type ModelDetail = ModelItem

export interface ModelResource {
  id: string
  name: string
  fileUrl: string
  format: string
  bbox?: ModelBbox
}
