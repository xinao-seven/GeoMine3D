/**
 * 图 5-5 论文测距的固定取证点（U03 / P6）。
 *
 * 来源：`docs/java-backend/FIG5_MEASURE_VIRTUAL_BOREHOLE.md` §2.2 的真实 CDP 点击结果
 * （P1/P2 工程坐标）。论文截图模式要求“同一图号重复导出得到同一构图与同一组数字”，
 * 因此这里把首次取证的两点固定下来；距离由两点工程坐标实时计算，不写死结论。
 *
 * 口径：工程距离 = 项目 CRS 三维欧氏距离（式 5-2），竖向显示倍率不进入计算；
 * 本组取证点复算结果约 8242.045 m（20× 显示距离约 8247.702 m，仅用于说明）。
 */
export interface MeasurementPoint {
    x: number
    y: number
    z: number
}

export const FIG55_POINTS: { p1: MeasurementPoint; p2: MeasurementPoint } = {
    p1: { x: 37422090.05, y: 4304909.24, z: 1203.95 },
    p2: { x: 37428985.95, y: 4300395.08, z: 1219.24 },
}

export const FIG55_SOURCE = 'docs/java-backend/FIG5_MEASURE_VIRTUAL_BOREHOLE.md §2.2 固定取证点'

/** 工程距离：项目 CRS 三维欧氏距离，显示倍率不进入计算（式 5-2 口径） */
export function engineeringDistance(p1: MeasurementPoint, p2: MeasurementPoint): number {
    return Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z)
}

/** 显示距离：竖向按 displayZScale 放大后的场景距离，仅用于说明 */
export function displayDistance(p1: MeasurementPoint, p2: MeasurementPoint, zScale: number): number {
    return Math.hypot(p2.x - p1.x, p2.y - p1.y, (p2.z - p1.z) * zScale)
}

/**
 * 工程坐标 → 三维世界坐标（与 coordinateTransform.engineeringToWorld 一致）。
 * 用于把 P1/P2 画在导出的三维图上。
 */
export function engineeringToScene(
    point: MeasurementPoint,
    origin: { x: number; y: number; z: number },
    zScale: number,
): [number, number, number] {
    return [point.x - origin.x, (point.z - origin.z) * zScale, -(point.y - origin.y)]
}

/** 图 5-5 取证读数统一出口（界面 / provenance / 验收脚本同一口径）。 */
export function buildMeasureEvidence(zScale: number) {
    const distanceM = engineeringDistance(FIG55_POINTS.p1, FIG55_POINTS.p2)
    const displayDistanceM = displayDistance(FIG55_POINTS.p1, FIG55_POINTS.p2, zScale)
    return {
        p1: { ...FIG55_POINTS.p1 },
        p2: { ...FIG55_POINTS.p2 },
        distanceM,
        displayDistanceM,
        distanceText: `${distanceM.toFixed(3)} m`,
        method: 'engineeringDistance(p1, p2) = sqrt((x2-x1)^2+(y2-y1)^2+(z2-z1)^2)',
        unit: 'm',
        displayZScale: zScale,
        source: FIG55_SOURCE,
        note: 'displayDistanceM 仅作 20× 显示对照，不进入工程距离与图注标注',
    }
}
