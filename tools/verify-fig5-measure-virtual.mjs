/**
 * 论文截图取证：图 5-5（两点测距工程坐标读数）与图 5-7（虚拟钻孔面板 + 柱状图）。
 *
 * 用 Chrome DevTools Protocol 真实驱动 java 模式页面：
 * 1. 加载 12-04 包 8 个 Java 资产 GLB（BVH 拾取路径生效）；
 * 2. 启用测距，用真实鼠标点击拾取两点，断言：
 *    - 读数端点的工程坐标 = 场景坐标按项目/版本原点反算（式 5-2）；
 *    - 工程距离 = 反算端点三维欧氏距离，且与显示距离区分；
 *    - 同一屏幕点用普通 THREE.Raycaster 复拾取，命中点与 BVH 路径一致；
 *    - 视口读数面板显示两个端点与工程距离；
 * 3. 打开「虚拟钻孔」页签，断言浏览器真实请求 Java W4-03 接口，并逐项比对：
 *    - 取样点 = B—B′ 剖面线中点；最近 8 邻孔与距离；
 *    - 煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m；
 *    - 来源可追溯字段（sqlite:... / algorithm:...）；
 *    - ECharts 层段厚度柱状图与 Java 响应层数一致；
 * 4. 输出 fig5-5-*.png、fig5-7-*.png 与 JSON 证据。
 *
 * 运行前置：
 *   - Java 后端 18080（project 7 / version 7，12-04 包已导入发布）；
 *   - GeoMine3D 以 java 模式启动：npm run dev:java -- --port 5178 --strictPort
 *     （.env.java.local 指向 project/version 与开发凭据）。
 *
 * 运行：node tools/verify-fig5-measure-virtual.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9344
const BASE = process.env.FIG5_BASE || 'http://localhost:5178'
const PAGE = `${BASE}/workspace/local`
const JAVA_BASE = process.env.FIG5_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.FIG5_PROJECT_ID || '7'
const VERSION_ID = process.env.FIG5_VERSION_ID || '7'
const ADMIN_USER = process.env.FIG5_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.FIG5_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'java-backend', 'captures')

const EXPECTED = {
    assetCount: 8,
    objectCount: 8,
    ringCount: 27,
    usedNeighbors: 8,
    nearestCode: 'J707',
    nearestDistanceM: 186.95,
    keyLayerName: '煤3-1',
    keyTopDepthM: 104.8,
    keyBottomDepthM: 108.04,
    keyThicknessM: 3.23,
    midpoint: { x: 37428072.485, y: 4300144.085 },
}

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok, detail })
}

/** 登录并读取 Java 虚拟孔期望值（与浏览器逐个字段比对） */
async function fetchExpectedVirtualBorehole() {
    const login = await fetch(`${JAVA_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    }).then(r => r.json())
    const token = login?.data?.accessToken
    if (!token) throw new Error('Java 登录失败，无法读取虚拟孔期望值')
    const response = await fetch(`${JAVA_BASE}/projects/${PROJECT_ID}/analysis/virtual-borehole`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ modelVersionId: VERSION_ID, point: EXPECTED.midpoint }),
    })
    if (!response.ok) throw new Error(`读取 Java 虚拟孔期望值失败: HTTP ${response.status}`)
    const body = await response.json()
    return body.data
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1680,1050', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { section: [], virtual: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回（页面可能正在导航）: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}

const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAwaitJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 30000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value !== null && value !== undefined && value !== 0 && value !== false) return value
        } catch {
            // 页面导航/重载期间执行上下文会短暂销毁，继续轮询即可
        }
        await sleep(interval)
    }
    return null
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

/** 按 DOM 元素裁剪截图（论文插图用，避免整页空白过多） */
async function saveElementShot(name, selector, scale = 1.5) {
    const rect = await evaluateJson(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height }
    })()`)
    if (!rect) { check(`元素截图 ${name}`, false, `未找到 ${selector}`); return }
    const shot = await send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale },
    })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`元素截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

async function mouseClick(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

/** 用普通 THREE.Raycaster 在同一屏幕点复拾取（BVH 路径的对照基线） */
async function baselinePick(x, y) {
    const result = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/three\\.js\\?v=/.test(n))
        if (!url) return { error: '未找到 three 模块资源' }
        const THREE = await import(url)
        const canvas = document.querySelector('canvas')
        const rect = canvas.getBoundingClientRect()
        const camera = __geomine.handles.cameraManager.camera
        const raycaster = new THREE.Raycaster()
        raycaster.setFromCamera(new THREE.Vector2(
            ((${x} - rect.left) / rect.width) * 2 - 1,
            -((${y} - rect.top) / rect.height) * 2 + 1,
        ), camera)
        const hits = raycaster.intersectObjects(__geomine.handles.sceneManager.scene.children, true)
        const hit = hits.find(item => {
            const data = item.object.userData || {}
            return !data.measureHelper && !data.annotationHelper && !data.clipHelper
        })
        return { point: hit ? hit.point.toArray() : null }
    })()`)
    return result
}

