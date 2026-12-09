import * as THREE from 'three'

// 原始地质坐标系: x右, y向屏幕内, z向上
// Three.js坐标系:   x右, y向上,   z向屏幕外
// 统一映射: (x, y, z) -> (x, z, -y)
export const GEO_ROOT_ROTATION_X = -Math.PI / 2

export interface RawGeoPoint {
	x: number
	y: number
	z: number
}

// 将原始地学坐标映射到 Three.js 显示坐标。
export function mapRawGeoToThreeDisplay(point: RawGeoPoint): THREE.Vector3 {
	return new THREE.Vector3(point.x, point.z, -point.y)
}

/** 工程坐标（项目 CRS 真实米制，z 为真实标高） */
export interface EngineeringPoint3 {
	x: number
	y: number
	z: number
}

/** 工程原点与当前生效的竖向显示倍率（书签相机位姿换算用） */
export interface DisplayOrigin {
	x: number
	y: number
	z: number
	/** 当前生效的竖向倍数（sceneStore.verticalScale，不是 catalog 基准 20） */
	verticalScale: number
}

/**
 * 工程坐标 → Three.js 世界坐标（相机/bookmark 用）。
 *
 * 场景的坐标链路是：工程坐标减去原点 → 局部坐标 → geoRoot 旋转(-90°)。
 * 竖向显示倍率 m 作用在局部 z 上（模型自带 vertical_scale 与 geoRoot 倍率相乘后
 * 恰好等于当前生效倍数，见 SceneManager.setVerticalScaleMultiplier 注释）。
 *
 * 因此这里只做纯解析换算，不依赖矩阵，免受 Vue watcher 异步刷新影响：
 * - 旋转开：世界 = (dx, dz·m, -dy)
 * - 旋转关：世界 = (dx, dy, dz·m)
 */
export function engineeringToWorld(
	point: EngineeringPoint3,
	origin: DisplayOrigin,
	rotationXEnabled: boolean,
): THREE.Vector3 {
	const dx = point.x - origin.x
	const dy = point.y - origin.y
	const dz = (point.z - origin.z) * origin.verticalScale
	return rotationXEnabled
		? new THREE.Vector3(dx, dz, -dy)
		: new THREE.Vector3(dx, dy, dz)
}

/** Three.js 世界坐标 → 工程坐标（engineeringToWorld 的逆变换） */
export function worldToEngineering(
	point: THREE.Vector3,
	origin: DisplayOrigin,
	rotationXEnabled: boolean,
): EngineeringPoint3 {
	const m = origin.verticalScale || 1
	const dx = point.x
	const dy = rotationXEnabled ? -point.z : point.y
	const dz = rotationXEnabled ? point.y : point.z
	return {
		x: dx + origin.x,
		y: dy + origin.y,
		z: dz / m + origin.z,
	}
}

/** 工程方向向量 → 世界方向（相机 up 用；竖向倍率只缩放竖向分量后重新归一） */
export function engineeringDirectionToWorld(
	direction: { x: number; y: number; z: number },
	verticalScale: number,
	rotationXEnabled: boolean,
): THREE.Vector3 {
	const dz = direction.z * verticalScale
	const world = rotationXEnabled
		? new THREE.Vector3(direction.x, dz, -direction.y)
		: new THREE.Vector3(direction.x, direction.y, dz)
	return world.lengthSq() > 1e-12 ? world.normalize() : new THREE.Vector3(0, 1, 0)
}

/** 世界方向向量 → 工程方向（worldToEngineering 的方向版） */
export function worldDirectionToEngineering(
	direction: THREE.Vector3,
	verticalScale: number,
	rotationXEnabled: boolean,
): { x: number; y: number; z: number } {
	const m = verticalScale || 1
	const dx = direction.x
	const dy = rotationXEnabled ? -direction.z : direction.y
	const dz = rotationXEnabled ? direction.y : direction.z
	const v = { x: dx, y: dy, z: dz / m }
	const length = Math.hypot(v.x, v.y, v.z) || 1
	return { x: v.x / length, y: v.y / length, z: v.z / length }
}
