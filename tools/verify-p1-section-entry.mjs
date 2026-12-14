/**
 * P1 勘探线回归验收：只走常规可见控件，真实 Java + 12-04 READY 版本。
 *
 * 前置：
 *   - Java 18080（project 7 / version 7，12-04 READY）；
 *   - `npm run dev:java -- --port 5185 --strictPort`。
 *
 * 覆盖：
 *   1. 从 `/workspace/7?version=7` 点击「剖面」模式与底部「勘探线剖面」页签；
 *   2. 截获环 + 走廊两条 Java POST，断言同一冻结快照与 Golden 数字；
 *   3. 重新选点/取消、工程坐标与半宽编辑、保留侧、3D 填充开关；
 *   4. 同屏 → 全屏 → 返回，PNG 导出可解码；
 *   5. 1920×1080 与 1280×800 两档；
 *   6. 面板内保存两条不同线、恢复并删除（Java 书签 CRUD）。
 *
 * 运行：node tools/verify-p1-section-entry.mjs
 * 证据：docs/p1-section-entry/（截图、PNG、assertions.json、network.json）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P1_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P1_CDP_PORT || 9346)
const BASE = process.env.P1_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.P1_PROJECT_ID || '7'
const VERSION_ID = process.env.P1_VERSION_ID || '7'
// remote=1 只安装控制桥供断言读取；入口仍是可见控件，不改变页面行为。
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'p1-section-entry')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'downloads')

const EXPECTED = {
    modelVersionId: String(VERSION_ID),
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    lengthM: 12800,
    corridorHalfWidthM: 300,
    objectCount: 8,
    ringCount: 27,
    // P5B 起工作台显式 useResourceBoreholes=true：182 孔全量进入 ±300 m 走廊。
    holeCount: 16,
    segmentCount: 305,
}

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
    return Boolean(ok)
}
function near(actual, expected, tolerance) {
    return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

mkdirSync(OUT_DIR, { recursive: true })
rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = new Map()

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expression, { timeout = 40000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 页面切换中，下一轮再试 */ }
        await sleep(interval)
    }
    return null
}

async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    const file = path.join(OUT_DIR, `${name}.png`)
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
    return file
}

/** 只记录两条分析接口；请求体逐字节保留用于“同一快照”断言。 */
function analysisRequests(kind) {
    const suffix = kind === 'corridor' ? '/analysis/section-boreholes' : '/analysis/section'
    return [...network.values()].filter(item => item.method === 'POST' && item.url.split('?')[0].endsWith(suffix))
}
function latestPair() {
    const rings = analysisRequests('ring')
    const corridors = analysisRequests('corridor')
    return { ring: rings[rings.length - 1], corridor: corridors[corridors.length - 1] }
}

function parsePngSize(buffer) {
    if (buffer.length < 24 || buffer.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length }
}

async function waitBridge() {
    return poll(`typeof window.__geomine === 'object' && typeof window.__geomine.section?.info === 'function' ? 1 : 0`, { timeout: 45000 })
}

async function openWorkspace() {
    await send('Page.navigate', { url: PAGE })
    const ready = await waitBridge()
    check('工作台与三维桥就绪', ready === 1, PAGE)
    const gate = await evaluate(`document.querySelector('.context-gate') ? document.querySelector('.context-gate').innerText.slice(0, 160) : ''`)
    check('Java 上下文无错误闸门', !gate, gate || 'ready')
}

/** 可见控件入口：「剖面」模式 + 底部「勘探线剖面」页签 */
async function enterSectionViaVisibleControls() {
    const clicked = await evaluate(`(() => {
        const button = [...document.querySelectorAll('.mode-seg button')].find(el => el.textContent.trim() === '剖面')
        if (!button) return false
        button.click()
        return true
    })()`)
    check('点击可见「剖面」模式按钮', clicked === true)
    const tab = await poll(`(() => {
        const active = document.querySelector('.dock-tabs button.active')
        return active && active.textContent.includes('勘探线剖面') ? active.textContent.trim() : 0
    })()`)
    check('底部面板切到「勘探线剖面」页签', Boolean(tab), tab || '未切换')
    const panel = await poll(`(() => {
        const root = document.querySelector('.section-profile')
        if (!root) return 0
        const canvas = root.querySelector('.profile-chart canvas')
        return canvas && canvas.width > 100 && canvas.height > 60 ? JSON.stringify({
            objectCount: Number(root.dataset.objectCount),
            ringCount: Number(root.dataset.ringCount),
            holeCount: Number(root.dataset.holeCount),
            segmentCount: Number(root.dataset.segmentCount),
            canvas: { width: canvas.width, height: canvas.height },
        }) : 0
    })()`, { timeout: 60000 })
    return panel ? JSON.parse(panel) : null
}

