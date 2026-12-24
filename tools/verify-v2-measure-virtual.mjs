/**
 * 第五章 V2 · P2 虚拟孔 + 测距验收
 * （移植 verify-fig5-measure-virtual 的相应断言到 Java V2 工作台）。
 *
 * 覆盖：
 * 1. 虚拟孔三种取样：剖面线中点 / 场景点选 / 工程 XY 输入；
 * 2. 正式 B—B′ 中点：8 邻孔、最近 J707 186.95 m、煤3-1 104.83/108.08/3.24 m（全量 182 孔口径）、
 *    源引用与实际样本数、空层段状态；
 * 3. 快速换点只落最后一个结果（取消/丢弃计数）；
 * 4. 测距：两点拾取、工程 XYZ 与独立计算的工程距离、显示倍率不改变距离；
 * 5. Esc 取消未完成拾取、逐条删除、清空；模块切换保活、切版本销毁旧会话。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-measure-virtual.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.V2_CDP_PORT || 9362)
const BASE = process.env.V2_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.V2_PROJECT_ID || '7'
const VERSION_ID = process.env.V2_VERSION_ID || '7'
const JAVA_BASE = process.env.V2_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const ADMIN_USER = process.env.V2_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.V2_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p2')
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`

const EXPECTED = {
    midpoint: { x: 37428072.485, y: 4300144.085 },
    usedNeighbors: 8,
    nearestCode: 'J707',
    nearestDistanceM: 186.95,
    keyLayerName: '煤3-1',
    keyTopDepthM: 104.83,
    keyBottomDepthM: 108.08,
    keyThicknessM: 3.24,
}

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
    return Boolean(ok)
}
mkdirSync(OUT_DIR, { recursive: true })

/** 独立的 Java 期望值（与浏览器逐字段比对） */
async function fetchExpected() {
    const login = await fetch(`${JAVA_BASE}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    }).then(response => response.json())
    const token = login?.data?.accessToken
    if (!token) throw new Error('Java 登录失败')
    const response = await fetch(`${JAVA_BASE}/projects/${PROJECT_ID}/analysis/virtual-borehole`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ modelVersionId: VERSION_ID, point: EXPECTED.midpoint, useResourceBoreholes: true }),
    })
    if (!response.ok) throw new Error(`Java 虚拟孔期望值失败 HTTP ${response.status}`)
    return (await response.json()).data
}

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { virtual: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 180)}`)
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAwaitJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
async function poll(expression, { timeout = 40000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航中 */ }
        await sleep(interval)
    }
    return null
}
async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
}
async function mouseClick(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}
const SET_INPUT = `(input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
}`
async function clickModule(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
async function clickTask(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.task-item, .dock-tabs button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
const latestVirtual = () => network.virtual[network.virtual.length - 1]

try {
    const expected = await fetchExpected()
    const expectedKey = expected.layers.find(layer => layer.layerName === EXPECTED.keyLayerName)
    check('Java 期望值：8 邻孔与煤3-1 数值可读取',
        expected.usedNeighbors === EXPECTED.usedNeighbors && expectedKey?.topDepthM === EXPECTED.keyTopDepthM,
        `${expected.usedNeighbors} / ${expectedKey?.topDepthM}`)

    await sleep(1500)
    const tabs = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    ws = new WebSocket(tabs.find(item => item.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
            return
        }
        if (message.method === 'Network.requestWillBeSent') {
            const { request } = message.params
            if (/\/analysis\/virtual-borehole$/.test(request.url.split('?')[0])) {
                network.virtual.push({ url: request.url, method: request.method, postData: request.postData })
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.navigate', { url: PAGE })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })

    // 版本原点基准（真实项目路由）与剖面 8/27
    const sectionInfo = await evaluateAwaitJson(`(async () => {
        await __geomine.handles.sectionStore.ensureLoaded()
        return __geomine.section.info()
    })()`)
    check('剖面同版本 8 对象 / 27 环', sectionInfo.objectCount === 8 && sectionInfo.ringCount === 27,
        `${sectionInfo.objectCount} / ${sectionInfo.ringCount}`)

    // ==================== 1. 虚拟孔：中点取样 ====================
    await clickModule('分析')
    await sleep(300)
    await clickTask('虚拟钻孔')
    const virtualReady = await poll(`(() => {
        const info = __geomine.virtualBorehole.info()
        return info.result && info.result.usedNeighbors === ${EXPECTED.usedNeighbors} ? 1 : 0
    })()`, { timeout: 40000 })
    check('中点打开虚拟孔并收到 8 邻孔响应', virtualReady === 1)
    const virtual = await evaluateJson('__geomine.virtualBorehole.info()')
    const result = virtual.result
    check('取样点 = B—B′ 剖面中点',
        Math.abs(virtual.point.x - EXPECTED.midpoint.x) < 1e-6 && Math.abs(virtual.point.y - EXPECTED.midpoint.y) < 1e-6,
        `${virtual.point.x}, ${virtual.point.y}`)
    check('虚拟孔使用正式版本 7', String(result?.modelVersionId) === VERSION_ID, String(result?.modelVersionId))
    check('最近 8 邻孔与 Java 响应逐项一致',
        result?.neighbors.length === expected.neighbors.length
        && result.neighbors.every((item, index) =>
            item.code === expected.neighbors[index].code && item.distanceM === expected.neighbors[index].distanceM),
        result?.neighbors.map(item => `${item.code}:${item.distanceM}`).join(' '))
    const keyLayer = result?.layers.find(layer => layer.layerName === EXPECTED.keyLayerName)
    check('煤3-1 顶/底/厚 = 104.83 / 108.08 / 3.24',
        keyLayer?.topDepthM === EXPECTED.keyTopDepthM
        && keyLayer?.bottomDepthM === EXPECTED.keyBottomDepthM
        && keyLayer?.thicknessM === EXPECTED.keyThicknessM,
        keyLayer ? `${keyLayer.topDepthM} / ${keyLayer.bottomDepthM} / ${keyLayer.thicknessM}` : '缺层')
    check('保留源引用与实际样本数',
        Boolean(keyLayer?.sources.length)
        && keyLayer.sources.every(source => /^(excel|sqlite):/.test(String(source.sourceRef)))
        && keyLayer.sampleCount > 0 && keyLayer.contributingNeighborCount > 0,
        keyLayer ? `samples=${keyLayer.sampleCount} neighbors=${keyLayer.contributingNeighborCount} sources=${keyLayer.sources.length}` : '')
    check('算法版本带 virtual_borehole 标识', String(result?.algorithmVersion).includes('virtual_borehole'), String(result?.algorithmVersion))

    const dom = await evaluateJson(`(() => ({
        top: document.querySelector('.vb-key-metrics [data-metric="top"] b')?.textContent?.trim() || '',
        bottom: document.querySelector('.vb-key-metrics [data-metric="bottom"] b')?.textContent?.trim() || '',
        thickness: document.querySelector('.vb-key-metrics [data-metric="thickness"] b')?.textContent?.trim() || '',
        neighbors: [...document.querySelectorAll('.neighbor-row')].map(row => ({
            code: row.querySelector('.neighbor-code')?.textContent?.trim() || '',
            distance: row.querySelector('.neighbor-distance')?.textContent?.trim() || '',
        })),
        trace: [...document.querySelectorAll('.vb-trace code')].map(node => node.getAttribute('title') || node.textContent || ''),
        pointText: document.querySelector('.vb-point')?.innerText || document.querySelector('.virtual-sample-panel .point-card')?.innerText || '',
        sampleSource: document.querySelector('.virtual-sample-panel .tp-hint')?.innerText || '',
    }))()`)
    check('面板显示煤3-1 三项数值', dom.top === '104.83' && dom.bottom === '108.08' && dom.thickness === '3.24',
        `${dom.top} / ${dom.bottom} / ${dom.thickness}`)
    check('面板列出 8 邻孔且最近 J707 186.95 m',
        dom.neighbors.length === 8 && dom.neighbors[0].code === 'J707' && dom.neighbors[0].distance === '186.95 m',
        dom.neighbors.map(item => `${item.code}:${item.distance}`).join(' '))
    check('面板显示来源追溯（excel + algorithm）',
        dom.trace.some(item => /^(excel|sqlite):/.test(item)) && dom.trace.some(item => item.includes('virtual_borehole')),
        dom.trace.join(' | '))
    check('右栏标注取样来源为剖面线中点', dom.sampleSource.includes('剖面线中点'), dom.sampleSource)

    // ECharts 层段厚度：层数 = Java 响应
    const chart = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: '未找到 echarts' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.vb-chart'))
        if (!inst) return { error: '未取到虚拟孔图表' }
        const option = inst.getOption()
        return {
            categories: option.yAxis?.[0]?.data || [],
            values: (option.series?.[0]?.data || []).map(item => item.value),
        }
    })()`)
    check('层段柱状图层数 = Java 响应', !chart.error && chart.categories.length === result.layers.length,
        chart.error || `${chart.categories.length} / ${result.layers.length}`)
    check('柱状图煤3-1 厚度 = 3.24',
        chart.categories.includes(EXPECTED.keyLayerName)
        && chart.values[chart.categories.indexOf(EXPECTED.keyLayerName)] === EXPECTED.keyThicknessM,
        `煤3-1=${chart.values[chart.categories.indexOf(EXPECTED.keyLayerName)]}`)
    await screenshot('05-virtual-midpoint')

    // ==================== 2. 工程 XY 输入 ====================
    const beforeInputRequests = network.virtual.length
    const target = { x: EXPECTED.midpoint.x + 100, y: EXPECTED.midpoint.y + 80 }
    const inputClicked = await evaluate(`(() => {
        const setInput = ${SET_INPUT}
        const x = document.querySelector('.virtual-sample-panel input[aria-label="虚拟孔工程 X"]')
        const y = document.querySelector('.virtual-sample-panel input[aria-label="虚拟孔工程 Y"]')
        if (!x || !y) return false
        setInput(x, ${JSON.stringify(String(target.x))})
        setInput(y, ${JSON.stringify(String(target.y))})
        const btn = [...document.querySelectorAll('.virtual-sample-panel button')]
            .find(el => (el.textContent || '').includes('按工程 XY 取样'))
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const inputApplied = await poll(`(() => {
        const info = __geomine.virtualBorehole.info()
        return info.point.x === ${target.x} && info.point.y === ${target.y} ? 1 : 0
    })()`, { timeout: 30000 })
    const inputBody = latestVirtual()?.postData ? JSON.parse(latestVirtual().postData) : null
    check('工程 XY 取样发送预期点与版本',
        inputClicked === true && inputApplied === 1
        && inputBody?.point?.x === target.x && inputBody?.point?.y === target.y
        && String(inputBody?.modelVersionId) === VERSION_ID,
        inputBody ? `${inputBody.point.x}, ${inputBody.point.y} / v${inputBody.modelVersionId}` : '无请求')
    check('工程 XY 输入发起新请求', network.virtual.length > beforeInputRequests)
    const sourceAfterInput = await evaluate(`document.querySelector('.virtual-sample-panel .tp-hint')?.innerText || ''`)
    check('右栏标注取样来源为工程 XY 输入', sourceAfterInput.includes('工程 XY'), sourceAfterInput)

    // ==================== 3. 场景点选 ====================
    const canvasRect = await evaluateJson(`(() => {
        const canvas = document.querySelector('.scene-canvas canvas')
        if (!canvas) return null
        const rect = canvas.getBoundingClientRect()
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
    })()`)
    const beforePickRequests = network.virtual.length
    const pickStarted = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.virtual-sample-panel button')]
            .find(el => (el.textContent || '').includes('场景点选'))
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const pickingState = await poll(`__geomine.handles.virtualBoreholeStore.scenePicking ? 1 : 0`, { timeout: 5000 })
    const cursor = await evaluate(`document.querySelector('.scene-canvas canvas')?.style.cursor || ''`)
    check('场景点选进入拾取态', pickStarted === true && pickingState === 1 && cursor === 'crosshair', `cursor=${cursor}`)
    if (canvasRect) {
        await mouseClick(Math.round(canvasRect.x + canvasRect.w * 0.5), Math.round(canvasRect.y + canvasRect.h * 0.55))
    }
    const pickedApplied = await poll(`(() => {
        const info = __geomine.virtualBorehole.info()
        return (!__geomine.handles.virtualBoreholeStore.scenePicking && __geomine.handles.virtualBoreholeStore.requestInfo.lastReason === 'scene-pick')
            ? JSON.stringify({ point: info.point, result: info.result ? info.result.usedNeighbors : null }) : 0
    })()`, { timeout: 30000 })
    const picked = pickedApplied ? JSON.parse(pickedApplied) : null
    const pickBody = latestVirtual()?.postData ? JSON.parse(latestVirtual().postData) : null
    check('场景点选发送工程点并落最后一个结果',
        Boolean(picked) && network.virtual.length > beforePickRequests
        && Math.abs(pickBody.point.x - picked.point.x) < 1e-6 && Math.abs(pickBody.point.y - picked.point.y) < 1e-6,
        picked ? `${pickBody?.point.x?.toFixed(3)}, ${pickBody?.point.y?.toFixed(3)}` : '未完成')

    // 取消场景点选（Esc）
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.virtual-sample-panel button')]
            .find(el => (el.textContent || '').includes('场景点选'))
        btn?.click()
    })()`)
    await poll(`__geomine.handles.virtualBoreholeStore.scenePicking ? 1 : 0`, { timeout: 5000 })
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    check('Esc 取消场景点选', await poll(`__geomine.handles.virtualBoreholeStore.scenePicking ? 0 : 1`, { timeout: 5000 }) === 1)

    // ==================== 4. 快速换点只落最后一个 ====================
    const issuedBefore = (await evaluateJson('__geomine.virtualBorehole.info().requestInfo')).issued
    await evaluate(`(() => {
        const store = __geomine.handles.virtualBoreholeStore
        void store.sample({ x: ${EXPECTED.midpoint.x + 300}, y: ${EXPECTED.midpoint.y} }, 'manual')
        void store.sample({ x: ${EXPECTED.midpoint.x + 200}, y: ${EXPECTED.midpoint.y} }, 'manual')
        void store.sample({ x: ${EXPECTED.midpoint.x + 100}, y: ${EXPECTED.midpoint.y} }, 'manual')
        return true
    })()`)
    await poll(`(() => {
        const info = __geomine.virtualBorehole.info()
        return info.requestInfo.issued >= ${issuedBefore + 3} && !info.loading ? 1 : 0
    })()`, { timeout: 30000 })
    const rapid = await evaluateJson('__geomine.virtualBorehole.info()')
    check('快速换点只落最后一个结果',
        rapid.point.x === EXPECTED.midpoint.x + 100
        && rapid.requestInfo.issued >= issuedBefore + 3
        && rapid.requestInfo.dropped + rapid.requestInfo.aborted >= 1,
        `point=${rapid.point.x} issued=${rapid.requestInfo.issued} dropped=${rapid.requestInfo.dropped} aborted=${rapid.requestInfo.aborted}`)

    // ==================== 5. 空层段明确状态（注入空层样本） ====================
    const emptyState = await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.virtualBoreholeStore
        const base = ${JSON.stringify(expected)}
        const synthetic = {
            ...base,
            layers: [
                { ...base.layers[0], layerName: '空层样本', sampleCount: 0, contributingNeighborCount: 0, thicknessM: 0, sources: [] },
                ...base.layers.slice(0, 2),
            ],
        }
        store.setProvider(async () => synthetic)
        await store.sample({ x: ${EXPECTED.midpoint.x}, y: ${EXPECTED.midpoint.y} }, 'manual')
        await new Promise(resolve => setTimeout(resolve, 500))
        return { text: document.querySelector('.virtual-sample-panel .tp-warn')?.innerText || '', error: store.error }
    })()`)
    check('空层段有明确状态', emptyState.text.includes('空层样本') && emptyState.text.includes('1 个层段'),
        emptyState.text || emptyState.error || '无提示')

    // 恢复正式 provider 与中点取样
    await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.virtualBoreholeStore
        store.setProvider(null)
        await store.sample({ x: ${EXPECTED.midpoint.x}, y: ${EXPECTED.midpoint.y} }, 'midpoint')
        return true
    })()`)

    // ==================== 6. 测距 ====================
    await clickTask('测距')
    await sleep(400)
    await evaluate('__geomine.setView({ azimuth: 55, elevation: 30, distanceFactor: 1.0 })')
    await sleep(700)
    await evaluate('__geomine.measure.enable(true)')
    const box = await evaluateJson('__geomine.info().box')
    const size = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]
    const a = [box.min[0] + size[0] * 0.32, box.max[1], box.min[2] + size[2] * 0.38]
    const b = [box.min[0] + size[0] * 0.68, box.max[1], box.min[2] + size[2] * 0.62]
    const screenA = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(a)})`)
    const screenB = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(b)})`)
    let clicks = null
    if (screenA && screenB) {
        const p1 = { x: Math.round(screenA.x), y: Math.round(screenA.y) }
        const p2 = { x: Math.round(screenB.x), y: Math.round(screenB.y) }
        await mouseClick(p1.x, p1.y)
        await sleep(250)
        await mouseClick(p2.x, p2.y)
        const measured = await poll('__geomine.measure.info().count === 1 ? 1 : 0', { timeout: 5000 })
        if (measured) clicks = { p1, p2 }
    }
    check('两点拾取完成', Boolean(clicks), clicks ? `${clicks.p1.x},${clicks.p1.y} → ${clicks.p2.x},${clicks.p2.y}` : '未命中')
    const measureInfo = await evaluateJson('__geomine.measure.info()')
    const record = measureInfo.last
    const independent = record?.startEngineering && record?.endEngineering
        ? Math.hypot(
            record.endEngineering.x - record.startEngineering.x,
            record.endEngineering.y - record.startEngineering.y,
            record.endEngineering.z - record.startEngineering.z,
        )
        : null
    check('工程距离由工程坐标独立计算',
        independent !== null && Math.abs(independent - record.engineeringDistance) < 1e-6
        && Math.abs(record.distance - independent) < 1e-6,
        record ? `read=${record.distance?.toFixed(6)} independent=${independent?.toFixed(6)}` : '无记录')
    check('端点带工程 XYZ 与基准',
        Boolean(record?.startEngineering && record?.endEngineering && record?.basisSource),
        record ? `basis=${record.basisSource}` : '')

    // 改显示倍率：同工程点距离稳定
    const distanceBeforeScale = record.engineeringDistance
    await evaluate('__geomine.handles.store.setVerticalScale(5)')
    await sleep(500)
    const afterScale = await evaluateJson('__geomine.measure.info()')
    const scaleStable = afterScale.last
        && Math.abs(afterScale.last.engineeringDistance - distanceBeforeScale) < 1e-9
        && Math.abs(
            Math.hypot(
                afterScale.last.endEngineering.x - afterScale.last.startEngineering.x,
                afterScale.last.endEngineering.y - afterScale.last.startEngineering.y,
                afterScale.last.endEngineering.z - afterScale.last.startEngineering.z,
            ) - distanceBeforeScale,
        ) < 1e-3
    check('显示倍率改变后同工程点距离稳定', Boolean(scaleStable),
        `${distanceBeforeScale?.toFixed(3)} m`)
    await evaluate('__geomine.handles.store.resetVerticalScale()')

    // Esc 取消未完成拾取
    const countBeforeEsc = (await evaluateJson('__geomine.measure.info()')).count
    await evaluate('__geomine.measure.enable(true)')
    if (screenA) await mouseClick(Math.round(screenA.x), Math.round(screenA.y))
    await sleep(200)
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(300)
    // 再点第二点，若 Esc 未取消会新增记录；取消则不会
    if (screenB) await mouseClick(Math.round(screenB.x), Math.round(screenB.y))
    await sleep(500)
    const countAfterEsc = (await evaluateJson('__geomine.measure.info()')).count
    check('Esc 取消未完成拾取', countAfterEsc === countBeforeEsc, `${countBeforeEsc} → ${countAfterEsc}`)
    // 清掉可能残留的悬挂点
    await evaluate('__geomine.handles.measureTool.cancelPending()')

    // 逐条删除
    const currentRecords = await evaluateJson('__geomine.handles.store.measurements.map(item => item.id)')
    if (currentRecords.length) {
        await evaluate(`__geomine.handles.store.requestRemoveMeasurement(${JSON.stringify(currentRecords[0])})`)
        await sleep(400)
    }
    check('逐条删除生效', (await evaluateJson('__geomine.measure.info()')).count === currentRecords.length - 1,
        `${currentRecords.length} → ${(await evaluateJson('__geomine.measure.info()')).count}`)

    // 重新画一条，验证模块切换保活
    await evaluate('__geomine.measure.enable(true)')
    if (screenA && screenB) {
        await mouseClick(Math.round(screenA.x), Math.round(screenA.y))
        await sleep(200)
        await mouseClick(Math.round(screenB.x), Math.round(screenB.y))
        await poll('__geomine.measure.info().count >= 1 ? 1 : 0', { timeout: 5000 })
    }
    const beforeModules = await evaluateJson('__geomine.measure.info()')
    for (const label of ['模型', '统计', '分析']) {
        await clickModule(label)
        await sleep(350)
        const count = (await evaluateJson('__geomine.measure.info()')).count
        check(`测距对象切「${label}」保活`, count === beforeModules.count, `${beforeModules.count} → ${count}`)
    }
    await screenshot('06-measure-record')

    // 清空
    await evaluate('__geomine.handles.store.requestClearMeasurements()')
    await sleep(400)
    check('清空记录生效', (await evaluateJson('__geomine.measure.info()')).count === 0)

    // 切版本销毁旧会话
    await evaluate('__geomine.measure.enable(true)')
    if (screenA && screenB) {
        await mouseClick(Math.round(screenA.x), Math.round(screenA.y))
        await sleep(200)
        await mouseClick(Math.round(screenB.x), Math.round(screenB.y))
        await poll('__geomine.measure.info().count >= 1 ? 1 : 0', { timeout: 5000 })
    }
    await evaluate(`__geomine.setVersion('8')`)
    await poll(`__geomine.context().versionId === '8' ? 1 : 0`, { timeout: 30000 })
    await sleep(600)
    check('切版本销毁旧测距会话', (await evaluateJson('__geomine.measure.info()')).count === 0)
    await evaluate(`__geomine.setVersion('${VERSION_ID}')`)
    await poll(`__geomine.context().versionId === '${VERSION_ID}' ? 1 : 0`, { timeout: 30000 })

    // ==================== 证据 ====================
    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        page: PAGE,
        expected: { ...EXPECTED, java: { usedNeighbors: expected.usedNeighbors, keyLayer: expectedKey } },
        virtual: {
            point: virtual.point,
            requestInfo: virtual.requestInfo,
            neighbors: result?.neighbors,
            keyLayer,
            chart,
            dom,
            inputBody,
            pickBody,
            rapid: rapid.requestInfo,
            emptyState,
        },
        measure: {
            clicks,
            record,
            independent,
            afterScale: afterScale.last,
            checks,
        },
        network: network.virtual,
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'measure-virtual-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) console.error('失败项：', failures.map(item => item.name).join(' | '))
    process.exitCode = failures.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT_DIR, 'measure-virtual-evidence.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
