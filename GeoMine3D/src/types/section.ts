/**
 * 剖面分析 DTO 类型 —— 与 Java 后端契约 BREAKDOWN.md §2.3 (SectionResult) 对齐。
 *
 * 关键约定（已确认决策）：
 * - 环坐标同时带全精度 `vertices`（前端几何一律用这份）与两位小数
 *   `verticesRounded`（论文核验口径），两者点数一致；
 * - `areaM2` 为环的正面积（幅值），洞的扣除由 `netSign` 表达；
 * - `depth`/`role`/`parentRingId` 由后端算好：偶数深度为离散外轮廓
 *   (EXTERIOR)，奇数深度为洞 (HOLE)，深度 ≥2 的洞中岛重新计入；
 * - 二维剖面图与三维填充面共用同一份环数据，前端不再重复计算嵌套。
 */

/** 平面坐标（项目 CRS 真实坐标，米） */
export interface SectionPoint2 {
    x: number
    y: number
}

/** 剖切平面：竖直面，anchor = 端点 A，法向单位且 z 分量为 0 */
export interface SectionPlane {
    anchor: SectionPoint2
    normal: { x: number; y: number; z: number }
    /** 后端数值求交时沿法向的 1mm 采样偏移，只影响求交，不影响前端定位 */
    intersectionOffsetM: number
}

export type SectionRingRole = 'EXTERIOR' | 'HOLE'

/** 单个闭合环：有序 [sM(沿线距离), zM(真实标高)] 序列，首尾点重复 */
export interface SectionRing {
    ringId: string
    parentRingId?: string | null
    depth: number
    role: SectionRingRole
    /** 全精度坐标（几何重建一律用这份） */
    vertices: number[][]
    /** 两位小数展示/论文核验口径 */
    verticesRounded: number[][]
    netSign: 1 | -1
    /** 环的正面积（m²） */
    areaM2: number
}

export interface SectionObjectBounds {
    sMinM: number
    sMaxM: number
    zMinM: number
    zMaxM: number
}

/** 剖面对象（按 layerIndex 排序；objectCode 稳定关联资产） */
export interface SectionObject {
    objectCode: string
    layerIndex: number
    name: string
    colorHex: string
    netAreaM2: number
    bounds?: SectionObjectBounds
    rings: SectionRing[]
}

/**
 * 夹具溯源信息（契约外可选字段，后端正式响应可缺省）。
 *
 * 原点基准优先级（业主已确认）：
 * 1. 真实项目一律用项目 coordinateOrigin（BREAKDOWN §3.2.7），
 *    保证填充面与同项目模型/钻孔共用同一坐标系原点；
 * 2. 仅 local 演示（无项目上下文）才退回本字段的 origin_restore。
 *
 * 附带说明：当前夹具是 Java 剖面端点上线前的 B—B′ 论文口径开发夹具
 * （12-04 交付包，8 对象 / 27 环），不按 14 层细化包重新生成。
 */
export interface SectionProvenance {
    note: string
    frozenService?: string
    packageRoot?: string
    originRestore?: {
        x: number
        y: number
        z: number
        displayZScale: number
    }
    generatedUtc?: string
}

/** 剖面求交结果（POST /projects/{p}/analysis/section 的响应体） */
export interface SectionResult {
    modelVersionId: string
    crsKey: string
    algorithmVersion: string
    a: SectionPoint2
    b: SectionPoint2
    lengthM: number
    corridorHalfWidthM: number
    plane: SectionPlane
    objects: SectionObject[]
    objectCount: number
    ringCount: number
    zRangeM: [number, number]
    netAreaM2: number
    skipped: string[]
    provenance?: SectionProvenance
}