async function assertSectionData(panel, label) {
    const info = await evaluateJson('__geomine.section.info()')
    check(`${label} 环数据 8 对象 / 27 环`, info.objectCount === EXPECTED.objectCount && info.ringCount === EXPECTED.ringCount,
        `${info.objectCount} / ${info.ringCount}`)
    check(`${label} 走廊 ${EXPECTED.holeCount} 孔 / ${EXPECTED.segmentCount} 层段`,
        info.corridor?.holeCount === EXPECTED.holeCount && info.corridor?.segmentCount === EXPECTED.segmentCount,
        `${info.corridor?.holeCount ?? '—'} / ${info.corridor?.segmentCount ?? '—'}`)
    check(`${label} 线长 12800 m / 半宽 300 m`,
        near(info.lengthM, EXPECTED.lengthM, 1e-6) && near(info.line.corridorHalfWidthM, EXPECTED.corridorHalfWidthM, 1e-9),
        `${info.lengthM} m / ±${info.line.corridorHalfWidthM} m`)
    check(`${label} 端点与 Golden 一致`,
        near(info.line.a.x, EXPECTED.a.x, 1e-6) && near(info.line.a.y, EXPECTED.a.y, 1e-6)
        && near(info.line.b.x, EXPECTED.b.x, 1e-6) && near(info.line.b.y, EXPECTED.b.y, 1e-6),
        `A(${info.line.a.x}, ${info.line.a.y}) B(${info.line.b.x}, ${info.line.b.y})`)
    check(`${label} 三维填充面已构建`, Boolean(info.built && info.built.objectCount === 8 && info.built.ringCount === 27),
        info.built ? `${info.built.objectCount} 对象 / ${info.built.ringCount} 环 / ${info.built.triangleCount} 三角` : '未构建')
    if (panel) {
        check(`${label} 图表 DOM 数字与响应一致`,
            panel.objectCount === 8 && panel.ringCount === 27 && panel.holeCount === EXPECTED.holeCount && panel.segmentCount === EXPECTED.segmentCount,
            `${panel.objectCount}/${panel.ringCount}/${panel.holeCount}/${panel.segmentCount}`)
        check(`${label} 剖面 canvas 有实际尺寸`, panel.canvas.width > 100 && panel.canvas.height > 60,
            `${panel.canvas.width}×${panel.canvas.height}`)
    }
    // 图上确实有像素：环、孔、坐标轴都会留下非透明像素。
    const painted = await evaluate(`(() => {
        const canvas = document.querySelector('.section-profile .profile-chart canvas')
        if (!canvas) return 0
        const ctx = canvas.getContext('2d')
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let count = 0
        for (let i = 3; i < data.length; i += 4) if (data[i] > 8) count += 1
        return count
    })()`)
    check(`${label} 剖面图有实际绘制内容`, painted > 2000, `非透明像素 ${painted}`)
    return info
}

function assertTwinPosts(label, expectedHalfWidth = EXPECTED.corridorHalfWidthM) {
    const { ring, corridor } = latestPair()
    check(`${label} 截获环 POST`, Boolean(ring), ring?.url ?? '缺失')
    check(`${label} 截获走廊 POST`, Boolean(corridor), corridor?.url ?? '缺失')
    if (!ring || !corridor) return null
    check(`${label} 两条 POST 请求体逐字节相同`, ring.postData === corridor.postData)
    check(`${label} 两条 POST 均为 200`, ring.status === 200 && corridor.status === 200,
        `${ring.status} / ${corridor.status}`)
    const body = JSON.parse(ring.postData)
    check(`${label} 请求版本 = ${EXPECTED.modelVersionId}`, String(body.modelVersionId) === EXPECTED.modelVersionId, body.modelVersionId)
    check(`${label} 请求端点 = 精确 B—B′`,
        near(body.a.x, EXPECTED.a.x, 1e-9) && near(body.a.y, EXPECTED.a.y, 1e-9)
        && near(body.b.x, EXPECTED.b.x, 1e-9) && near(body.b.y, EXPECTED.b.y, 1e-9),
        `A(${body.a.x}, ${body.a.y}) B(${body.b.x}, ${body.b.y})`)
    check(`${label} 请求半宽 = ${expectedHalfWidth} m`, near(body.corridorHalfWidthM, expectedHalfWidth, 1e-9),
        body.corridorHalfWidthM)
    return body
}

