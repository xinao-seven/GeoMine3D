/**
 * 剖面分析 DTO 类型 —— 与 Java 后端契约 BREAKDOWN.md §2.3 (SectionResult) 对齐。
 *
 * 关键约定（已确认决策）：
 * - 环坐标以 `vertices` 为前端几何唯一来源；夹具另带 `verticesRounded`
 *   （两位小数论文核验口径），Java 接口目前只返回一份两位小数顶点，
 *   因此 `verticesRounded` 设为可选，消费方不得依赖它；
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
    /**
     * 环顶点（几何重建一律用这份）。夹具为 GLB 求交后的全精度值；
     * Java 接口当前输出两位小数（后端 SectionGeometry 的论文口径舍入）。
     */
    vertices: number[][]
    /** 两位小数展示/论文核验口径（夹具提供；Java 接口暂不返回） */
    verticesRounded?: number[][]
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
 * 附带说明：夹具是 Java 剖面端点上线前的 B—B′ 论文口径开发夹具
 * （12-04 交付包，8 对象 / 27 环），不按 14 层细化包重新生成。
 * java 模式下 api/section.ts 会用 Java 版本 originM 填 originRestore，
 * 作为 /workspace/local 无项目上下文时的定位回退。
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

/** 走廊孔层段（BREAKDOWN §2.3 CorridorResult；剖面响应里的 corridor 字段） */
export interface SectionCorridorSegment {
    segmentId: string
    sequenceNo: number
    layerName: string
    topDepthM: number
    bottomDepthM: number
    thicknessM: number
    topElevationM: number
    bottomElevationM: number
    colorHex?: string
    sourceRef: string
}

/** 走廊孔：sM 为沿 A→B 里程，offsetM 按左法向带符号（左正右负） */
export interface SectionCorridorHole {
    boreholeId: string
    code: string
    name?: string
    sourceRef: string
    collar: { x: number; y: number; z: number }
    totalDepthM: number
    projected: SectionPoint2
    sM: number
    offsetM: number
    segments: SectionCorridorSegment[]
}

/** 剖面响应内联的走廊结果（G3 取证用；三维/二维填充不消费） */
export interface SectionCorridor {
    modelVersionId: string
    crsKey: string
    algorithmVersion: string
    a: SectionPoint2
    b: SectionPoint2
    lengthM: number
    corridorHalfWidthM: number
    holeCount: number
    segmentCount: number
    holes: SectionCorridorHole[]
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
    /** 同一请求内联的走廊投影结果（Java 响应；G3 取证用） */
    corridor?: SectionCorridor
    provenance?: SectionProvenance
}
