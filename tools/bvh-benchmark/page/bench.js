/**
 * F2 · three-mesh-bvh 拾取加速实测页面
 *
 * 设计原则（保证简历数字可复跑、可解释）：
 * 1. 场景固定：加载交付包里的真实 GLB（合并地层 + 巷道 + 工作面），
 *    材质/双面设置/竖向 20× 缩放与前端加载器一致；地层还按前端逻辑
 *    生成 EdgesGeometry 线框（不可见但仍在场景树里，射线会遍历到）。
 * 2. 拾取点固定：一次生成 272 个点（均匀表面点 + 热点 + 屏幕网格），
 *    两种模式用完全相同的 NDC 坐标。
 * 3. 对比公平：同一份几何上，先测“原生逐三角形 raycast”，再建 BVH，
 *    随后交替测“BVH + firstHitOnly”；所有点都做多轮取分位数。
 * 4. 同时验证语义：逐点比较命中对象、faceIndex、命中点、工程坐标、
 *    测距距离，改造前后必须一致。
 *
 * 结果写到 window.__benchResult；状态写到 window.__benchStatus。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
    acceleratedRaycast,
    computeBoundsTree,
    disposeBoundsTree,
    estimateMemoryInBytes,
} from 'three-mesh-bvh'

const CANVAS_W = 1280
const CANVAS_H = 720
const Z_SCALE = 20
const searchParams = new URLSearchParams(location.search)
const QUICK = searchParams.has('quick')
const ROUNDS = Number(searchParams.get('rounds')) || (QUICK ? 1 : 3)
const FPS_DURATION_MS = QUICK ? 1500 : 4000
const DISPOSE_CYCLES = QUICK ? 1 : 3

const MODEL_SPECS = [
    { key: 'combined', url: '/static/models/web_package/model_combined.glb', kind: 'stratum', label: '合并地层' },
    { key: 'roadways', url: '/static/models/web_package/roadways.glb', kind: 'roadway', label: '巷道' },
    { key: 'working_faces', url: '/static/models/web_package/working_faces.glb', kind: 'workingface', label: '工作面' },
]

// three-mesh-bvh 的扩展安装到几何体原型（与 src/three/core/bvh.ts 一致）
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree

const statusEl = document.getElementById('status')
const logEl = document.getElementById('log')
function status(text) {
    window.__benchStatus = text
    statusEl.textContent = text
    console.log('[bench]', text)
}
function log(text) {
    logEl.textContent += `${text}\n`
    console.log('[bench]', text)
}

// 固定种子，保证每次运行生成同一批拾取点
function mulberry32(seed) {
    let a = seed >>> 0
    return function random() {
        a = (a + 0x6D2B79F5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
const rng = mulberry32(0x5eedb3f2)

function percentile(sorted, p) {
    if (!sorted.length) return null
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return sorted[index]
}
function summarize(values) {
    const sorted = [...values].sort((a, b) => a - b)
    const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
    return {
        count: values.length,
        meanMs: round(mean, 3),
        p50Ms: round(percentile(sorted, 50), 3),
        p95Ms: round(percentile(sorted, 95), 3),
        p99Ms: round(percentile(sorted, 99), 3),
        minMs: round(sorted[0] ?? null, 3),
        maxMs: round(sorted[sorted.length - 1] ?? null, 3),
    }
}
function round(value, digits = 3) {
    if (value === null || value === undefined || Number.isNaN(value)) return null
    const factor = 10 ** digits
    return Math.round(value * factor) / factor
}

// ---------------------------------------------------------------------------
// 1. 场景与模型（尽量复刻 GeoMine3D 的加载结果）
// ---------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
renderer.setPixelRatio(1)
renderer.setSize(CANVAS_W, CANVAS_H)
renderer.info.autoReset = false
document.body.appendChild(renderer.domElement)

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x0d1411)
const geoRoot = new THREE.Group()
geoRoot.name = '__geo_root__'
geoRoot.rotation.x = -Math.PI / 2
scene.add(geoRoot)

scene.add(new THREE.HemisphereLight(0xffffff, 0x223322, 2.2))
const dirLight = new THREE.DirectionalLight(0xffffff, 2.4)
dirLight.position.set(1, 2, 1)
scene.add(dirLight)

const camera = new THREE.PerspectiveCamera(50, CANVAS_W / CANVAS_H, 10, 500000)
const loader = new GLTFLoader()

const loadedGroups = []
const allMeshes = []
let origin = null
let geoRootInverse = new THREE.Matrix4()
let cameraFit = null

async function loadScene() {
    const catalog = await fetch('/static/models/web_package/catalog.json').then((res) => res.json())
    origin = catalog.origin_restore
    const zScale = catalog.origin_restore?.display_recommendation?.z_scale || 20

    const loadStats = []
    for (const spec of MODEL_SPECS) {
        status(`加载 ${spec.label}…`)
        const t0 = performance.now()
        const gltf = await loader.loadAsync(spec.url)
        const group = gltf.scene
        group.name = spec.key
        group.userData.type = spec.kind

        const meshes = []
        let edgeSegments = 0
        group.traverse((child) => {
            if (!child.isMesh) return
            const mesh = child
            // 与 StratumModelLoader / WorkingFaceModelLoader 的材质语义保持一致
            mesh.material = spec.kind === 'stratum'
                ? new THREE.MeshLambertMaterial({ color: 0x9fb8a8, side: THREE.DoubleSide })
                : new THREE.MeshPhongMaterial({ color: 0xf5a623, side: THREE.FrontSide, shininess: 10 })
            mesh.userData.type = spec.kind
            meshes.push(mesh)
            allMeshes.push(mesh)

            if (spec.kind === 'stratum') {
                // 前端确实会给每个地层网格挂一层 EdgesGeometry 线框（默认不可见），
                // Raycaster 不做可见性剪枝，因此它会计入改造前的拾取成本。
                const edgeGeometry = new THREE.EdgesGeometry(mesh.geometry)
                const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.8 })
                const edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial)
                edgeLines.visible = false
                edgeLines.userData.decorativeEdge = true
                mesh.add(edgeLines)
                edgeSegments += edgeGeometry.getAttribute('position').count / 2
            }
        })

        // 交付包 metadata.local_coordinates=true & vertical_scale=20 时加载器的做法
        group.scale.z = zScale
        geoRoot.add(group)

        const triangles = meshes.reduce((sum, mesh) => {
            const index = mesh.geometry.getIndex()
            return sum + (index ? index.count / 3 : mesh.geometry.getAttribute('position').count / 3)
        }, 0)
        loadStats.push({
            key: spec.key,
            label: spec.label,
            meshes: meshes.length,
            triangles,
            edgeSegments,
            loadMs: round(performance.now() - t0, 1),
        })
        loadedGroups.push({ spec, group, meshes })
    }

    geoRoot.updateMatrixWorld(true)
    geoRootInverse.copy(geoRoot.matrixWorld).invert()
    log(`加载完成：${allMeshes.length} 个网格，${loadStats.reduce((s, x) => s + x.triangles, 0)} 三角形`)
    return loadStats
}

function fitCameraToScene() {
    const box = new THREE.Box3().setFromObject(geoRoot)
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z)
    const fov = THREE.MathUtils.degToRad(camera.fov)
    // 与 remoteControl.fitParams 相同的取景公式，distanceFactor 取 1.15
    const distance = Math.max(Math.abs(maxDim / 2 / Math.tan(fov / 2)) * 2.0, 300) * 1.15
    const azimuth = THREE.MathUtils.degToRad(45)
    const elevation = THREE.MathUtils.degToRad(35)
    camera.position.set(
        center.x + distance * Math.cos(elevation) * Math.cos(azimuth),
        center.y + distance * Math.sin(elevation),
        center.z + distance * Math.cos(elevation) * Math.sin(azimuth),
    )
    camera.lookAt(center)
    camera.near = Math.max(1, distance / 1000)
    camera.far = distance * 10
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
    cameraFit = { center, distance, box, maxDim }
    renderer.render(scene, camera)
    return cameraFit
}

// 世界显示坐标 → 工程坐标（式 5-2 的显示端反算）：
// geoRoot 负责 z-up → y-up 旋转，模型组负责 20× 竖向夸张，
// 反算时先逆旋转，再把 z 除回 20，最后加回 catalog 原点。
function worldToEngineering(pointWorld) {
    const local = pointWorld.clone().applyMatrix4(geoRootInverse)
    return {
        x: local.x + origin.x_origin_m,
        y: local.y + origin.y_origin_m,
        z: local.z / Z_SCALE + origin.z_origin_m,
    }
}

// ---------------------------------------------------------------------------
// 2. 固定拾取点：均匀表面点 + 热点 + 屏幕网格
// ---------------------------------------------------------------------------

function meshTriangleCount(mesh) {
    const index = mesh.geometry.getIndex()
    return index ? index.count / 3 : mesh.geometry.getAttribute('position').count / 3
}

function randomPointOnMesh(mesh) {
    const geometry = mesh.geometry
    const position = geometry.getAttribute('position')
    const index = geometry.getIndex()
    const triangleCount = meshTriangleCount(mesh)
    const tri = Math.floor(rng() * triangleCount)
    const ia = index ? index.getX(tri * 3) : tri * 3
    const ib = index ? index.getX(tri * 3 + 1) : tri * 3 + 1
    const ic = index ? index.getX(tri * 3 + 2) : tri * 3 + 2

    let r1 = rng()
    let r2 = rng()
    if (r1 + r2 > 1) {
        r1 = 1 - r1
        r2 = 1 - r2
    }
    const a = new THREE.Vector3().fromBufferAttribute(position, ia)
    const b = new THREE.Vector3().fromBufferAttribute(position, ib)
    const c = new THREE.Vector3().fromBufferAttribute(position, ic)
    return new THREE.Vector3()
        .copy(a)
        .addScaledVector(b.clone().sub(a), r1)
        .addScaledVector(c.clone().sub(a), r2)
        .applyMatrix4(mesh.matrixWorld)
}

function ndcOf(pointWorld) {
    const projected = pointWorld.clone().project(camera)
    if (projected.z < -1 || projected.z > 1) return null
    if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) return null
    return new THREE.Vector2(projected.x, projected.y)
}

function buildPickPoints() {
    const points = []
    const push = (kind, ndc, world) => {
        if (!ndc) return
        points.push({
            kind,
            ndc: [ndc.x, ndc.y],
            pixel: [Math.round((ndc.x + 1) / 2 * CANVAS_W), Math.round((1 - ndc.y) / 2 * CANVAS_H)],
            sourceWorld: world ? world.toArray().map((value) => round(value, 4)) : null,
        })
    }

    const stratum = allMeshes.filter((mesh) => mesh.userData.type === 'stratum')
    const roadways = allMeshes.filter((mesh) => mesh.userData.type === 'roadway')
    const workingFaces = allMeshes.filter((mesh) => mesh.userData.type === 'workingface')
    const coal = stratum[11] || stratum[stratum.length - 1] // L12 煤3-1
    const allWeighted = allMeshes

    // 均匀表面点：按三角形数量加权选网格，保证同一批点覆盖整个模型
    const uniformCount = QUICK ? 60 : 150
    for (let i = 0; i < uniformCount; i += 1) {
        const mesh = allWeighted[Math.floor(rng() * allWeighted.length)]
        const world = randomPointOnMesh(mesh)
        push('uniform', ndcOf(world), world)
    }

    // 热点：巷道 / 工作面 / 煤层附件，模拟用户真正会点的位置
    const hotspotCount = QUICK ? 20 : 60
    for (let i = 0; i < hotspotCount; i += 1) {
        const pool = i % 3 === 0 ? roadways : i % 3 === 1 ? workingFaces : [coal]
        const mesh = pool[Math.floor(rng() * pool.length)]
        const world = randomPointOnMesh(mesh)
        push('hotspot', ndcOf(world), world)
    }

    // 屏幕网格：包含射线打空的情况（BVH 剪枝优势最明显）
    const gridCols = QUICK ? 9 : 12
    const gridRows = QUICK ? 4 : 6
    for (let row = 0; row < gridRows; row += 1) {
        for (let col = 0; col < gridCols; col += 1) {
            const x = -1 + 2 * (col + 0.5) / gridCols
            const y = 1 - 2 * (row + 0.5) / gridRows
            points.push({
                kind: 'grid',
                ndc: [x, y],
                pixel: [Math.round((x + 1) / 2 * CANVAS_W), Math.round((1 - y) / 2 * CANVAS_H)],
                sourceWorld: null,
            })
        }
    }

    const counts = points.reduce((acc, point) => {
        acc[point.kind] = (acc[point.kind] || 0) + 1
        return acc
    }, {})
    log(`拾取点：${points.length} 个（${JSON.stringify(counts)}）`)
    return { points, counts }
}

// ---------------------------------------------------------------------------
// 3. 拾取与语义对比
// ---------------------------------------------------------------------------

const nativeRaycaster = new THREE.Raycaster()
const bvhRaycaster = new THREE.Raycaster()
bvhRaycaster.firstHitOnly = true
const pickRoots = () => loadedGroups.map((item) => item.group)

function setRaycastMode(mode) {
    for (const mesh of allMeshes) {
        mesh.raycast = mode === 'bvh' ? acceleratedRaycast : THREE.Mesh.prototype.raycast
    }
}

// 与 SelectionManager._findBusinessObject 相同的向上回溯逻辑
function findBusinessObject(intersects) {
    for (const hit of intersects) {
        let object = hit.object
        while (object) {
            if (object.userData.type) return object
            object = object.parent
        }
    }
    return null
}

function pickOnce(mode, ndc) {
    const raycaster = mode === 'bvh' ? bvhRaycaster : nativeRaycaster
    const point = new THREE.Vector2(ndc[0], ndc[1])
    raycaster.setFromCamera(point, camera)

    const start = performance.now()
    const intersects = raycaster.intersectObjects(pickRoots(), true)
    const raycastMs = performance.now() - start
    const business = findBusinessObject(intersects)
    const totalMs = performance.now() - start

    const first = intersects[0] || null
    return {
        raycastMs,
        totalMs,
        businessId: business?.uuid ?? null,
        businessKind: business?.userData.type ?? null,
        businessName: business?.name || business?.userData.layerName || null,
        hitPoint: first ? first.point.toArray() : null,
        hitDistance: first ? first.distance : null,
        faceIndex: first?.faceIndex ?? null,
        hitCount: intersects.length,
    }
}

function measureRounds(mode, points, rounds) {
    const samples = []
    const perRound = []
    for (let round = 0; round < rounds; round += 1) {
        const roundSamples = []
        for (const point of points) {
            const result = pickOnce(mode, point.ndc)
            samples.push(result)
            roundSamples.push(result)
        }
        perRound.push(roundSamples)
    }
    return { samples, perRound }
}

function compareSemantics(baselineSamples, bvhSamples, points) {
    let mismatchedBusiness = 0
    let mismatchedFace = 0
    let hitCountDiff = 0
    let maxPointDelta = 0
    let maxEngineeringDelta = 0
    let compared = 0
    const examples = []

    for (let i = 0; i < points.length; i += 1) {
        const a = baselineSamples[i]
        const b = bvhSamples[i]
        compared += 1
        if (a.businessId !== b.businessId) {
            mismatchedBusiness += 1
            if (examples.length < 5) examples.push({ index: i, kind: points[i].kind, baseline: a.businessName, bvh: b.businessName })
        }
        if (a.faceIndex !== b.faceIndex) mismatchedFace += 1
        if (a.hitCount !== b.hitCount) hitCountDiff += 1
        if (a.hitPoint && b.hitPoint) {
            const delta = Math.hypot(
                a.hitPoint[0] - b.hitPoint[0],
                a.hitPoint[1] - b.hitPoint[1],
                a.hitPoint[2] - b.hitPoint[2],
            )
            maxPointDelta = Math.max(maxPointDelta, delta)
            const ea = worldToEngineering(new THREE.Vector3(...a.hitPoint))
            const eb = worldToEngineering(new THREE.Vector3(...b.hitPoint))
            maxEngineeringDelta = Math.max(
                maxEngineeringDelta,
                Math.abs(ea.x - eb.x),
                Math.abs(ea.y - eb.y),
                Math.abs(ea.z - eb.z),
            )
        }
    }

    return {
        compared,
        mismatchedBusiness,
        mismatchedFace,
        hitCountDiff,
        maxPointDeltaM: round(maxPointDelta, 9),
        maxEngineeringDeltaM: round(maxEngineeringDelta, 9),
        examples,
    }
}

function measurePairScenario(mode, points, rounds) {
    const pairCount = Math.floor(points.length / 2)
    const perPick = []
    const pairTotals = []
    const distances = []
    for (let round = 0; round < rounds; round += 1) {
        for (let i = 0; i < pairCount; i += 1) {
            const start = performance.now()
            const a = pickOnce(mode, points[i * 2].ndc)
            const b = pickOnce(mode, points[i * 2 + 1].ndc)
            pairTotals.push(performance.now() - start)
            perPick.push(a.totalMs, b.totalMs)
            if (a.hitPoint && b.hitPoint) {
                const va = new THREE.Vector3(...a.hitPoint)
                const vb = new THREE.Vector3(...b.hitPoint)
                distances.push({
                    display: va.distanceTo(vb),
                    engineering: distanceEngineering(va, vb),
                })
            } else {
                distances.push(null)
            }
        }
    }
    return {
        pairCount,
        perPickMs: summarize(perPick),
        perPairMs: summarize(pairTotals),
        distances,
    }
}

function distanceEngineering(a, b) {
    const ea = worldToEngineering(a)
    const eb = worldToEngineering(b)
    return Math.hypot(ea.x - eb.x, ea.y - eb.y, ea.z - eb.z)
}

function compareMeasure(baseline, bvh) {
    let maxDisplayDelta = 0
    let maxEngineeringDelta = 0
    let compared = 0
    for (let i = 0; i < baseline.distances.length; i += 1) {
        const a = baseline.distances[i]
        const b = bvh.distances[i]
        if (!a || !b) continue
        compared += 1
        maxDisplayDelta = Math.max(maxDisplayDelta, Math.abs(a.display - b.display))
        maxEngineeringDelta = Math.max(maxEngineeringDelta, Math.abs(a.engineering - b.engineering))
    }
    return {
        compared,
        maxDisplayDistanceDeltaM: round(maxDisplayDelta, 9),
        maxEngineeringDistanceDeltaM: round(maxEngineeringDelta, 9),
    }
}

// ---------------------------------------------------------------------------
// 4. BVH 构建 / 内存
// ---------------------------------------------------------------------------

function buildAllBvh() {
    const start = performance.now()
    const perMesh = []
    let totalTriangles = 0
    let estimatedBytes = 0
    for (const mesh of allMeshes) {
        const geometry = mesh.geometry
        if (geometry.boundsTree) continue
        const index = geometry.getIndex()
        const triangles = index ? index.count / 3 : geometry.getAttribute('position').count / 3
        const t0 = performance.now()
        geometry.computeBoundsTree()
        const buildMs = performance.now() - t0
        const bytes = estimateMemoryInBytes(geometry.boundsTree)
        perMesh.push({
            name: mesh.name || '(unnamed)',
            triangles,
            buildMs: round(buildMs, 2),
            estimatedBytes: bytes,
        })
        totalTriangles += triangles
        estimatedBytes += bytes
    }
    const totalMs = performance.now() - start
    return {
        meshCount: perMesh.length,
        triangles: totalTriangles,
        totalMs: round(totalMs, 1),
        estimatedBytes,
        estimatedMiB: round(estimatedBytes / 1024 / 1024, 2),
        perMesh,
    }
}

async function memorySnapshot() {
    // run.mjs 用 --js-flags=--expose-gc 打开显式 GC，避免把上一阶段的临时对象算进差值
    if (typeof window.gc === 'function') {
        window.gc()
        window.gc()
    }
    const memory = performance.memory
    // usedJSHeapSize 不完整包含 ArrayBuffer 外部内存；在 crossOriginIsolated 下用
    // measureUserAgentSpecificMemory 拿包含 ArrayBuffer 的总量（BVH 主要吃在这部分）。
    let uaMemory = null
    if (crossOriginIsolated && typeof performance.measureUserAgentSpecificMemory === 'function') {
        try {
            uaMemory = await performance.measureUserAgentSpecificMemory()
        } catch {
            uaMemory = null
        }
    }
    return {
        usedJSHeapMB: memory ? round(memory.usedJSHeapSize / 1024 / 1024, 2) : null,
        totalJSHeapMB: memory ? round(memory.totalJSHeapSize / 1024 / 1024, 2) : null,
        uaTotalMemoryMB: uaMemory ? round(uaMemory.bytes / 1024 / 1024, 2) : null,
        crossOriginIsolated,
        rendererGeometries: renderer.info.memory.geometries,
        rendererTextures: renderer.info.memory.textures,
    }
}

// ---------------------------------------------------------------------------
// 5. 交互帧率：每帧一次拾取 + 渲染
// ---------------------------------------------------------------------------

function runFps(mode, durationMs, points) {
    setRaycastMode(mode)
    const hot = points.filter((point) => point.kind !== 'grid')
    const playback = hot.length ? hot : points
    let frames = 0
    let picks = 0
    let pickMsSum = 0
    const start = performance.now()
    const base = camera.position.clone().sub(cameraFit.center)

    return new Promise((resolve) => {
        function frame() {
            const elapsed = performance.now() - start
            if (elapsed >= durationMs) {
                const fps = frames * 1000 / elapsed
                resolve({
                    fps: round(fps, 2),
                    frames,
                    elapsedMs: round(elapsed, 1),
                    picks,
                    pickMsMean: round(pickMsSum / Math.max(1, picks), 3),
                })
                return
            }
            // 轻微环绕，模拟真实的视角变化
            const angle = elapsed / 9000 * Math.PI * 2
            const rotated = base.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), angle * 0.08)
            camera.position.copy(cameraFit.center).add(rotated)
            camera.lookAt(cameraFit.center)
            camera.updateMatrixWorld(true)

            const point = playback[frames % playback.length]
            const result = pickOnce(mode, point.ndc)
            pickMsSum += result.totalMs
            picks += 1

            renderer.render(scene, camera)
            // 显式等待 GPU 完成，避免异步提交把渲染成本藏到下一帧或进程外。
            // 这是测量手段，不代表应用运行时需要调用 finish。
            renderer.getContext().finish()
            frames += 1
            requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
    })
}

// ---------------------------------------------------------------------------
// 6. 释放验证：加载 → 建 BVH → 销毁，renderer.info 不增长
// ---------------------------------------------------------------------------

function traverseMeshes(root, visit) {
    root.traverse((child) => {
        if (child.isMesh) visit(child)
    })
}

async function runDisposeTest() {
    const cycles = []
    const baseline = renderer.info.memory.geometries
    for (let cycle = 0; cycle < DISPOSE_CYCLES; cycle += 1) {
        const tempScene = new THREE.Scene()
        tempScene.background = new THREE.Color(0x0d1411)
        tempScene.add(new THREE.HemisphereLight(0xffffff, 0x223322, 2.2))
        const group = new THREE.Group()
        group.rotation.x = -Math.PI / 2
        tempScene.add(group)
        const meshes = []
        const extraGeometries = []
        const extraMaterials = []

        for (const spec of MODEL_SPECS) {
            const gltf = await loader.loadAsync(`${spec.url}?dispose=${cycle}`)
            gltf.scene.scale.z = Z_SCALE
            gltf.scene.traverse((child) => {
                if (!child.isMesh) return
                child.material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })
                meshes.push(child)
            })
            group.add(gltf.scene)
        }
        group.updateMatrixWorld(true)

        renderer.render(tempScene, camera)
        const afterLoad = renderer.info.memory.geometries

        let bvhCount = 0
        for (const mesh of meshes) {
            mesh.geometry.computeBoundsTree()
            bvhCount += 1
        }
        const bvhLiveAfterBuild = meshes.filter((mesh) => Boolean(mesh.geometry.boundsTree)).length

        for (const mesh of meshes) {
            mesh.geometry.disposeBoundsTree()
            mesh.geometry.dispose()
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            for (const material of materials) material.dispose()
        }
        for (const geometry of extraGeometries) geometry.dispose()
        for (const material of extraMaterials) material.dispose()
        group.clear()
        tempScene.clear()
        renderer.render(tempScene, camera)

        cycles.push({
            cycle: cycle + 1,
            geometriesAfterLoad: afterLoad,
            geometriesAfterDispose: renderer.info.memory.geometries,
            bvhBuilt: bvhCount,
            bvhLiveAfterBuild,
            bvhLiveAfterDispose: meshes.filter((mesh) => Boolean(mesh.geometry.boundsTree)).length,
        })
    }

    return {
        baselineGeometries: baseline,
        geometriesStable: cycles.every((entry) => entry.geometriesAfterDispose === baseline),
        bvhAllReleased: cycles.every((entry) => entry.bvhLiveAfterDispose === 0),
        cycles,
    }
}

// ---------------------------------------------------------------------------
// 7. 主流程
// ---------------------------------------------------------------------------

async function main() {
    status('初始化渲染器…')
    const gl = renderer.getContext()
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
    const environment = {
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemoryGB: navigator.deviceMemory ?? null,
        webglVendor: debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        webglRenderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        canvas: `${CANVAS_W}x${CANVAS_H}`,
        devicePixelRatio: window.devicePixelRatio,
        quick: QUICK,
        rounds: ROUNDS,
    }

    const loadStats = await loadScene()
    fitCameraToScene()

    const { points, counts } = buildPickPoints()

    // 相机取景后的工程坐标反算自检：拿一个真实顶点，反算结果应回到 catalog 原点口径
    const sanityMesh = allMeshes[0]
    const sanityLocal = new THREE.Vector3().fromBufferAttribute(sanityMesh.geometry.getAttribute('position'), 0)
    const sanityWorld = sanityLocal.clone().applyMatrix4(sanityMesh.matrixWorld)
    const sanityEngineering = worldToEngineering(sanityWorld)
    const sanityExpected = {
        x: sanityLocal.x + origin.x_origin_m,
        y: sanityLocal.y + origin.y_origin_m,
        z: sanityLocal.z + origin.z_origin_m,
    }
    const sanityDelta = Math.max(
        Math.abs(sanityEngineering.x - sanityExpected.x),
        Math.abs(sanityEngineering.y - sanityExpected.y),
        Math.abs(sanityEngineering.z - sanityExpected.z),
    )

    // 预热：让 V8 编译 raycast 热路径，避免第一轮包含编译开销
    status('预热…')
    setRaycastMode('baseline')
    for (let i = 0; i < Math.min(40, points.length); i += 1) pickOnce('baseline', points[i].ndc)
    setRaycastMode('bvh')
    for (let i = 0; i < Math.min(40, points.length); i += 1) pickOnce('bvh', points[i].ndc)
    setRaycastMode('baseline')

    // 改造前：原生逐三角形 raycast（BVH 尚未构建）
    status('测量改造前：原生 raycast…')
    const beforeMemory = await memorySnapshot()
    const before = measureRounds('baseline', points, ROUNDS)

    // 构建 BVH（BF 成本）
    status('构建 BVH…')
    const bvhBuild = buildAllBvh()
    // 沉陷位移会让顶点原地移动，应用里用 refit 更新节点包围盒；
    // 这里测一次全场景 refit 的量级，供“沉陷对比开启时拾取仍正确”的成本参考。
    const refitStart = performance.now()
    for (const mesh of allMeshes) mesh.geometry.boundsTree?.refit()
    bvhBuild.refitAllMs = round(performance.now() - refitStart, 2)
    const afterBuildMemory = await memorySnapshot()
    setRaycastMode('bvh')

    // 改造后：BVH + firstHitOnly
    status('测量改造后：BVH raycast…')
    const after = measureRounds('bvh', points, ROUNDS)

    // 对照：BVH 建树会重排索引，再测一轮原生 raycast，排除索引顺序带来的偏差
    status('对照：建树后的原生 raycast…')
    setRaycastMode('baseline')
    const control = measureRounds('baseline', points, ROUNDS)

    // 语义一致性（使用第 0 轮逐点结果）
    // preBuildVsAfter：改造前 vs 改造后。建树会重排几何 index（三角形顺序），
    // 因此 faceIndex 会变；命中对象/命中点/工程坐标必须保持一致。
    // sameIndexOrder：建树后原生 raycast vs BVH，排除 index 重排因素，最严格。
    const semanticsPreBuildVsAfter = compareSemantics(before.perRound[0], after.perRound[0], points)
    const semanticsSameIndex = compareSemantics(control.perRound[0], after.perRound[0], points)

    // 测距工具：两两配对，比较显示距离与工程距离
    status('测量测距工具（改造前）…')
    setRaycastMode('baseline')
    const measureBefore = measurePairScenario('baseline', points, Math.min(ROUNDS, 2))
    status('测量测距工具（改造后）…')
    setRaycastMode('bvh')
    const measureAfter = measurePairScenario('bvh', points, Math.min(ROUNDS, 2))
    const measureSemantics = compareMeasure(measureBefore, measureAfter)

    // 交互帧率
    status('测量交互帧率（改造前）…')
    const fpsBaseline1 = await runFps('baseline', FPS_DURATION_MS, points)
    status('测量交互帧率（改造后）…')
    const fpsBvh1 = await runFps('bvh', FPS_DURATION_MS, points)
    const fpsBaseline2 = await runFps('baseline', FPS_DURATION_MS, points)
    const fpsBvh2 = await runFps('bvh', FPS_DURATION_MS, points)

    // 释放验证
    status('验证 BVH 与几何释放…')
    const dispose = await runDisposeTest()
    const finalMemory = await memorySnapshot()

    // 汇总
    const beforePick = summarize(before.samples.map((sample) => sample.totalMs))
    const afterPick = summarize(after.samples.map((sample) => sample.totalMs))
    const controlPick = summarize(control.samples.map((sample) => sample.totalMs))
    const beforeRaycastOnly = summarize(before.samples.map((sample) => sample.raycastMs))
    const afterRaycastOnly = summarize(after.samples.map((sample) => sample.raycastMs))
    // 命中/打空分开看：打空射线两种模式都便宜，混在一起会稀释命中延迟
    const beforeHits = summarize(before.samples.filter((sample) => sample.hitPoint).map((sample) => sample.totalMs))
    const afterHits = summarize(after.samples.filter((sample) => sample.hitPoint).map((sample) => sample.totalMs))
    const hitCount = before.samples.filter((sample) => sample.hitPoint).length

    const median = (values) => {
        const sorted = [...values].sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)]
    }

    const result = {
        schema: 'geomine3d-f2-bvh-benchmark/1',
        generatedAt: new Date().toISOString(),
        environment,
        scene: {
            models: loadStats,
            totalMeshes: allMeshes.length,
            totalTriangles: loadStats.reduce((sum, item) => sum + item.triangles, 0),
            totalEdgeSegments: loadStats.reduce((sum, item) => sum + item.edgeSegments, 0),
            materialSemantics: 'stratum=DoubleSide+EdgesGeometry(不可见); roadway/workingface=FrontSide',
            camera: {
                position: camera.position.toArray().map((value) => round(value, 2)),
                target: cameraFit.center.toArray().map((value) => round(value, 2)),
                fov: camera.fov,
                fitDistance: round(cameraFit.distance, 2),
            },
            verticalScale: Z_SCALE,
            originRestore: origin,
        },
        sample: {
            total: points.length,
            counts,
            seed: '0x5eedb3f2',
            rounds: ROUNDS,
            kinds: 'uniform=表面均匀点, hotspot=巷道/工作面/煤层热点, grid=屏幕网格(含打空)',
        },
        selection: {
            before: beforePick,
            after: afterPick,
            controlNativeAfterBuild: controlPick,
            beforeRaycastOnly,
            afterRaycastOnly,
            hitRate: round(hitCount / Math.max(1, before.samples.length), 4),
            hitsOnly: { before: beforeHits, after: afterHits },
            speedupP50: round(beforePick.p50Ms / afterPick.p50Ms, 2),
            speedupP95: round(beforePick.p95Ms / afterPick.p95Ms, 2),
            speedupMean: round(beforePick.meanMs / afterPick.meanMs, 2),
        },
        measureTool: {
            before: measureBefore.perPickMs,
            after: measureAfter.perPickMs,
            beforePair: measureBefore.perPairMs,
            afterPair: measureAfter.perPairMs,
            pairCount: measureBefore.pairCount,
            speedupPairP50: round(measureBefore.perPairMs.p50Ms / measureAfter.perPairMs.p50Ms, 2),
            speedupPickP50: round(measureBefore.perPickMs.p50Ms / measureAfter.perPickMs.p50Ms, 2),
            semantics: measureSemantics,
        },
        fps: {
            baselineRuns: [fpsBaseline1, fpsBaseline2],
            bvhRuns: [fpsBvh1, fpsBvh2],
            baselineMedianFps: round(median([fpsBaseline1.fps, fpsBaseline2.fps]), 2),
            bvhMedianFps: round(median([fpsBvh1.fps, fpsBvh2.fps]), 2),
            speedup: round(median([fpsBvh1.fps, fpsBvh2.fps]) / median([fpsBaseline1.fps, fpsBaseline2.fps]), 2),
            pickBoundFpsBefore: round(1000 / beforePick.meanMs, 2),
            pickBoundFpsAfter: round(1000 / afterPick.meanMs, 2),
            note: '每帧 1 次拾取 + 1 次渲染 + gl.finish()（把 GPU 时间计入本帧）；'
                + 'headless Chrome + 真实 GPU。默认解除 rAF 上限（主线程吞吐）；'
                + 'run.mjs --capped 时保留 headless 默认节奏（约 100Hz）。'
                + '60Hz 显示器上的实际帧率 = min(实测值, 60)。',
        },
        bvhBuild,
        memory: {
            before: beforeMemory,
            afterBuild: afterBuildMemory,
            final: finalMemory,
            heapDeltaMB: round(
                (afterBuildMemory.usedJSHeapMB ?? 0) - (beforeMemory.usedJSHeapMB ?? 0),
                2,
            ),
            uaMemoryDeltaMB: beforeMemory.uaTotalMemoryMB !== null && afterBuildMemory.uaTotalMemoryMB !== null
                ? round(afterBuildMemory.uaTotalMemoryMB - beforeMemory.uaTotalMemoryMB, 2)
                : null,
        },
        semantics: {
            sameIndexOrder: semanticsSameIndex,
            preBuildVsAfter: semanticsPreBuildVsAfter,
            note: 'computeBoundsTree 会重排 index（三角形顺序），faceIndex 因此变化，不属于业务语义；'
                + '业务语义看命中对象、命中点与工程坐标。hitCountDiff 是 firstHitOnly 只保留每网格最近交点的预期结果。',
        },
        disposeTest: dispose,
        sanity: {
            engineeringRoundTripMaxDeltaM: round(sanityDelta, 9),
            note: '工程坐标反算：geoRoot 逆旋转 → z/20 → 加 catalog 原点',
        },
    }

    status('完成')
    window.__benchResult = result
    console.log('[bench] RESULT', JSON.stringify(result, null, 2))
}

main().catch((error) => {
    console.error('[bench] FAILED', error)
    window.__benchError = String(error?.stack || error)
    status(`失败：${error?.message || error}`)
})