/** 等最新一对请求都拿到响应状态，避免 requestWillBeSent 与 responseReceived 之间的竞态。 */
async function waitLatestPairSettled(timeout = 30000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const { ring, corridor } = latestPair()
        if (ring?.status != null && corridor?.status != null) return true
        await sleep(120)
    }
    return false
}

/** 等最新一对请求体满足断言（例如半宽已切到目标值）。 */
async function waitLatestBody(predicate, timeout = 30000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const { ring } = latestPair()
        if (ring?.postData) {
            try {
                if (predicate(JSON.parse(ring.postData))) return true
            } catch { /* 半截 body，继续等 */ }
        }
        await sleep(150)
    }
    return false
}

/** 设置 el-input 的值：必须走原生 setter 才能触发 Vue v-model。 */
const SET_INPUT = `(input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
}`

async function clickAnalysisButton(text) {
    return evaluate(`(() => {
        const button = [...document.querySelectorAll('.analysis-params button')].find(el => el.textContent.trim().includes(${JSON.stringify(text)}))
        if (!button || button.disabled) return false
        button.click()
        return true
    })()`)
}

async function setEngineeringLine(a, b, halfWidth) {
    const ok = await evaluate(`(() => {
        const inputs = [...document.querySelectorAll('.analysis-params input[type="number"]')]
        if (inputs.length < 4) return false
        const setInput = ${SET_INPUT}
        setInput(inputs[0], ${JSON.stringify(String(a.x))})
        setInput(inputs[1], ${JSON.stringify(String(a.y))})
        setInput(inputs[2], ${JSON.stringify(String(b.x))})
        setInput(inputs[3], ${JSON.stringify(String(b.y))})
        const width = document.querySelector('.analysis-params input[aria-label="走廊半宽"]')
        if (width) setInput(width, ${JSON.stringify(String(halfWidth))})
        return true
    })()`)
    if (!ok) return false
    // v-model 在事件后同步写 draft，留一拍再点“重算”，避免读到上一帧参数。
    await sleep(200)
    return clickAnalysisButton('重算剖面')
}

async function waitNetworkCount(kind, count, timeout = 30000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        if (analysisRequests(kind).length >= count) return true
        await sleep(150)
    }
    return false
}

async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}

