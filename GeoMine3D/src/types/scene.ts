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

export interface MeasurementRecord {
  id: string
  distance: number
  start: { x: number; y: number; z: number }
  end: { x: number; y: number; z: number }
}
