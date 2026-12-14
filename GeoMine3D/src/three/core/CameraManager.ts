import * as THREE from 'three'
import { CAMERA_FOV, CAMERA_NEAR, CAMERA_FAR, CAMERA_INITIAL_POSITION } from '../constants'

export type ProjectionMode = 'perspective' | 'orthographic'
export type ActiveCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera

/**
 * 相机管理（P5-3b：透视 / 正交双向切换）。
 *
 * 同时持有透视与正交相机，`camera` getter 返回当前生效者；切换时保持
 * 位置方向、目标点与目标平面的可视范围一致：
 * - 透视 → 正交：orthoHalfHeight = distance * tan(fov/2) / perspective.zoom；
 * - 正交 → 透视：distance = (orthoHalfHeight / ortho.zoom) / tan(fov/2)。
 * 注意：SceneCanvas 在切换后需要把新相机同步给拾取/测距/标注/包围盒/LOD/
 * 视图立方体与 OrbitControls（见 setCamera 系列方法）。
 */
export class CameraManager {
    readonly perspective: THREE.PerspectiveCamera
    readonly orthographic: THREE.OrthographicCamera
    private projection: ProjectionMode = 'perspective'
    private aspect: number
    /** 正交相机在 zoom=1 时的半高（世界单位）。 */
    private orthoHalfHeight = 1000
    private animationFrame: number | null = null
    private animationToken = 0
    private pendingViewDone: ((cancelled: boolean) => void) | null = null

    constructor(aspect: number) {
        this.aspect = Math.max(aspect, 1e-6)
        this.perspective = new THREE.PerspectiveCamera(CAMERA_FOV, this.aspect, CAMERA_NEAR, CAMERA_FAR)
        this.orthographic = new THREE.OrthographicCamera(
            -this.orthoHalfHeight * this.aspect,
            this.orthoHalfHeight * this.aspect,
            this.orthoHalfHeight,
            -this.orthoHalfHeight,
            CAMERA_NEAR,
            CAMERA_FAR,
        )
        this.resetPosition()
    }

    /** 当前生效相机（透视或正交）。 */
    get camera(): ActiveCamera {
        return this.projection === 'orthographic' ? this.orthographic : this.perspective
    }

    get mode(): ProjectionMode {
        return this.projection
    }

    get isOrthographic(): boolean {
        return this.projection === 'orthographic'
    }

    /** 透视基准 FOV（正交下的比例尺/取景仍以该 FOV 作为等效视角）。 */
    get fov(): number {
        return this.perspective.fov
    }

    // 重置相机到项目预设初始位置。
    resetPosition() {
        const { x, y, z } = CAMERA_INITIAL_POSITION
        // 初始位姿采用俯视全场，便于进入页面后快速建立空间方位感
        this.perspective.position.set(x, y, z)
        this.perspective.lookAt(0, 0, 0)
        this.orthographic.position.copy(this.perspective.position)
        this.orthographic.quaternion.copy(this.perspective.quaternion)
        this.orthographic.up.copy(this.perspective.up)
    }

    private applyOrthoFrustum() {
        const halfW = this.orthoHalfHeight * this.aspect
        this.orthographic.left = -halfW
        this.orthographic.right = halfW
        this.orthographic.top = this.orthoHalfHeight
        this.orthographic.bottom = -this.orthoHalfHeight
        this.orthographic.updateProjectionMatrix()
    }

    /** 根据取景距离设置正交半高（适配/重置视角时保持与透视取景一致）。 */
    setOrthoFromFitDistance(fitDistance: number) {
        const fov = THREE.MathUtils.degToRad(this.perspective.fov)
        this.orthoHalfHeight = Math.max(1e-3, fitDistance * Math.tan(fov / 2))
        this.applyOrthoFrustum()
    }

    /** 根据画布尺寸更新相机宽高比 / 正交视锥。 */
    updateAspect(width: number, height: number) {
        this.aspect = Math.max(width / Math.max(height, 1), 1e-6)
        this.perspective.aspect = this.aspect
        this.perspective.updateProjectionMatrix()
        this.applyOrthoFrustum()
    }

    /**
     * 切换投影模式，返回是否发生切换。
     * 目标点由调用方（OrbitControls.target）传入，切换后位置方向与目标平面可视范围连续。
     */
    setProjection(mode: ProjectionMode, target: THREE.Vector3): boolean {
        if (mode === this.projection) return false
        const fov = THREE.MathUtils.degToRad(this.perspective.fov)
        const dir = this.camera.position.clone().sub(target)
        const distance = dir.length()
        if (distance < 1e-6) dir.set(0, 0, 1)
        else dir.normalize()

        if (mode === 'orthographic') {
            const p = this.perspective
            const o = this.orthographic
            const halfHeight = distance * Math.tan(fov / 2) / (p.zoom || 1)
            o.position.copy(p.position)
            o.quaternion.copy(p.quaternion)
            o.up.copy(p.up)
            o.near = p.near
            o.far = p.far
            o.zoom = 1
            this.orthoHalfHeight = Math.max(1e-3, halfHeight)
            this.applyOrthoFrustum()
            o.updateProjectionMatrix()
            o.updateMatrixWorld(true)
            this.projection = 'orthographic'
        } else {
            const p = this.perspective
            const o = this.orthographic
            const halfHeight = this.orthoHalfHeight / (o.zoom || 1)
            const nextDistance = Math.max(halfHeight / Math.tan(fov / 2), 0.1)
            p.up.copy(o.up)
            p.position.copy(target).addScaledVector(dir, nextDistance)
            p.near = o.near
            p.far = o.far
            p.zoom = 1
            p.aspect = this.aspect
            p.lookAt(target)
            p.updateProjectionMatrix()
            p.updateMatrixWorld(true)
            this.projection = 'perspective'
        }
        return true
    }