try {
    await sleep(1800)
    const tabs = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    const tab = tabs.find(item => item.type === 'page')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
            return
        }
        if (message.method === 'Network.requestWillBeSent') {
            const { requestId, request } = message.params
            if (request.url.includes('/analysis/section')) {
                network.set(requestId, { url: request.url, method: request.method, postData: request.postData, status: null })
            }
        }
        if (message.method === 'Network.responseReceived') {
            const record = network.get(message.params.requestId)
            if (record) record.status = message.params.response.status
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    // ---------------- 1920×1080 ----------------
    await setViewport(1920, 1080)
    await openWorkspace()
    const panel1920 = await enterSectionViaVisibleControls()
    check('1920 剖面面板就绪', Boolean(panel1920), panel1920 ? 'ok' : '超时')
    const info1920 = await assertSectionData(panel1920, '1920')
    assertTwinPosts('1920 首屏')
    await screenshot('p1-1920-section-dock')

    // 右侧控制可见且可点击
    const controls = await evaluateJson(`(() => {
        const viewport = { width: innerWidth, height: innerHeight }
        const buttons = [...document.querySelectorAll('.analysis-params button')].map(el => ({
            text: el.textContent.trim(), disabled: el.disabled,
            rect: (() => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })(),
        }))
        return {
            viewport,
            overflowX: document.documentElement.scrollWidth > innerWidth,
            buttons,
        }
    })()`)
    check('1920 无横向溢出', !controls.overflowX)
    check('1920 右侧 A/B/半宽输入可用',
        controls.buttons.some(item => item.text.includes('重算剖面'))
        && controls.buttons.some(item => item.text.includes('重新选两点')),
        controls.buttons.map(item => item.text).join(' / '))

    // ---------------- 选点与取消 ----------------
    const pickStarted = await clickAnalysisButton('重新选两点')
    const crosshair = await poll(`[...document.querySelectorAll('canvas')].some(c => c.style.cursor === 'crosshair') ? 1 : 0`, { timeout: 5000 })
    check('「重新选两点」进入取点状态', pickStarted === true && crosshair === 1)
    const cancelled = await clickAnalysisButton('取消选点')
    const cursorCleared = await poll(`[...document.querySelectorAll('canvas')].some(c => c.style.cursor === 'crosshair') ? 0 : 1`, { timeout: 5000 })
    check('取消选点还原指针', cancelled === true && cursorCleared === 1)

    // ---------------- 真实两点选线与拖拽（Java） ----------------
    const canvasRect = await evaluateJson(`(() => {
        const canvas = document.querySelector('.scene-canvas canvas')
        if (!canvas) return null
        const rect = canvas.getBoundingClientRect()
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
    })()`)
    const clickCanvas = async (x, y) => {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    }
    if (canvasRect) {
        const ringsPick = analysisRequests('ring').length
        const corridorsPick = analysisRequests('corridor').length
        await clickAnalysisButton('重新选两点')
        await sleep(250)
        // 两点落在模型可见区域：相机正对 8 个地层，横跨视口中部即可得到一条真实新线
        await clickCanvas(canvasRect.x + canvasRect.w * 0.42, canvasRect.y + canvasRect.h * 0.55)
        await sleep(250)
        await clickCanvas(canvasRect.x + canvasRect.w * 0.62, canvasRect.y + canvasRect.h * 0.52)
        const picked = await poll(`(() => {
            const info = __geomine.section.info()
            const line = info.line
            return !info.picking && info.lineEditing && Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y) > 1
                ? JSON.stringify({ line, a: line.a, b: line.b }) : 0
        })()`, { timeout: 45000 })
        const pickedLine = picked ? JSON.parse(picked).line : null
        const gotPickedPair = await waitNetworkCount('ring', ringsPick + 1) && await waitNetworkCount('corridor', corridorsPick + 1)
        const pickedBodyOk = await waitLatestBody(body => pickedLine
            && Math.abs(body.a.x - pickedLine.a.x) < 1e-6 && Math.abs(body.a.y - pickedLine.a.y) < 1e-6
            && Math.abs(body.b.x - pickedLine.b.x) < 1e-6 && Math.abs(body.b.y - pickedLine.b.y) < 1e-6)
        check('真实两点选线提交完整 A/B 并触发两条 Java 请求',
            Boolean(pickedLine) && gotPickedPair && pickedBodyOk,
            pickedLine ? `A(${pickedLine.a.x.toFixed(2)}, ${pickedLine.a.y.toFixed(2)}) B(${pickedLine.b.x.toFixed(2)}, ${pickedLine.b.y.toFixed(2)})` : '未提交')
        const pickSettled = await waitLatestPairSettled()
        check('两点选线结果 200 且面板/填充面跟随',
            pickSettled && Boolean(await poll(`(() => __geomine.section.info().built ? 1 : 0)()`, { timeout: 20000 })),
            pickSettled ? 'ok' : '响应超时')
    }

    // 真实鼠标拖动端点 B：请求与最终回包必须跟随手指位置
    const endpointB = await evaluateJson('__geomine.section.endpointScreen("B")')
    if (endpointB && endpointB.x > 0 && endpointB.y > 0) {
        const beforeDrag = await evaluateJson('__geomine.section.info()')
        const dragStart = { x: endpointB.x, y: endpointB.y }
        const dragEnd = { x: dragStart.x - 120, y: dragStart.y + 60 }
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragStart.x, y: dragStart.y, button: 'none', buttons: 0 })
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragStart.x, y: dragStart.y, button: 'left', buttons: 1, clickCount: 1 })
        for (let step = 1; step <= 6; step += 1) {
            await send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: dragStart.x + (dragEnd.x - dragStart.x) * step / 6,
                y: dragStart.y + (dragEnd.y - dragStart.y) * step / 6,
                button: 'left', buttons: 1,
            })
            await sleep(40)
        }
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragEnd.x, y: dragEnd.y, button: 'left', buttons: 0, clickCount: 1 })
        const dragged = await poll(`(() => {
            const line = __geomine.section.info().line
            return Math.abs(line.b.x - ${beforeDrag.line.b.x}) > 1 || Math.abs(line.b.y - ${beforeDrag.line.b.y}) > 1
                ? JSON.stringify(line) : 0
        })()`, { timeout: 15000 })
        const draggedLine = dragged ? JSON.parse(dragged) : null
        const dragBodyOk = await waitLatestBody(body => draggedLine
            && Math.abs(body.b.x - draggedLine.b.x) < 1e-6 && Math.abs(body.b.y - draggedLine.b.y) < 1e-6)
        check('真实拖动端点 B 后请求跟随新端点', Boolean(draggedLine) && dragBodyOk,
            draggedLine ? `B(${draggedLine.b.x.toFixed(2)}, ${draggedLine.b.y.toFixed(2)})` : '未拖动')
        const dragSettled = await waitLatestPairSettled()
        const appliedInfo = await poll(`(() => {
            const i = __geomine.section.info()
            if (!i.b) return 0
            const target = ${draggedLine ? JSON.stringify(draggedLine.b) : 'null'}
            if (!target) return 0
            return Math.abs(i.b.x - target.x) < 1e-3 && Math.abs(i.b.y - target.y) < 1e-3
                ? JSON.stringify({ resultB: i.b, lineB: i.line.b, reason: i.requestInfo.lastReason })
                : 0
        })()`, { timeout: 45000 })
        const dragDiag = appliedInfo ? '' : JSON.stringify(await evaluateJson(`(() => {
            const i = __geomine.section.info()
            return { line: i.line, responseB: i.b, requestInfo: i.requestInfo }
        })()`))
        check('拖动末帧结果与当前线一致', dragSettled && Boolean(appliedInfo), appliedInfo || dragDiag || '超时')
        // 拖动后把线恢复到 Golden，供后续半宽/书签断言
        await setEngineeringLine(EXPECTED.a, EXPECTED.b, 300)
        await poll(`(() => { const l = __geomine.section.info().line; return Math.abs(l.b.x - ${EXPECTED.b.x}) < 1e-6 && Math.abs(l.b.y - ${EXPECTED.b.y}) < 1e-6 ? 1 : 0 })()`, { timeout: 30000 })
        await waitLatestPairSettled()
    }

    // ---------------- 工程坐标 / 半宽编辑 ----------------
    const ringsBefore = analysisRequests('ring').length
    const corridorsBefore = analysisRequests('corridor').length
    const edited = await setEngineeringLine(EXPECTED.a, EXPECTED.b, 350)
    const gotPair = await waitNetworkCount('ring', ringsBefore + 1) && await waitNetworkCount('corridor', corridorsBefore + 1)
    const settled350 = await waitLatestPairSettled() && await waitLatestBody(body => near(body.corridorHalfWidthM, 350, 1e-9))
    check('工程坐标+半宽编辑触发两条新请求', edited === true && gotPair && settled350)
    assertTwinPosts('半宽 350', 350)
    await poll(`(() => __geomine.section.info().corridor?.corridorHalfWidthM === 350)()`, { timeout: 20000 })
    // 恢复 Golden 半宽并等待回包
    const ringsRestore = analysisRequests('ring').length
    await setEngineeringLine(EXPECTED.a, EXPECTED.b, 300)
    await waitNetworkCount('ring', ringsRestore + 1)
    const settled300 = await waitLatestPairSettled() && await waitLatestBody(body => near(body.corridorHalfWidthM, 300, 1e-9))
    await poll(`(() => __geomine.section.info().corridor?.corridorHalfWidthM === 300)()`, { timeout: 20000 })
    check('半宽可来回编辑并回到 300', settled300)
    assertTwinPosts('恢复半宽 300', 300)

    // ---------------- 保留侧只改本地 ----------------
    const sideRings = analysisRequests('ring').length
    const sideCorridors = analysisRequests('corridor').length
    await evaluate(`(() => {
        const radio = [...document.querySelectorAll('.analysis-params .el-radio-button')].find(el => el.textContent.includes('保留右侧'))
        radio?.querySelector('input')?.click()
        return Boolean(radio)
    })()`)
    await sleep(500)
    const sideInfo = await evaluateJson('__geomine.section.info()')
    check('翻保留侧只改本地裁切',
        sideInfo.line.retainedSide === 'RIGHT'
        && analysisRequests('ring').length === sideRings
        && analysisRequests('corridor').length === sideCorridors,
        sideInfo.line.retainedSide)
    await evaluate(`(() => {
        const radio = [...document.querySelectorAll('.analysis-params .el-radio-button')].find(el => el.textContent.includes('保留左侧'))
        radio?.querySelector('input')?.click()
    })()`)

    // ---------------- 3D 填充开关 ----------------
    // 右栏可滚动：先把开关滚进视口，再点原生 input（Element Plus 的 root click 在
    // 被底栏遮住时不会触发，input 的 change 是组件真正监听的事件）。
    await evaluate(`document.querySelector('.analysis-params .el-switch')?.scrollIntoView({ block: 'center' })`)
    await sleep(300)
    const toggle = await evaluate(`(() => {
        const input = document.querySelector('.analysis-params .el-switch input')
        if (!input) return false
        input.click()
        return true
    })()`)
    const disabled = await poll(`__geomine.section.info().enabled === false ? 1 : 0`, { timeout: 8000 })
    const disposed = await poll(`__geomine.section.info().built === null ? 1 : 0`, { timeout: 8000 })
    check('关闭 3D 填充开关释放网格', toggle === true && disabled === 1 && disposed === 1)
    await evaluate(`document.querySelector('.analysis-params .el-switch input')?.click()`)
    const rebuilt = await poll(`(() => { const i = __geomine.section.info(); return i.enabled && i.built?.objectCount === 8 ? 1 : 0 })()`, { timeout: 30000 })
    check('重新开启 3D 填充可用', rebuilt === 1, rebuilt === 1 ? '' : JSON.stringify(await evaluateJson('__geomine.section.info()')))

    // ---------------- 全屏 / 返回 ----------------
    const chartBefore = await evaluateJson(`(() => { const c = document.querySelector('.section-profile .profile-chart canvas'); return { w: c.width, h: c.height } })()`)
    const fullBtn = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.profile-toolbar button')].find(el => el.textContent.includes('全屏读图'))
        if (!b) return false
        b.click(); return true
    })()`)
    const fullscreen = await poll(`document.querySelector('.section-profile.fullscreen') ? 1 : 0`, { timeout: 5000 })
    await sleep(400)
    const chartFull = await evaluateJson(`(() => { const c = document.querySelector('.section-profile .profile-chart canvas'); return { w: c.width, h: c.height } })()`)
    check('全屏读图生效并放大图表', fullBtn === true && fullscreen === 1 && chartFull.w >= chartBefore.w && chartFull.h > chartBefore.h,
        `${chartBefore.w}×${chartBefore.h} → ${chartFull.w}×${chartFull.h}`)
    await screenshot('p1-1920-fullscreen')
    await evaluate(`(() => {
        const b = [...document.querySelectorAll('.profile-toolbar button')].find(el => el.textContent.includes('返回同屏'))
        b?.click()
    })()`)
    const back = await poll(`document.querySelector('.section-profile.fullscreen') ? 0 : 1`, { timeout: 5000 })
    check('全屏返回同屏', back === 1)

    // ---------------- PNG 导出 ----------------
    // 拦截导出锚点的点击，直接拿到 chart.getDataURL 的 PNG；再用页面内 canvas 解码，
    // 断言图中确有彩色环/孔（而不是一张空背景）。这比依赖 headless 下载目录更可靠。
    async function exportPng(label) {
        await evaluate(`(() => {
            window.__p1Png = null
            const create = document.createElement.bind(document)
            document.createElement = (tag, ...args) => {
                const el = create(tag, ...args)
                if (String(tag).toLowerCase() === 'a') {
                    const nativeClick = el.click.bind(el)
                    el.click = () => {
                        if (typeof el.href === 'string' && el.href.startsWith('data:image/png')) window.__p1Png = el.href
                        else nativeClick()
                    }
                }
                return el
            }
            const button = [...document.querySelectorAll('.profile-toolbar button')].find(el => el.textContent.includes('导出 PNG'))
            button?.click()
            document.createElement = create
            return true
        })()`)
        const dataUrl = await poll(`window.__p1Png && window.__p1Png.startsWith('data:image/png') ? window.__p1Png : 0`, { timeout: 20000 })
        if (!dataUrl) return null
        const buffer = Buffer.from(String(dataUrl).split(',')[1], 'base64')
        const file = path.join(DOWNLOAD_DIR, `${label}.png`)
        writeFileSync(file, buffer)
        const pngInfo = parsePngSize(buffer)
        const painted = await evaluate(`(async () => {
            const image = new Image()
            image.src = window.__p1Png
            await image.decode()
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const ctx = canvas.getContext('2d')
            ctx.drawImage(image, 0, 0)
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
            const colors = new Set()
            let nonBackground = 0
            for (let i = 0; i < data.length; i += 4) {
                const r = data[i], g = data[i + 1], b = data[i + 2]
                if (r + g + b > 60) nonBackground += 1
                colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4))
            }
            return { width: image.width, height: image.height, nonBackground, colors: colors.size }
        })()`)
        return { pngInfo, painted, file }
    }
    const png1920 = await exportPng('section-1920')
    check('1920 PNG 导出可解码', Boolean(png1920 && png1920.pngInfo && png1920.pngInfo.bytes > 15000),
        png1920?.pngInfo ? `${png1920.pngInfo.width}×${png1920.pngInfo.height} · ${png1920.pngInfo.bytes} bytes` : '未导出')
    check('1920 PNG 含环/孔与坐标轴像素',
        Boolean(png1920?.painted && png1920.painted.nonBackground > 5000 && png1920.painted.colors > 20),
        png1920?.painted ? `非背景像素 ${png1920.painted.nonBackground} · 颜色 ${png1920.painted.colors}` : '—')

    // ---------------- 书签 CRUD ----------------
    const bookmarkBefore = await evaluateJson('__geomine.bookmarks.list()')
    const suffix = String(Date.now()).slice(-6)
    const nameA = `P1 验收 A ${suffix}`
    const nameB = `P1 验收 B ${suffix}`
    async function saveBookmark(name) {
        await evaluate(`(() => {
            const input = document.querySelector('.bookmark-panel .bm-save input')
            if (!input) return false
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
            setter.call(input, ${JSON.stringify(name)})
            input.dispatchEvent(new Event('input', { bubbles: true }))
            return true
        })()`)
        await sleep(150)
        await evaluate(`document.querySelector('.bookmark-panel .bm-save-btn')?.click()`)
        return poll(`__geomine.bookmarks.list().some(item => item.name === ${JSON.stringify(name)}) ? 1 : 0`, { timeout: 20000 })
    }
    // 线 A = Golden；线 B = 向北平移 100 m（后端实测 8 对象 / 29 环，仍有填充面）
    const ringsForBookmarks = analysisRequests('ring').length
    await setEngineeringLine(EXPECTED.a, EXPECTED.b, 300)
    await waitNetworkCount('ring', ringsForBookmarks + 1)
    await poll(`(() => { const line = __geomine.section.info().line; return Math.abs(line.b.y - ${EXPECTED.b.y}) < 1e-6 ? 1 : 0 })()`, { timeout: 20000 })
    await sleep(300)
    const savedA = await saveBookmark(nameA)
    const lineBB = { x: EXPECTED.b.x, y: EXPECTED.b.y + 100 }
    const ringsB = analysisRequests('ring').length
    await setEngineeringLine(EXPECTED.a, lineBB, 300)
    await waitNetworkCount('ring', ringsB + 1)
    await poll(`(() => { const line = __geomine.section.info().line; return Math.abs(line.b.y - ${lineBB.y}) < 1e-6 ? 1 : 0 })()`, { timeout: 20000 })
    await sleep(300)
    const savedB = await saveBookmark(nameB)
    const listAfterSave = await evaluateJson('__geomine.bookmarks.list()')
    check('面板保存两条不同线（Java 书签）',
        savedA === 1 && savedB === 1 && listAfterSave.length === bookmarkBefore.length + 2,
        `${bookmarkBefore.length} → ${listAfterSave.length}`)

    async function restoreBookmark(name) {
        await evaluate(`(() => {
            const button = [...document.querySelectorAll('.bookmark-panel .bm-main')].find(el => el.textContent.includes(${JSON.stringify(name)}))
            button?.click()
        })()`)
    }
    await restoreBookmark(nameA)
    const restoredA = await poll(`(() => { const line = __geomine.section.info().line; return Math.abs(line.b.y - ${EXPECTED.b.y}) < 1e-6 && Math.abs(line.b.x - ${EXPECTED.b.x}) < 1e-6 ? JSON.stringify(line) : 0 })()`, { timeout: 20000 })
    await restoreBookmark(nameB)
    const restoredB = await poll(`(() => { const line = __geomine.section.info().line; return Math.abs(line.b.y - ${lineBB.y}) < 1e-6 ? JSON.stringify(line) : 0 })()`, { timeout: 20000 })
    check('书签 A 恢复 Golden 端点', Boolean(restoredA), restoredA || '未恢复')
    check('书签 B 恢复第二条线', Boolean(restoredB), restoredB || '未恢复')

    // 删除只移除目标（走 Java DELETE）
    const idA = listAfterSave.find(item => item.name === nameA)?.id
    const idB = listAfterSave.find(item => item.name === nameB)?.id
    await evaluate(`__geomine.bookmarks.remove(${JSON.stringify(idA)})`)
    await poll(`__geomine.bookmarks.list().some(item => item.name === ${JSON.stringify(nameA)}) ? 0 : 1`, { timeout: 20000 })
    const afterDeleteA = await evaluateJson('__geomine.bookmarks.list()')
    check('删除 A 只移除目标', !afterDeleteA.some(item => item.name === nameA) && afterDeleteA.some(item => item.name === nameB))
    await evaluate(`__geomine.bookmarks.remove(${JSON.stringify(idB)})`)
    await poll(`__geomine.bookmarks.list().some(item => item.name === ${JSON.stringify(nameB)}) ? 0 : 1`, { timeout: 20000 })
    const afterDeleteAll = await evaluateJson('__geomine.bookmarks.list()')
    check('清理两条临时书签', afterDeleteAll.length === bookmarkBefore.length)
    // 恢复 Golden 线给业主走查
    const ringsFinal = analysisRequests('ring').length
    await setEngineeringLine(EXPECTED.a, EXPECTED.b, 300)
    await waitNetworkCount('ring', ringsFinal + 1)
    await poll(`(() => __geomine.section.info().corridor?.corridorHalfWidthM === 300)()`, { timeout: 20000 })

    // ---------------- 1280×800 ----------------
    await setViewport(1280, 800)
    await openWorkspace()
    const panel1280 = await enterSectionViaVisibleControls()
    check('1280 剖面面板就绪', Boolean(panel1280), panel1280 ? 'ok' : '超时')
    const info1280 = await assertSectionData(panel1280, '1280')
    assertTwinPosts('1280 首屏')
    const layout1280 = await evaluateJson(`(() => {
        const canvas = document.querySelector('.section-profile .profile-chart canvas')
        return { overflowX: document.documentElement.scrollWidth > innerWidth, canvas: canvas ? { w: canvas.width, h: canvas.height } : null }
    })()`)
    check('1280 无横向溢出', !layout1280.overflowX)
    check('1280 剖面 canvas 有尺寸', Boolean(layout1280.canvas && layout1280.canvas.w > 100 && layout1280.canvas.h > 40),
        layout1280.canvas ? `${layout1280.canvas.w}×${layout1280.canvas.h}` : '缺失')

    // 右栏是可滚动面板：滚到控件处再用 elementFromPoint 证明它真的能点到。
    async function probeClickable(text) {
        const found = await evaluate(`(() => {
            const button = [...document.querySelectorAll('.analysis-params button, .profile-toolbar button')].find(el => el.textContent.includes(${JSON.stringify(text)}))
            button?.scrollIntoView({ block: 'center' })
            return Boolean(button)
        })()`)
        await sleep(250)
        const state = await evaluateJson(`(() => {
            const button = [...document.querySelectorAll('.analysis-params button, .profile-toolbar button')].find(el => el.textContent.includes(${JSON.stringify(text)}))
            if (!button) return { found: false }
            const rect = button.getBoundingClientRect()
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            return {
                found: true,
                disabled: button.disabled,
                inside: rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth,
                clickable: Boolean(hit && (hit === button || button.contains(hit))),
            }
        })()`)
        return { text, found, ...state }
    }
    const probes1280 = []
    for (const text of ['重算剖面', '重新选两点', '取样虚拟孔']) probes1280.push(await probeClickable(text))
    check('1280 右侧控制可滚动到并点击',
        probes1280.every(item => item.found && item.inside && !item.disabled && item.clickable),
        probes1280.filter(item => !(item.found && item.inside && item.clickable)).map(item => item.text).join(' / ') || 'ok')
    await screenshot('p1-1280-section-dock')

    // 1280 上全屏与 PNG 再验证一次
    await evaluate(`(() => { const b = [...document.querySelectorAll('.profile-toolbar button')].find(el => el.textContent.includes('全屏读图')); b?.click() })()`)
    const full1280 = await poll(`document.querySelector('.section-profile.fullscreen') ? 1 : 0`, { timeout: 5000 })
    check('1280 全屏读图可进入', full1280 === 1)
    await screenshot('p1-1280-fullscreen')
    await evaluate(`(() => { const b = [...document.querySelectorAll('.profile-toolbar button')].find(el => el.textContent.includes('返回同屏')); b?.click() })()`)
    const png1280 = await exportPng('section-1280')
    check('1280 PNG 导出可解码', Boolean(png1280 && png1280.pngInfo),
        png1280?.pngInfo ? `${png1280.pngInfo.width}×${png1280.pngInfo.height} · ${png1280.pngInfo.bytes} bytes` : '未导出')

    // ---------------- 证据落盘 ----------------
    const evidence = {
        page: PAGE,
        viewport: { base: '1920x1080', secondary: '1280x800' },
        expected: EXPECTED,
        checks,
        network: [...network.values()],
        section1920: info1920,
        section1280: info1280,
        screenshots: readdirSync(OUT_DIR).filter(name => name.endsWith('.png')),
        downloads: readdirSync(DOWNLOAD_DIR),
    }
    writeFileSync(path.join(OUT_DIR, 'assertions.json'), JSON.stringify(evidence, null, 2))
    const failed = checks.filter(item => !item.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    if (failed.length) console.log(failed.map(item => ` - ${item.name}`).join('\n'))
    process.exitCode = failed.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT_DIR, 'assertions.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
