export interface BoreholeLayer {
  layerName: string
  /** catalog 单元编码（L01/L02/U04F1…），用于图例与悬停显示单元归属 */
  unitCode?: string
  topDepth: number
  bottomDepth: number
  thickness: number
  /** 分层显示色（来自后端 catalog 配色） */
  color: string
}

export interface BoreholeLocation {
  x: number  // 原始 X（东向）
  y: number  // 原始 Y（北向）
  z: number  // 原始 Z（孔口高程）
}

export interface BoreholeItem {
  id: string
  name: string
  totalDepth: number
  layerCount: number
  location?: BoreholeLocation
  /**
   * 该孔 XY 处正式 GLB 顶面高程（仅三维显示基准）。
   * 与孔口高程分开：孔口/层段仍是实测值，柱体顶端贴到模型地表。
   */
  surfaceZ?: number
  /** 分层数据（BoreholeDetail 必填；列表项可能为 undefined） */
  layers?: BoreholeLayer[]
}

export interface BoreholeDetail extends BoreholeItem {
  layers: BoreholeLayer[]
}
