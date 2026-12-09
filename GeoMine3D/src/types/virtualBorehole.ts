/**
 * 虚拟钻孔 DTO 类型 —— 与 Java 后端 `POST /api/v1/projects/{p}/analysis/virtual-borehole`
 * 的响应契约（BREAKDOWN §2.3 VirtualBoreholeResult、backend-java/README §6.9）对齐。
 *
 * 口径说明：
 * - `point` 使用项目 CRS 真实坐标，默认取当前剖面线中点；
 * - `neighbors` 为距离升序的最近邻孔（上限 `maxNeighbors`，12-04 包为 8）；
 * - `layers` 的深度为相对孔口深度（m），IDW power=2，逐层保留 `sources` 供追溯；
 * - 煤3-1 顶/底/厚在论文中固定写 104.80 / 108.04 / 3.23 m（两位小数）。
 */

/** 取样点（工程平面坐标，米） */
export interface VirtualBoreholePoint {
    x: number
    y: number
}

/** 最近邻孔：距离与原始钻孔来源 */
export interface VirtualBoreholeNeighbor {
    boreholeId: string
    code: string
    distanceM: number
    sourceRef: string
}

/** 层段来源：孔 + 层段记录，可回溯到原始 SQLite 行 */
export interface VirtualBoreholeLayerSource {
    boreholeId: string
    segmentId: string
    sourceRef: string
}

/** 虚拟孔插值层段 */
export interface VirtualBoreholeLayer {
    layerName: string
    topDepthM: number
    bottomDepthM: number
    thicknessM: number
    colorHex: string
    /** 参与插值的样本数 */
    sampleCount: number
    /** 实际贡献的邻孔数 */
    contributingNeighborCount: number
    /** 逐段来源追溯（一段可能来自同一口孔的不同层段） */
    sources: VirtualBoreholeLayerSource[]
}

/** 虚拟孔响应 */
export interface VirtualBoreholeResult {
    modelVersionId: string
    crsKey: string
    algorithmVersion: string
    point: VirtualBoreholePoint
    maxNeighbors: number
    /** IDW 幂次（12-04 包为 2） */
    power: number
    usedNeighbors: number
    nearestDistanceM: number
    neighbors: VirtualBoreholeNeighbor[]
    layers: VirtualBoreholeLayer[]
}