function toEngineering(point, origin, verticalScale) {
    // 与 coordinateTransform.worldToEngineering（rotationX=true）完全一致：
    // three_x = geo_x - cx，three_y = (geo_z - cz)·m，three_z = -(geo_y - cy)
    return {
        x: point.x + origin.x,
        y: -point.z + origin.y,
        z: point.y / verticalScale + origin.z,
    }
}

const maxAbs = values => Math.max(...values.map(Math.abs))

try {
    const expected = await fetchExpectedVirtualBorehole()
    check('Java 虚拟孔期望值可读取（8 邻孔）', expected.usedNeighbors === EXPECTED.usedNeighbors,
        `usedNeighbors=${expected.usedNeighbors}`)
    const expectedKey = expected.layers.find(layer => layer.layerName === EXPECTED.keyLayerName)
    check('Java 煤3-1 顶/底/厚 = 104.80 / 108.04 / 3.23',
        Boolean(expectedKey) &&
        expectedKey.topDepthM === EXPECTED.keyTopDepthM &&
        expectedKey.bottomDepthM === EXPECTED.keyBottomDepthM &&
        expectedKey.thicknessM === EXPECTED.keyThicknessM,
        expectedKey ? `${expectedKey.topDepthM} / ${expectedKey.bottomDepthM} / ${expectedKey.thicknessM}` : '缺层')

    mkdirSync(OUT_DIR, { recursive: true })
    await sleep(1800)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const tab = tabs.find(t => t.type === 'page')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
            return
        }
        if (message.method === 'Network.responseReceived') {
            const { response } = message.params
            if (/\/analysis\/section$/.test(response.url)) {
                network.section.push({ url: response.url, status: response.status })
            }
            if (/\/analysis\/virtual-borehole$/.test(response.url)) {
                network.virtual.push({ url: response.url, status: response.status })
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.navigate', { url: PAGE })
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`)
    check('远程控制桥就绪（java 模式）', bridgeReady === 1)

    // ---------- 1. 加载 8 个 Java 资产（BVH 拾取对象） ----------
    const assetTabClicked = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.panel-tabs button')]
        const assets = buttons.find(b => (b.textContent || '').includes('资源'))
        if (!assets) return false
        assets.click()
        return true
    })()`)
    check('切到「资源」页签', assetTabClicked === true)
    const rowsReady = await poll(`document.querySelectorAll('.resource-row').length === ${EXPECTED.assetCount} ? 1 : 0`)
    check('Java 资产面板显示 8 个对象', rowsReady === 1,
        `rows=${await evaluate(`document.querySelectorAll('.resource-row').length`)}`)
    for (let i = 0; i < EXPECTED.assetCount; i += 1) {
        const clicked = await evaluate(`(() => {
            const row = [...document.querySelectorAll('.resource-row')]
                .find(r => (r.querySelector('.load-state')?.textContent || '').trim() === '加载')
            if (!row) return false
            row.querySelector('.resource-main')?.click()
            return true
        })()`)
        if (!clicked) { check(`加载第 ${i + 1} 个资产`, false, '未找到可加载行'); break }
        const loaded = await poll(`(() => {
            const loaded = [...document.querySelectorAll('.resource-row')]
                .filter(r => (r.querySelector('.load-state')?.textContent || '').trim() === '已加载').length
            return loaded === ${i + 1} && __geomine.info().models.length === ${i + 1} ? 1 : 0
        })()`, { timeout: 60000 })
        check(`加载第 ${i + 1}/8 个资产`, loaded === 1, loaded ? '' : '超时')
    }

    // ---------- 2. 确保剖面结果就绪（java 版本原点 = 测距反算基准） ----------
    const sectionInfo = await evaluateAwaitJson(`(async () => {
        await __geomine.handles.sectionStore.ensureLoaded()
        return __geomine.section.info()
    })()`)
    check('剖面数据源 = Java，版本 7',
        sectionInfo.source?.source === 'java' && sectionInfo.modelVersionId === VERSION_ID,
        `source=${sectionInfo.source?.source} version=${sectionInfo.modelVersionId}`)
    check('剖面 8 对象 / 27 环（与图 5-4 同源）',
        sectionInfo.objectCount === EXPECTED.objectCount && sectionInfo.ringCount === EXPECTED.ringCount,
        `${sectionInfo.objectCount} / ${sectionInfo.ringCount}`)
    const provenance = await evaluateJson('__geomine.handles.sectionStore.result.provenance.originRestore')
    const verticalScale = await evaluate('__geomine.info().verticalScale')
    check('工程原点回退 = Java 版本 originM（local 演示）',
        Boolean(provenance) && Math.abs(provenance.x - 37428072.485) < 1e-6,
        provenance ? `${provenance.x}, ${provenance.y}, ${provenance.z}` : 'null')

    // ---------- 3. 两点测距（图 5-5） ----------
    await evaluate(`__geomine.setView({ azimuth: 55, elevation: 30, distanceFactor: 1.0 })`)
    await sleep(700)
    await evaluate('__geomine.measure.enable(true)')
    const sceneBox = await evaluateJson('__geomine.info().box')
    const size = [sceneBox.max[0] - sceneBox.min[0], sceneBox.max[1] - sceneBox.min[1], sceneBox.max[2] - sceneBox.min[2]]
    // 在顶面选取左右两个远端点，投影后派发真实鼠标点击
    const candidates = [
        { a: [sceneBox.min[0] + size[0] * 0.28, sceneBox.max[1], sceneBox.min[2] + size[2] * 0.36],
          b: [sceneBox.min[0] + size[0] * 0.72, sceneBox.max[1], sceneBox.min[2] + size[2] * 0.64] },
        { a: [sceneBox.min[0] + size[0] * 0.35, sceneBox.max[1], sceneBox.min[2] + size[2] * 0.42],
          b: [sceneBox.min[0] + size[0] * 0.65, sceneBox.max[1], sceneBox.min[2] + size[2] * 0.58] },
    ]
    let clicks = null
    for (const candidate of candidates) {
        const raw1 = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(candidate.a)})`)
        const raw2 = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(candidate.b)})`)
        if (!raw1 || !raw2) continue
        // CDP 鼠标事件落到整数 CSS 像素；先取整再点击，基线复拾取才能逐位一致
        const p1 = { x: Math.round(raw1.x), y: Math.round(raw1.y) }
        const p2 = { x: Math.round(raw2.x), y: Math.round(raw2.y) }
        await mouseClick(p1.x, p1.y)
        await sleep(220)
        await mouseClick(p2.x, p2.y)
        const measured = await poll('__geomine.measure.info().count === 1 ? 1 : 0', { timeout: 4000 })
        if (measured) { clicks = { p1, p2 }; break }
        // 未命中时清掉悬挂起点再换一组
        await evaluate('__geomine.measure.clear()')
        await sleep(150)
    }
    check('真实鼠标两点拾取完成（BVH 路径）', Boolean(clicks),
        clicks ? `${clicks.p1.x.toFixed(0)},${clicks.p1.y.toFixed(0)} → ${clicks.p2.x.toFixed(0)},${clicks.p2.y.toFixed(0)}` : '两次拾取均未命中')

    const measure = await evaluateJson('__geomine.measure.info()')
    const bvhStats = await evaluateJson('__geomine.bvhStats()')
    check('测距读数包含端点工程坐标与工程距离',
        Boolean(measure.last?.startEngineering && measure.last?.endEngineering && measure.last?.engineeringDistance),
        measure.last ? `basis=${measure.last.basisSource} D=${measure.last.distance}` : '无记录')
    check('BVH 拾取路径生效（存活 BVH 几何 > 0）',
        Boolean(bvhStats) && bvhStats.liveGeometries > 0,
        bvhStats ? `geometries=${bvhStats.liveGeometries} triangles=${bvhStats.liveTriangles}` : 'null')

    if (measure.last?.startEngineering && measure.last?.endEngineering) {
        const expectedStart = toEngineering(measure.last.start, provenance, verticalScale)
        const expectedEnd = toEngineering(measure.last.end, provenance, verticalScale)
        const startDelta = maxAbs([
            measure.last.startEngineering.x - expectedStart.x,
            measure.last.startEngineering.y - expectedStart.y,
            measure.last.startEngineering.z - expectedStart.z,
        ])
        const endDelta = maxAbs([
            measure.last.endEngineering.x - expectedEnd.x,
            measure.last.endEngineering.y - expectedEnd.y,
            measure.last.endEngineering.z - expectedEnd.z,
        ])
        check('端点工程坐标 = 场景坐标按 originM + 竖向倍率反算（式 5-2）',
            startDelta < 1e-6 && endDelta < 1e-6, `Δstart=${startDelta.toExponential(2)} Δend=${endDelta.toExponential(2)}`)

        const expectedDistance = Math.hypot(
            expectedEnd.x - expectedStart.x,
            expectedEnd.y - expectedStart.y,
            expectedEnd.z - expectedStart.z,
        )
        check('工程距离 = 反算端点三维欧氏距离',
            Math.abs(measure.last.distance - expectedDistance) < 1e-6,
            `read=${measure.last.distance.toFixed(6)} expected=${expectedDistance.toFixed(6)}`)
        check('工程距离与 20× 显示距离分开记录',
            typeof measure.last.sceneDistance === 'number' &&
            Math.abs(measure.last.sceneDistance - measure.last.distance) > 1e-6,
            `工程 ${measure.last.distance.toFixed(3)} m / 显示 ${measure.last.sceneDistance.toFixed(3)} m`)
        check('读数基准标注为 Java 版本原点', measure.last.basisSource === 'java', String(measure.last.basisSource))

        // 同一屏幕点用普通 Raycaster 复拾取，验证 BVH 路径命中点零差
        const baselineStart = await baselinePick(clicks.p1.x, clicks.p1.y)
        const baselineEnd = await baselinePick(clicks.p2.x, clicks.p2.y)
        const baselineDelta = Math.max(
            baselineStart.point ? Math.hypot(
                baselineStart.point[0] - measure.last.start.x,
                baselineStart.point[1] - measure.last.start.y,
                baselineStart.point[2] - measure.last.start.z,
            ) : Infinity,
            baselineEnd.point ? Math.hypot(
                baselineEnd.point[0] - measure.last.end.x,
                baselineEnd.point[1] - measure.last.end.y,
                baselineEnd.point[2] - measure.last.end.z,
            ) : Infinity,
        )
        check('普通 Raycaster 复拾取与 BVH 路径命中点零差',
            baselineDelta < 1e-6, `最大差 ${Number.isFinite(baselineDelta) ? baselineDelta.toExponential(2) : 'inf'} m`)
    }

    const readout = await evaluateJson(`(() => {
        const root = document.querySelector('.measure-readout')
        if (!root) return null
        return {
            text: root.innerText,
            points: [...root.querySelectorAll('.mr-point')].map(node => node.innerText),
            basis: root.querySelector('.mr-head b')?.textContent || '',
        }
    })()`)
    check('视口读数面板显示两个端点工程坐标',
        Boolean(readout) && readout.points.length === 2 &&
        /X\s/.test(readout.points[0]) && /Z\s/.test(readout.points[0]),
        readout ? readout.points.join(' | ') : '未找到 .measure-readout')
    check('视口读数面板显示工程距离与基准',
        Boolean(readout) && readout.text.includes('工程距离 D') &&
        readout.text.includes(measure.last.distance.toFixed(2)) && readout.basis === 'JAVA 版本原点',
        readout ? `basis=${readout.basis}` : '未找到')

    await savePageShot('fig5-5-measure-engineering')
    await saveElementShot('fig5-5-measure-readout', '.measure-readout', 2)

    // 图 5-7 不保留图 5-5 的测距读数，避免两张图互相干扰
    await evaluate('__geomine.measure.clear()')
    await evaluate('__geomine.measure.enable(false)')

    // ---------- 4. 虚拟钻孔（图 5-7） ----------
    const virtualTabClicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.dock-tabs button')]
            .find(b => (b.textContent || '').includes('虚拟钻孔'))
        if (!btn) return false
        btn.click()
        return true
    })()`)
    check('打开「虚拟钻孔」页签', virtualTabClicked === true)
    const virtualReady = await poll(`(() => {
        const i = __geomine.virtualBorehole.info()
        return (i.result && i.result.usedNeighbors === ${EXPECTED.usedNeighbors}) ? 1 : 0
    })()`, { timeout: 30000 })
    check('虚拟孔 Java 响应到达（8 邻孔）', virtualReady === 1)

    const virtual = await evaluateJson('__geomine.virtualBorehole.info()')
    const result = virtual.result
    check('取样点 = B—B′ 剖面中点',
        Math.abs(virtual.point.x - EXPECTED.midpoint.x) < 1e-6 &&
        Math.abs(virtual.point.y - EXPECTED.midpoint.y) < 1e-6,
        `${virtual.point.x}, ${virtual.point.y}`)
    check('虚拟孔使用同一模型版本',
        result?.modelVersionId === VERSION_ID, String(result?.modelVersionId))
    check('最近 8 邻孔编码与距离 = Java 响应',
        result?.neighbors.length === expected.neighbors.length &&
        result.neighbors.every((item, index) =>
            item.code === expected.neighbors[index].code &&
            item.distanceM === expected.neighbors[index].distanceM),
        result?.neighbors.map(item => `${item.code}:${item.distanceM}`).join(' '))
    check('最近邻孔 J707 186.95 m',
        result?.neighbors[0]?.code === EXPECTED.nearestCode &&
        result?.neighbors[0]?.distanceM === EXPECTED.nearestDistanceM,
        `${result?.neighbors[0]?.code} ${result?.neighbors[0]?.distanceM}`)
    const keyLayer = result?.layers.find(layer => layer.layerName === EXPECTED.keyLayerName)
    check('煤3-1 顶/底/厚 = 104.80 / 108.04 / 3.23（浏览器响应）',
        keyLayer?.topDepthM === EXPECTED.keyTopDepthM &&
        keyLayer?.bottomDepthM === EXPECTED.keyBottomDepthM &&
        keyLayer?.thicknessM === EXPECTED.keyThicknessM,
        keyLayer ? `${keyLayer.topDepthM} / ${keyLayer.bottomDepthM} / ${keyLayer.thicknessM}` : '缺层')
    check('煤3-1 保留逐段 sourceRef（可追溯）',
        Boolean(keyLayer?.sources.length) &&
        keyLayer.sources.every(source => typeof source.sourceRef === 'string' && source.sourceRef.includes('sqlite:')),
        keyLayer ? `${keyLayer.sources.length} 段，首段 ${keyLayer.sources[0]?.sourceRef}` : '')
    check('算法版本带虚拟孔标识',
        String(result?.algorithmVersion).includes('virtual_borehole'), String(result?.algorithmVersion))
    check('浏览器实际请求 Java 虚拟孔接口（HTTP 200）',
        network.virtual.length >= 1 && network.virtual.every(item => item.status === 200),
        network.virtual.map(item => `${item.status} ${item.url}`).join(' | ') || '未捕获')

    // DOM 读数：煤3-1 三项 + 8 行邻孔 + 追溯字段
    const panel = await evaluateJson(`(() => {
        const metric = key => document.querySelector('.vb-key-metrics [data-metric="' + key + '"] b')?.textContent?.trim() || ''
        return {
            point: document.querySelector('.vb-point')?.innerText || '',
            top: metric('top'), bottom: metric('bottom'), thickness: metric('thickness'),
            neighborRows: [...document.querySelectorAll('.neighbor-row')].map(row => ({
                code: row.querySelector('.neighbor-code')?.textContent?.trim() || '',
                distance: row.querySelector('.neighbor-distance')?.textContent?.trim() || '',
            })),
            trace: [...document.querySelectorAll('.vb-trace code')].map(node => node.getAttribute('title') || node.textContent || ''),
            dockHeight: document.querySelector('.workspace-grid')?.getBoundingClientRect().height || 0,
            dockRow: getComputedStyle(document.querySelector('.workspace-grid')).gridTemplateRows,
        }
    })()`)
    check('面板显示剖面中点坐标',
        panel.point.includes('37428072.485') && panel.point.includes('4300144.085'), panel.point.replace(/\n/g, ' '))
    check('面板显示煤3-1 顶/底/厚三项数值',
        panel.top === '104.80' && panel.bottom === '108.04' && panel.thickness === '3.23',
        `${panel.top} / ${panel.bottom} / ${panel.thickness}`)
    check('面板列出 8 个邻孔及距离',
        panel.neighborRows.length === EXPECTED.usedNeighbors &&
        panel.neighborRows[0].code === EXPECTED.nearestCode &&
        panel.neighborRows[0].distance === '186.95 m',
        panel.neighborRows.map(row => `${row.code}:${row.distance}`).join(' '))
    check('面板展示来源可追溯字段（sqlite + algorithm）',
        panel.trace.length >= 2 &&
        panel.trace.some(text => text.includes('sqlite:')) &&
        panel.trace.some(text => text.includes('virtual_borehole')),
        panel.trace.join(' | '))

    // ECharts 柱状图：层段厚度与 Java 响应层数一致
    const chart = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: '未找到 echarts 模块资源' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.vb-chart'))
        if (!inst) return { error: '未取到虚拟孔 ECharts 实例' }
        const option = inst.getOption()
        const series = option.series?.[0]
        return {
            title: option.title?.[0]?.text,
            categories: option.yAxis?.[0]?.data || [],
            barCount: series?.data?.length || 0,
            values: (series?.data || []).map(item => item.value),
            colors: (series?.data || []).map(item => item.itemStyle?.color),
        }
    })()`)
    check('虚拟孔 ECharts 实例可读', Boolean(chart) && !chart.error, chart?.error ?? '')
    check('柱状图层段数 = Java 响应层数',
        chart.barCount === result?.layers.length && chart.barCount > 0,
        `${chart.barCount} / ${result?.layers.length}`)
    check('柱状图包含煤3-1 且厚度值正确',
        chart.categories.includes(EXPECTED.keyLayerName) &&
        chart.values[chart.categories.indexOf(EXPECTED.keyLayerName)] === EXPECTED.keyThicknessM,
        `煤3-1=${chart.values[chart.categories.indexOf(EXPECTED.keyLayerName)]}`)
    check('底部页签为虚拟钻孔加高（>= 360px）',
        parseFloat(panel.dockRow.split(' ').pop()) >= 360,
        panel.dockRow)

    await sleep(500)
    await savePageShot('fig5-7-virtual-borehole-java')
    await saveElementShot('fig5-7-virtual-borehole-panel', '.analysis-dock', 1.5)

    // ---------- 5. 证据落盘 ----------
    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        page: PAGE,
        java: { base: JAVA_BASE, projectId: PROJECT_ID, versionId: VERSION_ID },
        measure: {
            clicks,
            record: measure.last,
            bvh: bvhStats,
            provenance,
            verticalScale,
            readout,
        },
        virtualBorehole: {
            point: virtual.point,
            requestInfo: virtual.requestInfo,
            source: virtual.source,
            modelVersionId: result?.modelVersionId,
            algorithmVersion: result?.algorithmVersion,
            usedNeighbors: result?.usedNeighbors,
            nearestDistanceM: result?.nearestDistanceM,
            neighbors: result?.neighbors,
            keyLayer,
            panel,
            chart,
            network: network.virtual,
        },
        section: { objectCount: sectionInfo.objectCount, ringCount: sectionInfo.ringCount, network: network.section },
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'fig5-browser-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) {
        console.error('失败项：', failures.map(item => item.name).join(' | '))
        process.exitCode = 1
    }
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