    /** 透视/正交通用的当前每次投影高度（比例尺与标注换算用）。 */
    getVisibleHeightAt(depth: number): number {
        if (this.isOrthographic) {
            return (this.orthographic.top - this.orthographic.bottom) / (this.orthographic.zoom || 1)
        }
        const fov = THREE.MathUtils.degToRad(this.perspective.fov)
        return 2 * Math.max(depth, 1e-3) * Math.tan(fov / 2) / (this.perspective.zoom || 1)
    }

    // 相机飞行到目标点附近并保持朝向目标。
    flyTo(target: THREE.Vector3, distance = 2000) {
        // 沿当前“相机->目标”反方向回退固定距离，保证飞行后仍朝向目标
        this.cancelAnimation()
        const dir = this.camera.position.clone().sub(target).normalize()
        this.camera.position.copy(target.clone().add(dir.multiplyScalar(distance)))
        this.camera.lookAt(target)
    }

    // 基于包围盒计算“完整看见目标”所需相机参数（透视/正交共用等效 FOV）。
    fitToBox(box: THREE.Box3) {
        if (box.isEmpty()) return null

        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const maxDim = Math.max(size.x, size.y, size.z)
        const fov = THREE.MathUtils.degToRad(this.perspective.fov)
        // 根据视锥几何关系估算“看全包围盒”所需距离，并给 2 倍余量
        const fitDistance = Math.max(Math.abs(maxDim / 2 / Math.tan(fov / 2)) * 2.0, 300)

        // 斜向观察比纯正上方/正前方更容易看出体积关系
        const offset = new THREE.Vector3(0.7, 0.7, 0.7).normalize().multiplyScalar(fitDistance)
        const position = center.clone().add(offset)

        // near/far 跟随目标尺度调整，兼顾精度与可见范围
        const near = Math.max(fitDistance / 100, 0.1)
        const far = Math.max(fitDistance * 10, near + 1000)

        return { center, size, maxDim, fitDistance, position, near, far }
    }

    /** 取消尚未结束的相机动画（视图切换/取景时避免互相抢占）。 */
    cancelAnimation() {
        this.animationToken += 1
        if (this.animationFrame !== null) {
            cancelAnimationFrame(this.animationFrame)
            this.animationFrame = null
        }
        const done = this.pendingViewDone
        this.pendingViewDone = null
        if (done) done(true)
    }

    // 执行平滑相机动画，并在每帧回调当前观察点。
    animateTo(
        targetPosition: THREE.Vector3,
        targetLookAt: THREE.Vector3,
        startLookAt: THREE.Vector3,
        onFrame: (lookAt: THREE.Vector3) => void,
        duration = 900
    ) {
        this.cancelAnimation()
        const token = ++this.animationToken
        const startPos = this.camera.position.clone()
        const startTime = performance.now()

        const frame = (now: number) => {
            if (token !== this.animationToken) return
            const t = Math.min((now - startTime) / duration, 1)
            // easeInOutQuad: 起停平滑，避免机械匀速的突兀感
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2

            this.camera.position.lerpVectors(startPos, targetPosition, eased)
            const lookAt = new THREE.Vector3().lerpVectors(startLookAt, targetLookAt, eased)
            this.camera.lookAt(lookAt)
            onFrame(lookAt)

            if (t < 1) {
                this.animationFrame = requestAnimationFrame(frame)
            } else {
                this.animationFrame = null
            }
        }

        this.animationFrame = requestAnimationFrame(frame)
    }

    /**
     * 预设视图过渡：位置插值 + 四元数球面插值（可跨 top/bottom 的 up 翻转）。
     * 完成后把 camera.up 恢复为新 up 并回调；被新的动画打断时回调 cancelled=true。
     */
    animateViewTo(
        targetPosition: THREE.Vector3,
        target: THREE.Vector3,
        up: THREE.Vector3,
        duration: number,
        onDone?: (cancelled: boolean) => void,
    ) {
        this.cancelAnimation()
        const token = ++this.animationToken
        const camera = this.camera
        const startPos = camera.position.clone()
        const startQuat = camera.quaternion.clone()
        const probe = camera.clone()
        probe.position.copy(targetPosition)
        probe.up.copy(up)
        probe.lookAt(target)
        const endQuat = probe.quaternion.clone()
        if (duration <= 0) {
            camera.position.copy(targetPosition)
            camera.up.copy(up)
            camera.quaternion.copy(endQuat)
            camera.updateMatrixWorld(true)
            onDone?.(false)
            return
        }
        this.pendingViewDone = onDone ?? null
        const startTime = performance.now()
        const frame = (now: number) => {
            if (token !== this.animationToken) return
            const t = Math.min((now - startTime) / duration, 1)
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
            camera.position.lerpVectors(startPos, targetPosition, eased)
            camera.quaternion.slerpQuaternions(startQuat, endQuat, eased)
            camera.updateMatrixWorld(true)
            if (t < 1) {
                this.animationFrame = requestAnimationFrame(frame)
            } else {
                this.animationFrame = null
                camera.position.copy(targetPosition)
                camera.up.copy(up)
                camera.quaternion.copy(endQuat)
                camera.updateMatrixWorld(true)
                const done = this.pendingViewDone
                this.pendingViewDone = null
                done?.(false)
            }
        }
        this.animationFrame = requestAnimationFrame(frame)
    }
}
