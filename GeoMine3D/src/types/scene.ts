export type SceneObjectType = 'stratum' | 'borehole' | 'workingface' | 'roadway' | 'section-fill'

export interface SceneObject {
  id: string
  name: string
  type: SceneObjectType
  data?: Record<string, unknown>
}

export interface LayerState {
  stratum: boolean
  borehole: boolean
  workingface: boolean
  roadway: boolean
}

export interface StratumLayerControl {
  key: string
  modelId: string
  modelName: string
  layerName: string
  visible: boolean
  opacity: number
  color: string
}

export interface ToolState {
  clipEnabled: boolean
  clipHeight: number
  clipAxis: 'x' | 'y' | 'z'
  clipKeepLower: boolean
  measureEnabled: boolean
  annotationEnabled: boolean
  explodeGap: number
}

/** 工程坐标点（项目 CRS 真实米制，z 为真实标高，不含 20× 显示倍率） */
export interface EngineeringPoint {
  x: number
  y: number
  z: number
}

/** 测距读数的坐标基准来源：项目原点 / Java 版本原点 / 夹具原点 */
export type MeasurementBasisSource = 'project' | 'java' | 'fixture'

export interface MeasurementRecord {
  id: string
  /**
   * 测距结果（m）。有工程坐标基准时为工程距离（式 5-2 口径），
   * 缺少原点时退回 Three.js 场景显示距离，语义由 basisSource 标明。
   */
  distance: number
  /** Three.js 场景显示距离（含 20× 竖向夸张，仅供对照） */
  sceneDistance?: number
  start: { x: number; y: number; z: number }
  end: { x: number; y: number; z: number }
  /** 端点工程坐标（有基准时填写；反算见 coordinateTransform.worldToEngineering） */
  startEngineering?: EngineeringPoint
  endEngineering?: EngineeringPoint
  /** 工程距离（m，式 5-2 口径；无基准时缺省） */
  engineeringDistance?: number
  /** 本次读数采用的坐标基准；null/缺省表示只有场景局部坐标 */
  basisSource?: MeasurementBasisSource | null
}

/** 标注记录镜像（来自 AnnotationTool，或持久化恢复），坐标为场景世界坐标 */
export interface AnnotationRecord {
  id: string
  text: string
  position: { x: number; y: number; z: number }
  createdAt: number
  /** 持久化到服务端后的记录 id（本地模式为 null） */
  serverId?: string | null
}
