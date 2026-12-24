/**
 * P6e 验收：其余分析工具的同屏反馈与联动（三轴剖切 / 沉陷阶段 / 虚拟孔 / 测量 / 层显隐联动）。
 *
 * 前置：Java 18080（project 7 / version 7）+ 交付前端 5185（--mode java）保持运行。
 * 运行：node tools/verify-p6-tools.mjs
 * 证据：docs/v2-p6-redesign/p6e/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P6E_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6E_CDP_PORT || 9398)
const BASE = process.env.P6E_BASE || 'http://localhost:5185'
const JAVA = process.env.P6E_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P6E_PROJECT_ID || '7'
const VERSION_ID = process.env.P6E_VERSION_ID || '7'
const ADMIN_USER = process.env.P6E_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.P6E_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6e')
const PAGE = mode => `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}${mode ? `&mode=${mode}` : ''}&remote=1`

const GOLDEN = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    corridorHalfWidthM: 300,
    sProbe: 6400,
}
const CLIP_CASES = {
    x: { world: 'x', eng: 37428192.485, layers: 8, loops: 31, tris: 4811 },
    y: { world: 'z', eng: 4300064.085, layers: 8, loops: 25, tris: 5845 },
    z: { world: 'y', eng: 1150.91, layers: 8, loops: 42, tris: 6005 },
}
const VIRTUAL_MIDPOINT = { x: 37428072.485, y: 4300144.085 }

mkdirSync(OUT_DIR, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}
const near = (a, b, tol = 1e-6) => typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol
const round = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : null)

// ==================== Java 独立复算 ====================
let javaToken = ''
async function javaLogin() {
    const res = await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    })
    const body = await res.json()
    if (!res.ok || !body?.data?.accessToken) throw new Error(`Java 登录失败 HTTP ${res.status}`)
    javaToken = body.data.accessToken
}
async function javaFetchJson(pathname, options = {}) {
    const res = await fetch(`${JAVA}${pathname}`, {
        ...options,
        headers: { Authorization: `Bearer ${javaToken}`, 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    })
    if (!res.ok) throw new Error(`Java ${options.method || 'GET'} ${pathname} HTTP ${res.status}`)
    return (await res.json()).data
}
async function javaProfile(stage, layer, line = { a: GOLDEN.a, b: GOLDEN.b }) {
    const params = new URLSearchParams({
        ax: line.a.x, ay: line.a.y, bx: line.b.x, by: line.b.y,
        stage: String(stage), layer, samples: '201',
    })
    return javaFetchJson(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/settlement-fields/1/profile?${params.toString()}`)
}
async function javaVirtual(point) {
    return javaFetchJson(`/projects/${PROJECT_ID}/analysis/virtual-borehole`, {
        method: 'POST',
        body: JSON.stringify({ modelVersionId: VERSION_ID, point, useResourceBoreholes: true }),
    })
}

// ==================== CDP ====================
const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const consoleLogs = []
const network = { all: [], requests: [] }
const screenshots = []

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) {
        throw new Error(`eval failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 220)}`)
    }
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAwaitJson = async expression => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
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
async function screenshot(name, clip = null) {
    const params = { format: 'png' }
    if (clip) params.clip = { ...clip, scale: 1 }
    const shot = await send('Page.captureScreenshot', params)
    const file = path.join(OUT_DIR, `${name}.png`)
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
    screenshots.push(`${name}.png`)
    return file
}
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}
async function mouseMove(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
}
async function mouseClick(x, y) {
    await mouseMove(x, y)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(80)
}
async function pressEscape() {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}
async function waitBridge(timeout = 45000) {
    return poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout })
}
async function waitStrata(timeout = 120000) {
    return poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout })
}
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
const SET_INPUT = `(input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
}`
async function echartsOption(selector) {
    return evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: '未找到 echarts' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector(${JSON.stringify(selector)})
        const inst = dom && getInstance ? getInstance(dom) : null
        if (!inst) return { error: '未取到图表实例' }
        return inst.getOption()
    })()`)
}
async function chartPixel(selector, point, converter = 'grid') {
    return evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return null
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector(${JSON.stringify(selector)})
        const inst = dom && getInstance ? getInstance(dom) : null
        if (!inst) return null
        const px = ${converter === 'grid'
            ? `inst.convertToPixel({ gridIndex: 0 }, ${JSON.stringify(point)})`
            : `inst.convertToPixel(${JSON.stringify(converter)}, ${JSON.stringify(point)})`}
        if (!Array.isArray(px)) return null
        const rect = dom.getBoundingClientRect()
        return { x: Math.round(rect.left + px[0]), y: Math.round(rect.top + px[1]) }
    })()`)
}
function javaRequests(kind) {
    return network.requests.filter(item => item.url.includes(`/java-api/v1/`) && (
        kind === 'section' ? /\/analysis\/section(-boreholes)?(\?|$)/.test(item.url)
            : kind === 'virtual' ? /\/analysis\/virtual-borehole(\?|$)/.test(item.url)
                : kind === 'profile' ? /\/settlement-fields\/[^/]+\/profile\?/.test(item.url)
                    : kind === 'settlement-fields' ? /\/settlement-fields\//.test(item.url) : false))
}
async function navigate(mode, width = 1920, height = 1080) {
    await setViewport(width, height)
    await send('Page.navigate', { url: PAGE(mode) })
    const ready = await waitBridge()
    await waitStrata()
    return ready
}

// ==================== 主流程 ====================
let exitCode = 0
const evidence = {
    startedAt: new Date().toISOString(),
    base: BASE, java: JAVA,
    projectId: PROJECT_ID, versionId: VERSION_ID,
    javaExpected: {},
    clip: {}, settlement: {}, virtual: {}, measure: {}, linkage: {}, layout: {},
    screenshots, checks, failures: [],
}

try {
    // ---------- 0) Java 独立复算 ----------
    await javaLogin()
    const javaProfiles = {}
    for (let stage = 0; stage < 4; stage += 1) {
        javaProfiles[stage] = await javaProfile(stage, 'L01')
    }
    evidence.javaExpected.profiles = Object.fromEntries(Object.entries(javaProfiles).map(([stage, p]) => [stage, {
        layer: p.layer, stageIndex: p.stageIndex, lengthM: p.lengthM, points: p.points.length,
        minDzM: p.minDzM, maxAbsDzM: p.maxAbsDzM,
        mid: p.points[Math.floor(p.points.length / 2)],
    }]))
    check('Java 四期 profile 可读取（0/3/6/12 月，201 点）',
        Object.values(javaProfiles).every(p => p.points.length === 201 && p.layer === 'L01')
        && near(javaProfiles[3].points[100].dz, -2.360522747039795, 1e-6)
        && near(javaProfiles[0].points[100].dz, 0, 1e-9),
        JSON.stringify([0, 1, 2, 3].map(stage => ({ min: round(javaProfiles[stage].minDzM, 3), mid: round(javaProfiles[stage].points[100].dz, 3) }))))
    const javaVb = await javaVirtual(VIRTUAL_MIDPOINT)
    evidence.javaExpected.virtual = {
        usedNeighbors: javaVb.usedNeighbors, nearest: javaVb.neighbors[0],
        coal: javaVb.layers.find(layer => layer.layerName === '煤3-1'),
    }
    check('Java 虚拟孔复算（8 邻孔 / J707 186.95 m / 煤3-1 104.83-108.08 / 3.24）',
        javaVb.usedNeighbors === 8 && javaVb.neighbors[0].code === 'J707'
        && near(javaVb.neighbors[0].distanceM, 186.95, 0.01)
        && (() => { const c = javaVb.layers.find(l => l.layerName === '煤3-1'); return c.topDepthM === 104.83 && c.bottomDepthM === 108.08 && c.thicknessM === 3.24 })(),
        `${javaVb.neighbors[0].code} ${javaVb.neighbors[0].distanceM}`)

    await sleep(1200)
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
        if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
            consoleLogs.push(`${message.params.type}: ${message.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
        }
        if (message.method === 'Runtime.exceptionThrown') {
            consoleLogs.push(`EX: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
        }
        if (message.method === 'Network.requestWillBeSent') {
            const req = message.params.request
            network.all.push(req.url)
            if (req.url.includes('/java-api/')) {
                network.requests.push({ url: req.url, method: req.method, postData: req.postData || null, at: Date.now() })
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    // 可注入的 profile 延迟（验证「本期采样中」与当前优先）
    await evaluate(`(() => {
        if (window.__p6eOrigFetch) return true
        const orig = window.fetch.bind(window)
        window.__p6eOrigFetch = orig
        window.__p6eDelay = null
        window.fetch = async (...args) => {
            const url = String(args[0]?.url ?? args[0] ?? '')
            const delay = window.__p6eDelay
            if (delay && url.includes(delay.match || '/profile?')) {
                await new Promise(resolve => setTimeout(resolve, delay.ms || 500))
            }
            return orig(...args)
        }
        return true
    })()`)

    // ---------- 1) 打开工作台 + 版本统计基线 ----------
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: PAGE('') })
    const bridgeReady = await waitBridge()
    check('工作台与远程桥就绪（1920）', bridgeReady === 1)
    const strataReady = await waitStrata()
    check('8 个正式地层对象加载完成', strataReady === 1, `models=${await evaluate('__geomine.info().models.length')}`)
    await clickModule('统计')
    await poll(`__geomine.statistics.info().loaded === true ? 1 : 0`, { timeout: 60000 })
    await sleep(300)
    const statsBaseline = await evaluateJson(`(() => {
        const d = __geomine.statistics.info()
        return { loaded: d.loaded, source: d.source, kpis: d.kpis, sourceVersion: d.sourceVersion }
    })()`)
    check('版本统计基线已加载（全量 RESOURCE，182 孔 / 3268 段 / 8 对象）',
        statsBaseline.loaded === true && statsBaseline.kpis.boreholes === 182 && statsBaseline.kpis.segments === 3268
        && statsBaseline.kpis.strataObjects === 8,
        JSON.stringify(statsBaseline.kpis))
    evidence.statsBaseline = statsBaseline

    // ---------- 2) 三轴剖切：采样点 / 构建顺序 / 回切 / 失效 ----------
    network.requests.length = 0
    await clickModule('分析')
    await sleep(250)
    await clickTask('实时三轴剖切')
    const clipPanelReady = await poll(`document.querySelector('.clip-result-panel') && document.querySelector('.clip-samples-chart canvas') ? 1 : 0`, { timeout: 15000 })
    check('三轴剖切底栏结果面板与阶梯图挂载', clipPanelReady === 1)
    const clipStart = await poll(`__geomine.clip.info().enabled && __geomine.clip.info().capInfo ? 1 : 0`, { timeout: 15000 })
    check('轴切打开且封口管线就绪', clipStart === 1)
    await screenshot('1920-clip-panel')

    const axisSamples = {}
    for (const axis of ['x', 'y', 'z']) {
        const def = CLIP_CASES[axis]
        const clicked = await evaluate(`(() => {
            const btn = [...document.querySelectorAll('.clip-panel .axis-tabs button')]
                .find(el => (el.textContent || '').trim().startsWith(${JSON.stringify(axis.toUpperCase())}))
            if (!btn) return false
            btn.click(); return true
        })()`)
        await sleep(250)
        // 与交付线 P2 硬断言同配置：三轴均取「负向 ≤」（X/Y/Z → 31/25/42 环，4811/5845/6005 三角）
        await evaluate(`(() => {
            const radio = [...document.querySelectorAll('.clip-panel .el-radio-button')]
                .find(el => (el.textContent || '').includes('负向 ≤'))
            radio?.querySelector('input')?.click()
            return true
        })()`)
        await sleep(350)
        await evaluate(`__geomine.clip.clearSamples()`)
        // 通过面板工程坐标输入定位（含工程↔世界换算）
        const beforeWorld = await evaluate('__geomine.handles.clipTool.getPosition()')
        await evaluate(`(() => {
            const input = document.querySelector('.clip-panel input[aria-label="剖切位置"]')
            if (!input) return false
            const setInput = ${SET_INPUT}
            setInput(input, ${JSON.stringify(String(def.eng))})
            return true
        })()`)
        await poll(`Math.abs(__geomine.handles.clipTool.getPosition() - ${JSON.stringify(beforeWorld)}) > 1e-9 ? 1 : 0`, { timeout: 8000 })
        const built = await poll(`(() => {
            const c = __geomine.clip.info()
            return c.enabled && !c.building && c.applied && c.applied.axis === ${JSON.stringify(def.world)}
                && Math.abs(c.applied.engPosition - ${JSON.stringify(def.eng)}) < 1e-3
                && c.applied.triangleCount > 0 ? 1 : 0
        })()`, { timeout: 30000 })
        const info = await evaluateJson(`__geomine.clip.info()`)
        const sample = info.samples.find(item => Math.abs(item.engPosition - def.eng) < 1e-3)
        const dom = await evaluateJson(`(() => {
            const el = document.querySelector('.clip-result-panel')
            return el ? {
                axis: el.dataset.axis, keep: el.dataset.keepSide, target: el.dataset.targetEng,
                applied: el.dataset.appliedEng, layers: el.dataset.appliedLayers,
                loops: el.dataset.capLoops, tris: el.dataset.capTriangles,
                building: el.dataset.building, samples: Number(el.dataset.sampleCount),
                sideText: el.querySelector('.clip-side')?.innerText || '',
                chart: Boolean(el.querySelector('.clip-samples-chart canvas')),
            } : null
        })()`)
        check(`${axis.toUpperCase()} 轴工程位置 ${def.eng} m → 封口 ${def.loops} 环 / ${def.tris} 三角 / 8 层`,
            clicked === true && built === 1 && Boolean(sample)
            && sample.layerCount === def.layers && sample.loopCount === def.loops && sample.triangleCount === def.tris
            && info.applied.loopCount === def.loops && info.applied.triangleCount === def.tris
            && info.applied.layerCount === def.layers && Math.abs(info.applied.engPosition - def.eng) < 1e-3,
            `layers=${sample?.layerCount} loops=${sample?.loopCount} tris=${sample?.triangleCount} eng=${round(sample?.engPosition, 3)}`)
        check(`${axis.toUpperCase()} 轴右侧显示轴/保留侧/坐标/环数/三角数且阶梯点同步`,
            dom && dom.axis === axis.toUpperCase() && dom.keep.length > 0
            && Math.abs(Number(dom.applied) - def.eng) < 1e-3 && dom.layers === String(def.layers)
            && dom.loops === String(def.loops) && dom.tris === String(def.tris)
            && dom.samples === info.samples.length && dom.chart === true && dom.building === '0',
            JSON.stringify({ axis: dom?.axis, applied: dom?.applied, layers: dom?.layers, loops: dom?.loops, tris: dom?.tris, samples: dom?.samples }))

        // 工程坐标往返：+150 m 再回到原值 → 同一平面
        const planeBase = await evaluateJson(`(() => { const p = __geomine.handles.clipTool.getPlane(); return { normal: p.normal.toArray(), constant: p.constant } })()`)
        const precision = axis === 'z' ? 2 : 3
        const movedEng = Number((def.eng + 150).toFixed(precision))
        await evaluate(`(() => {
            const input = document.querySelector('.clip-panel input[aria-label="剖切位置"]')
            const setInput = ${SET_INPUT}
            setInput(input, ${JSON.stringify(String(movedEng))})
            return true
        })()`)
        await sleep(120)
        await poll(`(() => { const c = __geomine.clip.info(); return !c.building && c.applied && Math.abs(c.applied.engPosition - ${JSON.stringify(movedEng)}) < 1e-3 ? 1 : 0 })()`, { timeout: 20000 })
        const movedSample = (await evaluateJson('__geomine.clip.info()')).samples.find(item => Math.abs(item.engPosition - movedEng) < 1e-3)
        await evaluate(`(() => {
            const input = document.querySelector('.clip-panel input[aria-label="剖切位置"]')
            const setInput = ${SET_INPUT}
            setInput(input, ${JSON.stringify(String(def.eng))})
            return true
        })()`)
        await sleep(120)
        await poll(`(() => { const c = __geomine.clip.info(); return !c.building && c.applied && Math.abs(c.applied.engPosition - ${JSON.stringify(def.eng)}) < 1e-3 ? 1 : 0 })()`, { timeout: 20000 })
        const planeRestored = await evaluateJson(`(() => { const p = __geomine.handles.clipTool.getPlane(); return { normal: p.normal.toArray(), constant: p.constant } })()`)
        check(`${axis.toUpperCase()} 轴位置往返后平面相同且实点记录`,
            Boolean(movedSample) && near(planeBase.constant, planeRestored.constant, 1e-5)
            && planeBase.normal.every((value, index) => Math.abs(value - planeRestored.normal[index]) <= 1e-6),
            `Δconstant=${Math.abs(planeBase.constant - planeRestored.constant).toExponential(2)} samples=${(await evaluateJson('__geomine.clip.info()')).samples.length}`)
        axisSamples[axis] = { sample, dom, movedSample }
    }
    evidence.clip.axisSamples = axisSamples
    await screenshot('1920-clip-samples')

    // 构建中不写 0：直接改目标后立刻观察 pending / applied / samples
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.clip-panel .axis-tabs button')].find(el => (el.textContent || '').trim().startsWith('X'))
        btn?.click(); return true
    })()`)
    await sleep(200)
    await evaluate(`__geomine.clip.seekEngineering(${CLIP_CASES.x.eng})`)
    await poll(`(() => { const c = __geomine.clip.info(); return !c.building && Math.abs((c.applied?.engPosition ?? -1) - ${CLIP_CASES.x.eng}) < 1e-3 ? 1 : 0 })()`, { timeout: 20000 })
    const targetEngPending = CLIP_CASES.x.eng + 60
    const pendingProbe = await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.store
        const origin = store.coordinateOrigin
        const axis = store.toolState.clipAxis
        const world = axis === 'x' ? ${targetEngPending} - origin.x : axis === 'z' ? origin.y - ${targetEngPending} : (${targetEngPending} - origin.z) * store.verticalScale
        const before = __geomine.clip.info()
        store.setClipHeight(world)
        await new Promise(resolve => setTimeout(resolve, 12))
        const during = __geomine.clip.info()
        const domDuring = (() => {
            const el = document.querySelector('.clip-result-panel')
            return { building: el?.dataset.building, layers: el?.dataset.appliedLayers, applied: el?.dataset.appliedEng }
        })()
        await new Promise(resolve => setTimeout(resolve, 500))
        const after = __geomine.clip.info()
        return {
            before: { eng: before.applied?.engPosition, layers: before.applied?.layerCount, samples: before.samples.length },
            during: { building: during.building, pendingEng: during.pending?.engPosition, appliedEng: during.applied?.engPosition, appliedLayers: during.applied?.layerCount, samples: during.samples.length, targetHasSample: during.samples.some(s => Math.abs(s.engPosition - ${targetEngPending}) < 1e-3), domDuring },
            after: { building: after.building, appliedEng: after.applied?.engPosition, appliedLayers: after.applied?.layerCount, appliedTris: after.applied?.triangleCount, samples: after.samples.length },
        }
    })()`)
    evidence.clip.pendingProbe = pendingProbe
    check('构建中登记 pending 且不写 0（旧 applied 保留、目标点未提前落点）',
        pendingProbe.during.building === true
        && near(pendingProbe.during.pendingEng, targetEngPending, 1e-2)
        && pendingProbe.during.appliedLayers > 0
        && pendingProbe.during.targetHasSample === false
        && Math.abs(pendingProbe.during.appliedEng - targetEngPending) > 1
        && pendingProbe.during.domDuring.building === '1' && pendingProbe.during.domDuring.layers !== '',
        JSON.stringify(pendingProbe.during))
    check('构建完成后才落实目标实点（层数/三角数 > 0）',
        pendingProbe.after.building === false
        && near(pendingProbe.after.appliedEng, targetEngPending, 1e-2)
        && pendingProbe.after.appliedLayers === 8 && pendingProbe.after.appliedTris > 0
        && pendingProbe.after.samples === pendingProbe.before.samples + 1,
        JSON.stringify(pendingProbe.after))

    // 滑块与播放共用目标线；播放中点击实点暂停并回切
    await evaluate(`__geomine.clip.seekEngineering(37428192.485)`)
    await poll(`(() => { const c = __geomine.clip.info(); return !c.building && Math.abs((c.applied?.engPosition ?? -1) - 37428192.485) < 1e-3 ? 1 : 0 })()`, { timeout: 20000 })
    await evaluate(`__geomine.clip.clearSamples()`)
    const sweepSetup = await evaluateAwaitJson(`(async () => {
        const origin = __geomine.handles.store.coordinateOrigin
        const startWorld = 120
        const endWorld = 520
        const stepWorld = 80
        __geomine.handles.animationStore.configureClip({ start: startWorld, end: 1000, step: stepWorld, current: startWorld, resetValue: startWorld })
        __geomine.handles.store.setClipHeight(startWorld)
        return __geomine.animation.sweep()
    })()`)
    await evaluate(`__geomine.animation.playSweep()`)
    const moving = await poll(`(() => {
        const s = __geomine.animation.sweep(); const c = __gm()
        return s.playing && s.steps >= 1 ? JSON.stringify({ sweep: s, clip: c }) : 0
    })()`.replace('__gm()', '__geomine.clip.info()'), { timeout: 5000, interval: 60 })
    const movingState = moving ? JSON.parse(moving) : null
    check('播放扫掠：滑块/播放共用目标线（sweep.current === clipHeight）且实点随构建增长',
        Boolean(movingState) && near(movingState.sweep.current, movingState.clip.target.worldPosition, 1e-6)
        && movingState.clip.playing !== false,
        movingState ? `steps=${movingState.sweep.steps} current=${round(movingState.sweep.current, 2)} playing=${movingState.sweep.playing}` : '未观察到播放')
    // 播放中点击实点：暂停并回切
    await poll(`(() => { const c = __geomine.clip.info(); return c.samples.length > 0 && c.applied && c.applied.triangleCount > 0 ? 1 : 0 })()`, { timeout: 4000, interval: 40 })
    await sleep(80)
    const clickTarget = await evaluateAwaitJson(`(async () => {
        const info = __geomine.clip.info()
        const sample = info.samples[0]
        if (!sample) return { error: 'no sample', info }
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: 'no echarts url' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector('.clip-samples-chart')
        const inst = getInstance && getInstance(dom)
        if (!inst) return { error: 'no instance' }
        let px = inst.convertToPixel({ seriesIndex: 1 }, [sample.engPosition, sample.layerCount])
        if (!Array.isArray(px)) px = inst.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [sample.engPosition, sample.layerCount])
        if (!Array.isArray(px)) return { error: 'no pixel', sample }
        const rect = dom.getBoundingClientRect()
        return { x: Math.round(rect.left + px[0]), y: Math.round(rect.top + px[1]), sample, playing: __geomine.animation.sweep().playing }
    })()`)
    evidence.clip.clickTarget = clickTarget

    let afterSampleClick = null
    if (clickTarget) {
        await mouseClick(clickTarget.x, clickTarget.y)
        await sleep(250)
        afterSampleClick = await evaluateJson(`(() => { const c = __geomine.clip.info(); return { playing: __geomine.animation.sweep().playing, targetEng: c.target.engPosition, appliedEng: c.applied?.engPosition, building: c.building } })()`)
    }
    check('点击实点：暂停播放并回切到该实点平面',
        Boolean(clickTarget) && afterSampleClick && afterSampleClick.playing === false
        && near(afterSampleClick.targetEng, clickTarget.sample.engPosition, 1e-3),
        JSON.stringify({ click: clickTarget && { eng: round(clickTarget.sample.engPosition, 3), playing: clickTarget.playing }, after: afterSampleClick }))
    await poll(`__geomine.animation.sweep().playing === false && !__geomine.clip.info().building ? 1 : 0`, { timeout: 15000 })

    // 封口关闭仅报位置（不写 0，不追加采样点）
    await evaluate(`(() => { const input = document.querySelector('.clip-panel input[aria-label="封口显示"]') || [...document.querySelectorAll('.clip-panel .el-switch input')][1]; input?.click(); return true })()`)
    await poll(`__geomine.clip.info().capEnabled === false ? 1 : 0`, { timeout: 5000 })
    await evaluate(`__geomine.clip.seekEngineering(37428192.485)`)
    await sleep(350)
    const capOff = await evaluateJson(`__geomine.clip.info()`)
    const capOffDom = await evaluateJson(`(() => {
        const el = document.querySelector('.clip-result-panel')
        return el ? {
            capEnabled: el.dataset.capEnabled, layers: el.dataset.appliedLayers,
            loops: el.dataset.capLoops, tris: el.dataset.capTriangles,
            appliedEng: el.dataset.appliedEng, samples: Number(el.dataset.sampleCount),
            side: el.querySelector('[data-testid="clip-cap-card"]')?.innerText || '',
        } : null
    })()`)
    check('封口关闭仅报位置：层数/环数/三角数为空、不写 0、不追加采样点',
        capOff.capEnabled === false && capOff.applied?.capEnabled === false
        && capOff.applied.layerCount === null && capOff.applied.triangleCount === null
        && near(capOff.applied.engPosition, 37428192.485, 1e-3)
        && capOff.samples.length === 0 && Boolean(capOffDom)
        && capOffDom.capEnabled === '0' && capOffDom.layers === '' && capOffDom.loops === '' && capOffDom.tris === ''
        && capOffDom.side.includes('仅报位置') && capOffDom.samples === 0
        && near(Number(capOffDom.appliedEng), 37428192.485, 1e-3),
        JSON.stringify({ applied: capOff.applied && { eng: round(capOff.applied.engPosition, 3), layers: capOff.applied.layerCount }, dom: capOffDom }))
    // 封口关闭时位置仍随目标变化
    await evaluate(`__geomine.clip.seekEngineering(37428312.485)`)
    await sleep(250)
    const capOffMoved = await evaluateJson(`__geomine.clip.info()`)
    check('封口关闭时移动目标仍仅报位置（工程坐标更新）',
        near(capOffMoved.applied.engPosition, 37428312.485, 1e-3) && capOffMoved.applied.triangleCount === null && capOffMoved.samples.length === 0,
        `appliedEng=${round(capOffMoved.applied?.engPosition, 3)}`)
    // 重新打开封口 → 完成后才落点
    await evaluate(`(() => { const input = document.querySelector('.clip-panel input[aria-label="封口显示"]') || [...document.querySelectorAll('.clip-panel .el-switch input')][1]; input?.click(); return true })()`)
    await poll(`(() => { const c = __geomine.clip.info(); return c.capEnabled && !c.building && c.applied?.triangleCount > 0 ? 1 : 0 })()`, { timeout: 20000 })
    const capOn = await evaluateJson(`__geomine.clip.info()`)
    check('重新开启封口后构建完成再写入读数与实点',
        capOn.samples.length === 1 && capOn.applied.layerCount === 8 && capOn.applied.triangleCount > 0,
        JSON.stringify({ samples: capOn.samples.length, applied: capOn.applied && { layers: capOn.applied.layerCount, tris: capOn.applied.triangleCount } }))

    // 切轴 / 改可见集合 / 改倍率使旧采样失效
    const axisBefore = await evaluateJson('__geomine.clip.info()')
    check('切轴前存在实点', axisBefore.samples.length > 0)
    await evaluate(`__geomine.clip.setAxis('y')`)
    await sleep(350)
    const afterAxis = await evaluateJson('__geomine.clip.info()')
    check('切轴使旧采样失效并重算新轴',
        afterAxis.axis === 'y' && afterAxis.samples.length <= 1 && afterAxis.samples.every(s => s.axis === 'y'),
        JSON.stringify({ axis: afterAxis.axis, samples: afterAxis.samples.length }))
    await poll(`!__geomine.clip.info().building && __geomine.clip.info().applied?.triangleCount > 0 ? 1 : 0`, { timeout: 20000 })
    await evaluate(`__geomine.clip.setAxis('x')`)
    await sleep(200)
    await evaluate(`__geomine.clip.seekEngineering(37428192.485)`)
    await poll(`(() => { const c = __geomine.clip.info(); return !c.building && Math.abs((c.applied?.engPosition ?? -1) - 37428192.485) < 1e-3 && c.samples.length > 0 ? 1 : 0 })()`, { timeout: 20000 })
    const beforeVis = await evaluateJson('__geomine.clip.info()')
    await evaluate(`__geomine.handles.store.setModelVisible('42', false)`)
    await sleep(350)
    const afterVis = await evaluateJson('__geomine.clip.info()')
    await poll(`!__geomine.clip.info().building && __geomine.clip.info().applied?.triangleCount > 0 ? 1 : 0`, { timeout: 20000 })
    const afterVisBuilt = await evaluateJson('__geomine.clip.info()')
    await evaluate(`__geomine.handles.store.setModelVisible('42', true)`)
    await sleep(300)
    await poll(`!__geomine.clip.info().building && __geomine.clip.info().applied?.triangleCount > 0 ? 1 : 0`, { timeout: 20000 })
    check('改可见集合使旧采样失效并按新可见集合重建',
        beforeVis.samples.length > 0 && afterVis.samples.length <= 1
        && afterVisBuilt.applied?.visibilitySignature !== beforeVis.applied?.visibilitySignature
        && afterVisBuilt.samples.length >= 1,
        `samples ${beforeVis.samples.length} → ${afterVis.samples.length} → ${afterVisBuilt.samples.length}`)

    await evaluate(`__geomine.clip.seekEngineering(37428192.485)`)
    await poll(`(() => { const c = __geomine.clip.info(); return !c.building && c.samples.length > 0 ? 1 : 0 })()`, { timeout: 20000 })
    const beforeScale = await evaluateJson('__geomine.clip.info()')
    await evaluate(`__geomine.setVerticalScale(10)`)
    await sleep(450)
    const afterScale = await evaluateJson('__geomine.clip.info()')
    await poll(`!__geomine.clip.info().building && __geomine.clip.info().applied?.triangleCount > 0 ? 1 : 0`, { timeout: 20000 })
    const afterScaleBuilt = await evaluateJson('__geomine.clip.info()')
    await evaluate(`__geomine.setVerticalScale(20)`)
    await sleep(350)
    await poll(`!__geomine.clip.info().building && __geomine.clip.info().applied?.triangleCount > 0 ? 1 : 0`, { timeout: 20000 })
    check('改竖向倍率使旧采样失效并重建',
        beforeScale.samples.length > 0 && afterScale.verticalScale === 10 && afterScale.samples.length <= 1
        && afterScaleBuilt.applied?.verticalScale === 10 && afterScaleBuilt.samples.length >= 1,
        `samples ${beforeScale.samples.length} → ${afterScale.samples.length} → ${afterScaleBuilt.samples.length}`)

    // 轴切不调用竖直勘探线 API / 不用三角数推面积
    const clipSectionCalls = javaRequests('section').length + javaRequests('virtual').length
    const clipNote = await evaluate(`document.querySelector('.clip-result-panel .clip-note')?.innerText || ''`)
    const clipAppliedKeys = Object.keys((await evaluateJson('__geomine.clip.info()')).applied || {})
    check('轴切全程不调用竖直勘探线/虚拟孔 API',
        clipSectionCalls === 0 && network.requests.every(item => !/\/analysis\/(section|virtual-borehole)/.test(item.url)),
        `section+virtual=${clipSectionCalls} requests=${network.requests.length}`)
    check('轴切不用三角数推算面积（无面积字段，明确标注）',
        !clipAppliedKeys.some(key => /area/i.test(key)) && clipNote.includes('不用于推算面积') && clipNote.includes('不调用竖直勘探线 API'),
        clipNote.slice(0, 80))
    evidence.clip.capOff = capOff
    evidence.clip.capOn = { samples: capOn.samples.length, applied: capOn.applied }
    evidence.clip.network = network.requests.slice()
    await screenshot('1920-clip-final')


    // ---------- 3) 沉陷阶段：四期自动采样 / 缓存预取 / 曲线与游标 / 只改显示 ----------
    network.requests.length = 0
    await navigate('settlement')
    await poll(`__geomine.settlement.info().capability === 'ready' ? 1 : 0`, { timeout: 60000 })
    check('沉陷能力就绪（Java 清单 + GPU 浮点纹理）',
        await evaluate(`__geomine.settlement.info().capability === 'ready' && __geomine.handles.settlementStore.gpuState === 'supported'`) === true)
    const settlePanelReady = await poll(`document.querySelector('.settlement-panel') ? 1 : 0`, { timeout: 10000 })
    check('沉陷右栏面板挂载', settlePanelReady === 1)
    await evaluate(`__geomine.settlement.enable(true)`)
    await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 120000 })
    await poll(`__geomine.handles.settlementStore.profile ? 1 : 0`, { timeout: 30000 })
    const prefetchDone = await evaluateAwaitJson(`__geomine.settlement.waitPrefetch(8000)`)
    const settleFirst = await evaluateJson(`__geomine.settlement.info()`)
    evidence.settlement.info = {
        stageIndex: settleFirst.stageIndex, layerCode: settleFirst.layerCode,
        availableLayers: settleFirst.availableLayers,
        profileSummary: settleFirst.profileSummary,
        profileCache: settleFirst.profileCache, prefetch: settleFirst.prefetch,
    }
    check('开启后按有效 A/B（B—B′）自动取样当前期（stage=3, L01, samples=201）',
        settleFirst.enabled && settleFirst.stageIndex === 3
        && settleFirst.profileSummary?.layer === 'L01' && settleFirst.profileSummary?.stageIndex === 3
        && settleFirst.profileSummary?.lengthM === 12800 && settleFirst.profileSummary?.sampleCount === 201
        && near(settleFirst.profileSummary?.minDzM, javaProfiles[3].minDzM, 1e-6)
        && near(settleFirst.profileSummary?.maxAbsDzM, javaProfiles[3].maxAbsDzM, 1e-6),
        JSON.stringify(settleFirst.profileSummary))
    const profileReq = javaRequests('profile')
    const firstProfileReq = profileReq[0]
    const firstProfileUrl = firstProfileReq?.url || ''
    check('profile 请求参数正确（ax/ay/bx/by、stage 索引、layer、samples=201；当前期优先）',
        profileReq.length >= 4 && firstProfileUrl.includes('stage=3')
        && firstProfileUrl.includes('layer=L01') && firstProfileUrl.includes('samples=201')
        && firstProfileUrl.includes(`ax=${GOLDEN.a.x}`) && firstProfileUrl.includes(`ay=${GOLDEN.a.y}`)
        && firstProfileUrl.includes(`bx=${GOLDEN.b.x}`) && firstProfileUrl.includes(`by=${GOLDEN.b.y}`),
        firstProfileUrl.replace(/^.*\/profile\?/, ''))
    const cacheKeys = settleFirst.profileCache.keys
    const goldenLineKey = `${GOLDEN.a.x},${GOLDEN.a.y},${GOLDEN.b.x},${GOLDEN.b.y}`
    const cachedStages = [0, 1, 2, 3].map(stage => cacheKeys.find(key => key.includes(goldenLineKey) && key.endsWith(`|L01|${stage}`)))
    const hashKey = settleFirst.profileCache.keys[0]?.split('|')[0] || ''
    check('四期曲线按场哈希+线+层+期缓存（当前优先，空闲预取其余三期）',
        prefetchDone.ok === true && settleFirst.profileCache.entries >= 4
        && cachedStages.every(Boolean) && settleFirst.profileCache.prefetchRequests >= 3
        && hashKey.includes('413309872fdd10ff1cc3c2f03ebd51179bac29d7b4e6eb481cbf20753af13418')
        && settleFirst.profileCache.currentRequests >= 1,
        JSON.stringify({ entries: settleFirst.profileCache.entries, prefetch: settleFirst.profileCache.prefetchRequests, stages: cachedStages.map(Boolean) }))
    const cachedCurves = {}
    for (let stage = 0; stage < 4; stage += 1) {
        cachedCurves[stage] = await evaluateAwaitJson(`__geomine.settlement.cachedProfile(${stage})`)
    }
    check('缓存四期曲线与 Java 复算一致（min(points.dz) 与 s=6400 的 dz）',
        [0, 1, 2, 3].every(stage => cachedCurves[stage]
            && near(cachedCurves[stage].minDzM, javaProfiles[stage].minDzM, 1e-6)
            && near(cachedCurves[stage].midDz, javaProfiles[stage].points[100].dz, 1e-6)
            && near(cachedCurves[stage].midS, 6400, 1e-6)
            && cachedCurves[stage].points === 201),
        JSON.stringify([0, 1, 2, 3].map(stage => ({ min: round(cachedCurves[stage]?.minDzM, 3), mid: round(cachedCurves[stage]?.midDz, 3) }))))

    const settleDom = await evaluateJson(`(() => {
        const root = document.querySelector('.settlement-profile')
        if (!root) return null
        return {
            layer: root.dataset.layer, stageIndex: root.dataset.stageIndex, stageLabel: root.dataset.stageLabel,
            chart: Boolean(root.querySelector('.sp-chart canvas')),
            timeline: Boolean(root.querySelector('.sp-timeline-chart canvas')),
            chips: [...root.querySelectorAll('.sp-month-chip')].map(el => ({ index: el.dataset.stageIndex, text: el.innerText.replace(/\\s+/g, ' ').trim(), on: el.classList.contains('on') })),
            minText: root.querySelector('[data-testid="settlement-profile-min"]')?.innerText || '',
            declare: root.querySelector('.sp-declare')?.innerText || '',
            head: root.querySelector('.sp-head')?.innerText || '',
            activeChip: root.querySelector('.sp-month-chip.on')?.dataset.stageIndex || '',
        }
    })()`)
    const settleCharts = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: 'no echarts' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const left = getInstance && getInstance(document.querySelector('[data-testid="settlement-profile-chart"]'))
        const right = getInstance && getInstance(document.querySelector('[data-testid="settlement-month-chart"]'))
        if (!left || !right) return { error: 'chart missing' }
        const lo = left.getOption()
        const ro = right.getOption()
        const leftData = lo.series?.[0]?.data || []
        const rightData = ro.series?.[0]?.data || []
        return {
            leftYName: lo.yAxis?.[0]?.name || '', leftXName: lo.xAxis?.[0]?.name || '',
            leftCount: leftData.length, leftMin: Math.min(...leftData.map(p => Number(p[1]))),
            rightYName: ro.yAxis?.[0]?.name || '', rightXName: ro.xAxis?.[0]?.name || '',
            rightValues: rightData.map(item => Number(item[1] ?? item.value?.[1] ?? 0)),
        }
    })()`)
    check('底栏左侧当前层/当前线 s–dz（向下为负），右侧月→全场最大 |dz|（非负）',
        Boolean(settleDom) && settleDom.chart && settleDom.timeline
        && settleDom.layer === 'L01' && settleDom.head.includes('当前层 L01') && settleDom.head.includes('12800.0 m')
        && settleDom.minText.includes('-3.431')
        && settleCharts && settleCharts.leftCount === 201 && near(settleCharts.leftMin, -3.431, 0.002)
        && settleCharts.leftYName.includes('向下为负')
        && settleCharts.rightValues.length === 4
        && settleCharts.rightValues.every(value => value >= 0)
        && near(settleCharts.rightValues[1], 1.823, 0.001) && near(settleCharts.rightValues[3], 3.906, 0.001)
        && settleCharts.rightXName.includes('月'),
        JSON.stringify({ dom: settleDom && { layer: settleDom.layer, min: settleDom.minText, chips: settleDom.chips }, charts: settleCharts }))
    check('沉陷声明常驻且月份标记与当前期同步',
        Boolean(settleDom) && settleDom.declare.includes('模拟数据') && settleDom.declare.includes('非实测')
        && settleDom.chips.length === 4 && settleDom.chips.some(chip => chip.text.includes('0 月') && chip.text.includes('0.000'))
        && settleDom.chips.some(chip => chip.text.includes('12 月') && chip.text.includes('3.906'))
        && settleDom.activeChip === '3' && settleDom.chips.every(chip => !chip.text.includes('-')),
        JSON.stringify(settleDom?.chips))
    await screenshot('1920-settlement-profile')

    // 点月份暂停定位（缓存命中零网络）+ GPU/右栏同步
    const beforeMonth = await evaluateJson(`__geomine.settlement.info()`)
    await evaluate(`document.querySelector('[data-testid="settlement-month-chip-0"]')?.click()`)
    await sleep(400)
    const afterMonth0 = await evaluateJson(`__geomine.settlement.info()`)
    const month0Dom = await evaluateJson(`(() => ({
        active: document.querySelector('.sp-month-chip.on')?.dataset.stageIndex || '',
        max: document.querySelector('[data-testid="settlement-month-max"]')?.textContent || '',
        current: document.querySelector('[data-testid="settlement-month-current"]')?.textContent || '',
        panelMax: document.querySelector('[data-testid="settlement-stage-max"]')?.textContent || '',
        profileStage: __geomine.handles.settlementStore.profile?.stageIndex ?? -1,
    }))()`)
    check('点月份（0 月）：暂停定位、缓存命中零新请求、GPU/右栏/曲线同步',
        afterMonth0.stageIndex === 0 && afterMonth0.playing === false
        && afterMonth0.profileSummary?.stageIndex === 0
        && near(afterMonth0.profileSummary?.minDzM, 0, 1e-9) && afterMonth0.profileSummary?.direction === 'none'
        && afterMonth0.profileCache.totalRequests === beforeMonth.profileCache.totalRequests
        && afterMonth0.profileCache.hits > beforeMonth.profileCache.hits
        && month0Dom.active === '0' && month0Dom.max.includes('0.000') && month0Dom.panelMax.includes('0.000')
        && month0Dom.profileStage === 0 && near(afterMonth0.appliedMaxDz ?? 0, 0, 1e-6),
        JSON.stringify({ stage: afterMonth0.stageIndex, hits: afterMonth0.profileCache.hits, total: afterMonth0.profileCache.totalRequests, dom: month0Dom, appliedMaxDz: afterMonth0.appliedMaxDz }))
    await evaluate(`document.querySelector('[data-testid="settlement-month-chip-1"]')?.click()`)
    await sleep(350)
    const afterMonth1 = await evaluateJson(`__geomine.settlement.info()`)
    const month1Dom = await evaluateJson(`(() => ({
        active: document.querySelector('.sp-month-chip.on')?.dataset.stageIndex || '',
        max: document.querySelector('[data-testid="settlement-month-max"]')?.textContent || '',
        panelMax: document.querySelector('[data-testid="settlement-stage-max"]')?.textContent || '',
    }))()`)
    check('点月份（3 月）：沿线最小 dz -1.613 m / 全场最大 1.823 m 非负，缓存命中',
        afterMonth1.stageIndex === 1
        && near(afterMonth1.profileSummary?.minDzM, javaProfiles[1].minDzM, 1e-6)
        && near(Number(afterMonth1.profileSummary?.maxAbsDzM), javaProfiles[1].maxAbsDzM, 1e-6)
        && afterMonth1.profileCache.totalRequests === beforeMonth.profileCache.totalRequests
        && month1Dom.active === '1' && month1Dom.max.includes('1.823') && month1Dom.panelMax.includes('1.823'),
        JSON.stringify({ stage: afterMonth1.stageIndex, min: round(afterMonth1.profileSummary?.minDzM, 3), dom: month1Dom, total: afterMonth1.profileCache.totalRequests }))
    // 图上点月份（6 月）
    const monthPixel = await chartPixel('[data-testid="settlement-month-chart"]', [6, 2])
    if (monthPixel) await mouseClick(monthPixel.x, monthPixel.y)
    await sleep(350)
    const afterChartMonth = await evaluateJson(`__geomine.settlement.info()`)
    check('在月–最大 |dz| 图上点月份（6 月）暂停并定位',
        Boolean(monthPixel) && afterChartMonth.stageIndex === 2 && afterChartMonth.playing === false
        && near(afterChartMonth.profileSummary?.minDzM, javaProfiles[2].minDzM, 1e-6)
        && afterChartMonth.profileCache.totalRequests === beforeMonth.profileCache.totalRequests,
        JSON.stringify({ pixel: monthPixel, stage: afterChartMonth.stageIndex, min: round(afterChartMonth.profileSummary?.minDzM, 3) }))

    // 播放同步：阶段标记 / GPU 变形 / 右栏数值 / 曲线
    await evaluate(`document.querySelector('[data-testid="settlement-month-chip-0"]')?.click()`)
    await sleep(250)
    await evaluate(`document.querySelector('[data-testid="settlement-play-btn"]')?.click()`)
    const playStart = await evaluateJson(`__geomine.settlement.info()`)
    const advanced = await poll(`(() => {
        const info = __geomine.settlement.info()
        return info.playing && info.stageIndex > 0 ? 1 : 0
    })()`, { timeout: 5000, interval: 100 })
    await sleep(120)
    const duringPlay = await evaluateJson(`(() => {
        const info = __geomine.settlement.info()
        return {
            stageIndex: info.stageIndex, stageLabel: info.stageLabel, playing: info.playing,
            stageMax: info.stageMaxSubsidenceM, appliedMaxDz: info.appliedMaxDz,
            activeChip: document.querySelector('.sp-month-chip.on')?.dataset.stageIndex || '',
            monthCurrent: document.querySelector('[data-testid="settlement-month-current"]')?.textContent || '',
            panelMax: document.querySelector('[data-testid="settlement-stage-max"]')?.textContent || '',
            profileStage: __geomine.handles.settlementStore.profile?.stageIndex ?? -1,
        }
    })()`)
    check('播放同步阶段标记、GPU 变形、右栏数值与曲线阶段',
        playStart.playing === true && Boolean(advanced) && duringPlay.playing === true
        && duringPlay.activeChip === String(duringPlay.stageIndex)
        && duringPlay.monthCurrent.includes(duringPlay.stageLabel.replace('个月', '').trim().split(' ')[0])
        && duringPlay.panelMax.includes(duringPlay.stageMax.toFixed(3))
        && duringPlay.appliedMaxDz > 0 && duringPlay.profileStage === duringPlay.stageIndex,
        JSON.stringify({ start: playStart.stageIndex, during: duringPlay }))
    await evaluate(`document.querySelector('[data-testid="settlement-month-chip-3"]')?.click()`)
    await sleep(350)
    const afterPauseMonth = await evaluateJson(`__geomine.settlement.info()`)
    check('播放中点击月份暂停并定位到该期',
        afterPauseMonth.playing === false && afterPauseMonth.stageIndex === 3
        && afterPauseMonth.profileSummary?.stageIndex === 3,
        JSON.stringify({ playing: afterPauseMonth.playing, stage: afterPauseMonth.stageIndex }))

    // 倍率/颜色/基线只改显示：零 profile 请求、缓存与曲线不变
    const beforeDisplay = await evaluateJson(`__geomine.settlement.info()`)
    await evaluate(`__geomine.settlement.set({ exaggeration: 20, colorMode: 'magnitude', baseline: true })`)
    await sleep(500)
    const baselineState = await evaluateJson(`__geomine.settlement.info()`)
    await evaluate(`__geomine.settlement.set({ exaggeration: 8, colorMode: 'dz', baseline: false })`)
    await sleep(500)
    const afterDisplay = await evaluateJson(`__geomine.settlement.info()`)
    check('倍率/颜色/基线对比只改显示（GPU 位移与着色），不重发 profile、不改缓存曲线',
        baselineState.exaggeration === 20 && baselineState.colorMode === 'magnitude' && baselineState.baselineCompare === true
        && near(baselineState.appliedMaxDz ?? 0, 0, 1e-6)
        && afterDisplay.exaggeration === 8 && afterDisplay.colorMode === 'dz' && afterDisplay.baselineCompare === false
        && afterDisplay.profileCache.totalRequests === beforeDisplay.profileCache.totalRequests
        && afterDisplay.profileCache.entries === beforeDisplay.profileCache.entries
        && near(afterDisplay.profileSummary?.minDzM, beforeDisplay.profileSummary?.minDzM, 1e-9)
        && near(afterDisplay.profileSummary?.maxAbsDzM, beforeDisplay.profileSummary?.maxAbsDzM, 1e-9)
        && (await evaluate(`document.querySelector('.sp-declare')?.innerText || ''`)).includes('模拟数据'),
        JSON.stringify({ baseline: { max: baselineState.appliedMaxDz, cache: baselineState.profileCache.totalRequests }, after: { max: afterDisplay.appliedMaxDz, cache: afterDisplay.profileCache.totalRequests } }))

    // 沿线悬停与三维共用 s
    const hoverPixel = await chartPixel('[data-testid="settlement-profile-chart"]', [6400, -2.3])
    if (hoverPixel) await mouseMove(hoverPixel.x, hoverPixel.y)
    await sleep(400)
    const chartHover = await evaluateJson(`(() => {
        const info = __geomine.settlement.info()
        const cursor = __geomine.handles.sceneManager.scene.getObjectByName('__settlement_cursor__')
        return {
            hoverS: info.hoverS, origin: info.hoverOrigin,
            text: document.querySelector('[data-testid="settlement-profile-hover"]')?.textContent || '',
            cursorVisible: Boolean(cursor && cursor.children.some(child => child.visible)),
        }
    })()`)
    check('沉陷曲线沿线悬停：共享 s=6400、读数 dz≈-2.361 m、三维游标同步',
        Boolean(hoverPixel) && near(chartHover.hoverS, 6400, 2) && chartHover.origin === 'chart'
        && chartHover.text.includes('s 6400') && chartHover.text.includes('-2.361')
        && chartHover.cursorVisible === true,
        JSON.stringify({ pixel: hoverPixel, hover: chartHover }))
    await mouseMove(5, 5)
    await sleep(350)
    const hoverCleared = await evaluateJson(`__geomine.settlement.info().hoverS`)
    check('离开沉陷曲线后共享 s 清除', hoverCleared === null, String(hoverCleared))
    // 三维悬停地层 → 共享 s
    const modelPoint = await evaluateAwaitJson(`(async () => {
        const info = __geomine.info()
        const model = info.models.find(item => item.type === 'stratum')
        if (!model) return null
        return __geomine.projectModel(model.id)
    })()`)
    if (modelPoint) await mouseMove(Math.round(modelPoint.x), Math.round(modelPoint.y))
    await sleep(700)
    const hover3d = await evaluateJson(`(() => {
        const info = __geomine.settlement.info()
        return {
            hoverS: info.hoverS, origin: info.hoverOrigin,
            text: document.querySelector('[data-testid="settlement-profile-hover"]')?.textContent || '',
            point: ${JSON.stringify(null)},
        }
    })()`)
    check('三维悬停地层：与沉陷曲线共用里程 s（origin=scene3d）',
        Boolean(modelPoint) && typeof hover3d.hoverS === 'number' && hover3d.hoverS >= 0 && hover3d.hoverS <= 12800
        && hover3d.origin === 'scene3d' && hover3d.text.includes('s '),
        JSON.stringify({ modelPoint: modelPoint && { x: Math.round(modelPoint.x), y: Math.round(modelPoint.y) }, state: hover3d }))
    await mouseMove(5, 5)
    await sleep(400)

    // 自动采样新线 + 无匹配曲线显示「本期采样中」+ 四期缓存
    const shortLine = { a: { x: 37428000, y: 4300144.085 }, b: { x: 37430000, y: 4300144.085 } }
    await evaluate(`(() => {
        if (!window.__p6eOrigFetch) {
            const orig = window.fetch.bind(window)
            window.__p6eOrigFetch = orig
            window.fetch = async (...args) => {
                const url = String(args[0]?.url ?? args[0] ?? '')
                const delay = window.__p6eDelay
                if (delay && url.includes(delay.match || '/profile?')) {
                    await new Promise(resolve => setTimeout(resolve, delay.ms || 500))
                }
                return orig(...args)
            }
        }
        window.__p6eDelay = { match: 'bx=37430000', ms: 900 }
        const line = __geomine.handles.sectionStore.line
        line.a.x = ${shortLine.a.x}; line.a.y = ${shortLine.a.y}
        line.b.x = ${shortLine.b.x}; line.b.y = ${shortLine.b.y}
        return true
    })()`)
    await sleep(700)
    const samplingState = await evaluateJson(`(() => {
        const overlay = document.querySelector('.sp-sampling')
        const store = __geomine.handles.settlementStore
        return {
            profile: Boolean(store.profile), loading: store.profileLoading,
            overlay: overlay ? overlay.textContent.trim() : '',
            overlayVisible: Boolean(overlay),
            requests: __geomine.settlement.info().profileCache.totalRequests,
        }
    })()`)
    check('新线请求未返回时无匹配曲线显示「本期采样中」（不显示旧线曲线）',
        samplingState.profile === false && samplingState.overlayVisible === true
        && samplingState.overlay.includes('本期采样中') && samplingState.loading === true,
        JSON.stringify(samplingState))
    await poll(`(() => { const p = __geomine.handles.settlementStore.profile; return p && Math.abs(p.lengthM - 2000) < 1 && p.stageIndex === 3 ? 1 : 0 })()`, { timeout: 20000 })
    await evaluate(`window.__p6eDelay = null`)
    await evaluateAwaitJson(`__geomine.settlement.waitPrefetch(8000)`)
    const shortInfo = await evaluateJson(`__geomine.settlement.info()`)
    const shortKeys = shortInfo.profileCache.keys.filter(key => key.includes('37428000,4300144.085,37430000,4300144.085') && key.includes('|L01|'))
    check('线停稳后自动取新线（2000 m）并按当前优先预取四期缓存',
        shortInfo.profileSummary?.lengthM === 2000 && shortInfo.profileSummary?.stageIndex === 3
        && shortKeys.length === 4 && shortInfo.profileCache.prefetchRequests >= 6,
        JSON.stringify({ summary: shortInfo.profileSummary && { lengthM: shortInfo.profileSummary.lengthM, stage: shortInfo.profileSummary.stageIndex }, shortKeys: shortKeys.length, prefetch: shortInfo.profileCache.prefetchRequests }))
    const reqBeforeRestore = shortInfo.profileCache.totalRequests
    await evaluate(`(() => {
        const line = __geomine.handles.sectionStore.line
        line.a.x = ${GOLDEN.a.x}; line.a.y = ${GOLDEN.a.y}
        line.b.x = ${GOLDEN.b.x}; line.b.y = ${GOLDEN.b.y}
        return true
    })()`)
    await poll(`(() => { const p = __geomine.handles.settlementStore.profile; return p && p.lengthM === 12800 && p.stageIndex === 3 ? 1 : 0 })()`, { timeout: 10000 })
    await sleep(600)
    const restoredInfo = await evaluateJson(`__geomine.settlement.info()`)
    check('切回原线命中四期缓存（零新请求）',
        restoredInfo.profileSummary?.lengthM === 12800 && restoredInfo.profileCache.totalRequests === reqBeforeRestore,
        `total ${reqBeforeRestore} → ${restoredInfo.profileCache.totalRequests}`)
    await screenshot('1920-settlement-restored')
    evidence.settlement.after = {
        prefetchDone, cacheEntries: settleFirst.profileCache.entries,
        cachedCurves, play: duringPlay, hover: chartHover, hover3d,
        samplingState, shortSummary: shortInfo.profileSummary,
    }

    // ---------- 4) 沉陷已开 + 拖动勘探线：结果区叠加单独标轴 s–dz 细条 ----------
    await evaluate(`__geomine.section.enable(true)`)
    const sectionReady = await poll(`(() => {
        const info = __geomine.section.info()
        return document.querySelector('.section-profile') && info.enabled && info.built && info.built.objectCount === 8
            && info.objectCount === 8 && info.ringCount === 27 && info.corridor?.holeCount === 16 ? 1 : 0
    })()`, { timeout: 60000 })
    check('勘探线会话就绪（8 对象 / 27 环 / 走廊 16 孔，沉陷保持开启）',
        sectionReady === 1 && (await evaluateJson('__geomine.settlement.info().enabled')) === true)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await poll(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        return strip && strip.dataset.state === 'ready' && strip.dataset.exact === '1' && strip.dataset.layer === 'L06' ? 1 : 0
    })()`, { timeout: 20000 })
    await sleep(350)
    const stripReady = await evaluateJson(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        const thick = document.querySelector('.thickness-panel')
        const readout = document.querySelector('[data-testid="section-profile-readout"]')
        if (!strip || !thick) return null
        return {
            state: strip.dataset.state, exact: strip.dataset.exact, layer: strip.dataset.layer,
            stage: strip.dataset.stage, profileStage: strip.dataset.profileStage,
            head: strip.querySelector('.ss-head')?.innerText || '',
            chart: Boolean(strip.querySelector('.ss-chart canvas')),
            stripRect: strip.getBoundingClientRect().toJSON(),
            thickRect: thick.getBoundingClientRect().toJSON(),
            thicknessCanvas: Boolean(document.querySelector('.thickness-chart canvas')),
            profileCanvas: Boolean(document.querySelector('.profile-chart canvas')),
            readout: readout?.innerText || '',
            thicknessPanelH: thick.getBoundingClientRect().height,
            thLayer: document.querySelector('.th-layer')?.textContent || '',
            thKicker: document.querySelector('.th-kicker')?.textContent || '',
        }
    })()`)
    const stripReadout = await evaluateJson('__geomine.link.readout()')
    check('沉陷开启 + 选层 L06 可采样：结果区叠加单独标轴的当前期 s–dz 细条',
        Boolean(stripReady) && stripReady.state === 'ready' && stripReady.exact === '1'
        && stripReady.layer === 'L06' && stripReady.stage === String(afterPauseMonth.stageIndex)
        && stripReady.profileStage === String(afterPauseMonth.stageIndex)
        && stripReady.chart === true && stripReady.thicknessCanvas === true && stripReady.profileCanvas === true
        && stripReady.head.includes('沉陷 s–dz') && stripReady.head.includes('独立轴 m') && stripReady.head.includes('模拟')
        && stripReady.thKicker.includes('THICKNESS')
        && stripReady.readout.includes('全剖面净面积：全部对象')
        && stripReady.stripRect.left >= stripReady.thickRect.left && stripReady.stripRect.right <= stripReady.thickRect.right + 1
        && stripReady.stripRect.top >= stripReady.thickRect.top && stripReady.stripRect.bottom <= stripReady.thickRect.bottom + 1
        && stripReady.thLayer.includes('L06'),
        JSON.stringify({ state: stripReady?.state, layer: stripReady?.layer, head: stripReady?.head, stripRect: stripReady?.stripRect, thickRect: stripReady?.thickRect }))
    check('叠加细条不改地质环/厚度口径（L06 顶底厚仍来自 Java 原始剖面）',
        stripReadout.layerCode === 'L06' && near(stripReadout.topM, 1110.180, 0.002)
        && near(stripReadout.bottomM, 1107.006, 0.002) && near(stripReadout.thicknessM, 3.174, 0.002)
        && stripReadout.s !== null && near(stripReadout.s, 6400, 1e-6)
        && typeof stripReadout.fullNetAreaM2 === 'number' && near(stripReadout.fullNetAreaM2, 2262880.188, 1),
        JSON.stringify({ top: round(stripReadout.topM, 3), bottom: round(stripReadout.bottomM, 3), thick: round(stripReadout.thicknessM, 4), full: round(stripReadout.fullNetAreaM2, 2) }))
    await screenshot('1920-section-settlement-strip')

    // 拖动勘探线：拖动中不发新线请求、显示最近缓存或待采样；停稳后只取当前期一次
    const profileBeforeDrag = javaRequests('profile').length
    await evaluate(`(() => {
        const store = __geomine.handles.analysisLinkStore
        const a = ${JSON.stringify(GOLDEN.a)}
        const b = ${JSON.stringify(GOLDEN.b)}
        for (let off = 5; off <= 25; off += 5) {
            store.dragLine({ x: a.x, y: a.y + off }, { x: b.x, y: b.y + off }, 'drag', 'drag')
        }
        return true
    })()`)
    await sleep(450)
    const duringDrag = await evaluateJson(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        const state = __geomine.link.state()
        return {
            dragLock: state.dragLock, trendPoints: state.trendPointCount,
            strip: strip ? { state: strip.dataset.state, exact: strip.dataset.exact, layer: strip.dataset.layer } : null,
        }
    })()`)
    duringDrag.profileRequests = javaRequests('profile').length
    check('拖动勘探线中不逐帧请求、细条显示最近匹配缓存或待采样（不标已算）',
        duringDrag.dragLock === true && duringDrag.strip
        && ['cached', 'pending'].includes(duringDrag.strip.state) && duringDrag.strip.exact === '0'
        && duringDrag.profileRequests === profileBeforeDrag,
        JSON.stringify(duringDrag))
    await evaluate(`__geomine.handles.analysisLinkStore.dragLine({ x: ${GOLDEN.a.x}, y: ${GOLDEN.a.y + 25} }, { x: ${GOLDEN.b.x}, y: ${GOLDEN.b.y + 25} }, 'end', 'drag')`)
    await sleep(120)
    const justEnded = await evaluateJson(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        return strip ? { state: strip.dataset.state, exact: strip.dataset.exact } : null
    })()`)
    await poll(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        const line = __geomine.handles.sectionStore.line
        const lineKey = line.a.x + ',' + line.a.y + ',' + line.b.x + ',' + line.b.y
        return strip && strip.dataset.state === 'ready' && strip.dataset.exact === '1'
            && strip.dataset.layer === 'L06'
            && __geomine.handles.settlementStore.profileLineKey === lineKey ? 1 : 0
    })()`, { timeout: 20000 })
    await sleep(350)
    const afterDrag = await evaluateJson(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        const line = __geomine.handles.sectionStore.line
        const state = __geomine.link.state()
        return {
            strip: strip ? { state: strip.dataset.state, exact: strip.dataset.exact, layer: strip.dataset.layer, stage: strip.dataset.stage } : null,
            profileLineKey: __geomine.handles.settlementStore.profileLineKey,
            expectedLineKey: line.a.x + ',' + line.a.y + ',' + line.b.x + ',' + line.b.y,
            trendCard: Boolean(document.querySelector('.scene .sweep-trend')),
            trendPoints: state.trendPointCount,
            thicknessCanvas: Boolean(document.querySelector('.thickness-chart canvas')),
            thickness: __geomine.link.readout().thicknessM,
        }
    })()`)
    const profileAfterDrag = javaRequests('profile').length
    const newLineRequests = javaRequests('profile').slice(profileBeforeDrag).map(item => item.url.replace(/^.*\/profile\?/, ''))
    check('拖动结束：细条恢复 ready 且只新增 1 条当前期 L06 请求',
        afterDrag.strip && afterDrag.strip.state === 'ready' && afterDrag.strip.exact === '1'
        && afterDrag.strip.layer === 'L06' && afterDrag.profileLineKey === afterDrag.expectedLineKey
        && profileAfterDrag === profileBeforeDrag + 1
        && newLineRequests.length === 1
        && newLineRequests[0].includes('layer=L06')
        && newLineRequests[0].includes(`stage=${afterPauseMonth.stageIndex}`)
        && newLineRequests[0].includes('samples=201')
        && newLineRequests[0].includes(`by=${GOLDEN.a.y + 25}`),
        JSON.stringify({ justEnded, strip: afterDrag.strip, added: profileAfterDrag - profileBeforeDrag, reqs: newLineRequests }))
    check('拖动叠加细条保留扫掠趋势与选层厚度',
        afterDrag.trendCard === true && afterDrag.trendPoints >= 1 && afterDrag.thicknessCanvas === true
        && typeof afterDrag.thickness === 'number' && afterDrag.thickness > 0,
        JSON.stringify({ trendCard: afterDrag.trendCard, trendPoints: afterDrag.trendPoints, thickness: round(afterDrag.thickness, 3) }))
    await screenshot('1920-section-settlement-strip-dragged')

    // 恢复基准线 + 关闭沉陷：细条移除、厚度/剖面保留
    await evaluate(`__geomine.handles.analysisLinkStore.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(GOLDEN.b)}, 'end', 'drag')`)
    await poll(`(() => {
        const sec = __geomine.section.info(); const st = __geomine.link.state()
        return !sec.loading && st.applied && Math.abs(st.applied.position) < 1e-3 ? 1 : 0
    })()`, { timeout: 20000 })
    await sleep(250)
    await evaluate(`__geomine.settlement.enable(false)`)
    await sleep(400)
    const stripGone = await evaluateJson(`(() => ({
        strip: Boolean(document.querySelector('[data-testid="section-settlement-strip"]')),
        profileCanvas: Boolean(document.querySelector('.profile-chart canvas')),
        thicknessCanvas: Boolean(document.querySelector('.thickness-chart canvas')),
        readout: Boolean(document.querySelector('[data-testid="section-profile-readout"]')),
        settlementLegend: Boolean(document.querySelector('[data-testid="settlement-legend"]')),
    }))()`)
    check('关闭沉陷后结果区细条移除，勘探线剖面/厚度保持',
        stripGone.strip === false && stripGone.profileCanvas === true && stripGone.thicknessCanvas === true
        && stripGone.readout === true && stripGone.settlementLegend === false,
        JSON.stringify(stripGone))
    evidence.settlement.overlay = { stripReady, duringDrag, justEnded, afterDrag, newLineRequests, stripGone }

    // ---------- 5) 层显隐 / 拾取 / 选择联动 ----------
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await poll(`(() => {
        const r = __geomine.link.readout()
        return r.layerCode === 'L06' && Math.abs((r.thicknessM ?? 0) - 3.174) < 0.002 && !r.stale ? 1 : 0
    })()`, { timeout: 20000 })
    await sleep(250)
    const sectionReqBase = javaRequests('section').length
    await evaluateAwaitJson(`(async () => { await __geomine.handles.statisticsStore.load({ force: true }); return true })()`)
    await sleep(200)
    const statsBeforeLink = await evaluateJson(`(() => { const d = __geomine.statistics.info(); return { loaded: d.loaded, kpis: d.kpis } })()`)
    check('剖面页版本统计基线已加载（用于核对显隐/颜色/选择不改统计）',
        statsBeforeLink.loaded === true && statsBeforeLink.kpis.boreholes === 182,
        JSON.stringify({ loaded: statsBeforeLink.loaded, boreholes: statsBeforeLink.kpis?.boreholes }))
    const codeMap = await evaluateJson(`(() => ({ map: __geomine.handles.store.stratumObjectModels }))()`)
    const sectionCodes = (await evaluateJson('__geomine.handles.sectionStore.result.objects.map(o => o.objectCode)')).sort()
    check('场景/剖面以版本内 objectCode 对齐 A.code（8 层一一对应）',
        sectionCodes.length === 8 && sectionCodes.every(code => Array.isArray(codeMap.map[code]) && codeMap.map[code].length >= 1),
        JSON.stringify({ sectionCodes, map: codeMap.map }))

    // 图例 ↔ 图 ↔ 三维同层双向悬停，点击锁定，移出恢复锁定
    const legendHover = await evaluateAwaitJson(`(async () => {
        const item = document.querySelector('.object-item[data-code="L02"]')
        if (!item) return null
        item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
        await new Promise(r => setTimeout(r, 120))
        const during = JSON.parse(JSON.stringify(__geomine.link.state()))
        item.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
        await new Promise(r => setTimeout(r, 120))
        const after = JSON.parse(JSON.stringify(__geomine.link.state()))
        return {
            during: { hoverCode: during.hoverCode, pinnedCode: during.pinnedCode },
            after: { hoverCode: after.hoverCode, pinnedCode: after.pinnedCode, highlighted: __geomine.section.info().highlighted },
        }
    })()`)
    check('剖面图例悬停 → 同层高亮；移出恢复锁定层 L06',
        Boolean(legendHover) && legendHover.during.hoverCode === 'L02' && legendHover.during.pinnedCode === 'L06'
        && legendHover.after.hoverCode === null && legendHover.after.pinnedCode === 'L06'
        && legendHover.after.highlighted === 'L06',
        JSON.stringify(legendHover))

    const hoverAnchor = await evaluateAwaitJson(`(async () => {
        const link = __geomine.handles.analysisLinkStore
        let best = { s: 6400, thickness: -1, top: null, bottom: null }
        for (let s = 200; s < 12600; s += 200) {
            const sample = link.sampleAt(s, 'L06')
            if (sample && sample.status === 'ok' && sample.thicknessM > best.thickness) {
                best = { s, thickness: sample.thicknessM, top: sample.topM, bottom: sample.bottomM }
            }
        }
        if (best.top == null || best.bottom == null) {
            const sample = link.sampleAt(6400, 'L06')
            best = { ...best, top: sample.topM, bottom: sample.bottomM }
        }
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector('.profile-chart')
        const inst = getInstance && getInstance(dom)
        if (!inst) return { error: 'no instance', best }
        const z = (best.top + best.bottom) / 2
        const px = inst.convertToPixel({ gridIndex: 0 }, [best.s, z])
        if (!Array.isArray(px)) return { error: 'no pixel', best }
        const rect = dom.getBoundingClientRect()
        return { best, x: Math.round(rect.left + px[0]), y: Math.round(rect.top + px[1]) }
    })()`)
    let chartHoverState = null
    let chartHoverPx = null
    if (hoverAnchor && !hoverAnchor.error) {
        for (const dy of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
            chartHoverPx = { x: hoverAnchor.x, y: hoverAnchor.y + dy }
            await mouseMove(chartHoverPx.x, chartHoverPx.y)
            await sleep(360)
            const state = await evaluateJson(`(() => {
                const s = __geomine.link.state()
                return { hoverCode: s.hoverCode, hoverS: s.hoverS, pinned: s.pinnedCode, source: __geomine.section.info().highlightSource }
            })()`)
            if (state.hoverCode === 'L06') { chartHoverState = state; chartHoverState.anchor = hoverAnchor; break }
            chartHoverState = state
        }
    }
    await mouseMove(5, 5)
    await sleep(350)
    const chartHoverAfter = await evaluateJson(`(() => {
        const s = __geomine.link.state()
        return { hoverCode: s.hoverCode, hoverS: s.hoverS, pinned: s.pinnedCode, highlighted: __geomine.section.info().highlighted }
    })()`)
    check('剖面图中同层悬停 → 高亮/共享 s；移出恢复锁定层 L06',
        Boolean(chartHoverPx) && chartHoverState && chartHoverState.hoverCode === 'L06'
        && near(chartHoverState.hoverS, hoverAnchor.best.s, 80)
        && chartHoverState.pinned === 'L06'
        && chartHoverAfter.hoverCode === null && chartHoverAfter.hoverS === null
        && chartHoverAfter.pinned === 'L06' && chartHoverAfter.highlighted === 'L06',
        JSON.stringify({ anchor: hoverAnchor?.best, px: chartHoverPx, during: chartHoverState, after: chartHoverAfter }))

    // 点击锁定（剖面图例点击 L02，再点 L06 恢复）
    await evaluate(`document.querySelector('.object-item[data-code="L02"]')?.click()`)
    await sleep(200)
    const lock1 = await evaluateJson(`(() => { const s = __geomine.link.state(); return { pinned: s.pinnedCode, selected: s.selectedLayerCode, highlighted: __geomine.section.info().highlighted } })()`)
    await evaluate(`document.querySelector('.object-item[data-code="L06"]')?.click()`)
    await sleep(250)
    const lock2 = await evaluateJson(`(() => { const s = __geomine.link.state(); return { pinned: s.pinnedCode, selected: s.selectedLayerCode } })()`)
    check('点击图例锁定选层，移出后恢复锁定目标',
        lock1.pinned === 'L02' && lock1.selected === 'L02' && lock1.highlighted === 'L02'
        && lock2.pinned === 'L06' && lock2.selected === 'L06',
        JSON.stringify({ lock1, lock2 }))

    // 三维悬停地层（关闭填充面后按 objectCode 对齐）→ 同层 hover，移出恢复锁定；不伪造里程
    const pickModel = await evaluateAwaitJson(`(async () => {
        const info = __geomine.info()
        const models = info.models.filter(m => m.type === 'stratum')
        const map = __geomine.handles.store.stratumObjectModels
        for (const m of models) {
            const code = Object.entries(map).find(([, ids]) => ids.includes(m.id))?.[0]
            if (!code) continue
            const pt = __geomine.projectModel(m.id)
            if (pt && pt.visible) return { id: m.id, code, point: pt }
        }
        return null
    })()`)
    await evaluate(`__geomine.handles.sectionStore.setEnabled(false)`)
    await sleep(500)
    if (pickModel) await mouseMove(Math.round(pickModel.point.x), Math.round(pickModel.point.y))
    await sleep(700)
    const hover3dStratum = await evaluateJson(`(() => {
        const s = __geomine.link.state()
        return { hoverCode: s.hoverCode, hoverS: s.hoverS, pinned: s.pinnedCode, source: __geomine.section.info().highlightSource }
    })()`)
    await mouseMove(5, 5)
    await sleep(400)
    const hover3dAfter = await evaluateJson(`(() => {
        const s = __geomine.link.state()
        return { hoverCode: s.hoverCode, hoverS: s.hoverS, pinned: s.pinnedCode, highlighted: __geomine.section.info().highlighted }
    })()`)
    await evaluate(`__geomine.handles.sectionStore.setEnabled(true)`)
    await poll(`__geomine.section.info().built && __geomine.section.info().built.objectCount === 8 ? 1 : 0`, { timeout: 30000 })
    await sleep(250)
    check('三维场景地层悬停 → 同 objectCode 高亮；不伪造里程；移出恢复锁定',
        Boolean(pickModel) && hover3dStratum.hoverCode === pickModel.code && hover3dStratum.hoverS === null
        && hover3dStratum.pinned === 'L06'
        && hover3dAfter.hoverCode === null && hover3dAfter.pinned === 'L06'
        && hover3dAfter.highlighted === 'L06',
        JSON.stringify({ model: pickModel && { code: pickModel.code }, during: hover3dStratum, after: hover3dAfter }))

    // 隐藏选中层（局部开关）：去掉填充/拾取/选层曲线，切到下一可见相交层并提示；模型总开关不被反写
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await sleep(150)
    const preLocalHide = await evaluateJson(`(() => ({
        modelVisibility: { ...__geomine.handles.store.modelVisibility },
        representation: JSON.parse(JSON.stringify(__geomine.handles.visualPreferencesStore.preferences.representation)),
        sectionRequests: ${sectionReqBase},
    }))()`)
    await evaluate(`__geomine.section.setVisible('L06', false)`)
    await sleep(500)
    const afterLocalHide = await evaluateJson(`(() => {
        const s = __geomine.link.state(); const info = __geomine.section.info()
        const fill = __geomine.handles.sectionFillManager
        const entry = fill?.entries?.get ? fill.entries.get('L06') : null
        return {
            selected: s.selectedLayerCode, pinned: s.pinnedCode, notice: s.notice,
            effective: s.effectiveVisibility,
            localL06: info.objectStates.L06,
            domLayer: document.querySelector('.section-profile')?.dataset.selectedLayer || '',
            thLayer: document.querySelector('.th-layer')?.textContent || '',
            highlighted: info.highlighted,
            fillEntryVisible: entry ? entry.group.visible : null,
            modelVisibility: { ...__geomine.handles.store.modelVisibility },
            representation: JSON.parse(JSON.stringify(__geomine.handles.visualPreferencesStore.preferences.representation)),
            sectionRequests: ${javaRequests('section').length},
        }
    })()`)
    const hiddenChartSeries = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.profile-chart'))
        if (!inst) return { ids: [], subpaths: [] }
        const ids = (inst.getOption().series || []).map(item => item.id).filter(id => id && !String(id).startsWith('__'))
        const paths = inst.getZr().storage.getDisplayList()
            .filter(e => e.type === 'path' && typeof e.shape?.pathData === 'string')
            .map(e => (String(e.shape.pathData).match(/M/g) || []).length)
        return { ids, subpaths: paths.slice(0, ids.length) }
    })()`)
    check('局部隐藏选中层 L06：去掉填充/系列、切下一可见相交层并提示',
        afterLocalHide.selected !== 'L06' && Boolean(afterLocalHide.selected)
        && afterLocalHide.pinned !== 'L06'
        && /隐藏|切到/.test(afterLocalHide.notice)
        && afterLocalHide.effective.L06 === false && afterLocalHide.localL06.visible === false
        && afterLocalHide.fillEntryVisible === false
        && hiddenChartSeries.ids.includes('L06') && hiddenChartSeries.subpaths[6] === 0
        && hiddenChartSeries.subpaths.reduce((a, b) => a + b, 0) === 26
        && afterLocalHide.domLayer === afterLocalHide.selected
        && afterLocalHide.thLayer.includes(afterLocalHide.selected),
        JSON.stringify({ selected: afterLocalHide.selected, pinned: afterLocalHide.pinned, notice: afterLocalHide.notice, fill: afterLocalHide.fillEntryVisible, series: hiddenChartSeries }))
    check('局部开关只写剖面状态，不反写模型总开关；不重发剖面请求',
        JSON.stringify(afterLocalHide.modelVisibility) === JSON.stringify(preLocalHide.modelVisibility)
        && JSON.stringify(afterLocalHide.representation) === JSON.stringify(preLocalHide.representation)
        && afterLocalHide.sectionRequests === preLocalHide.sectionRequests,
        JSON.stringify({ modelVisSame: JSON.stringify(afterLocalHide.modelVisibility) === JSON.stringify(preLocalHide.modelVisibility), repSame: JSON.stringify(afterLocalHide.representation) === JSON.stringify(preLocalHide.representation), requests: afterLocalHide.sectionRequests - preLocalHide.sectionRequests }))

    // 隐藏后切层：继续隐藏当前回落层 → 再切下一可见层
    const fallback1 = afterLocalHide.selected
    await evaluate(`__geomine.section.setVisible(${JSON.stringify(fallback1)}, false)`)
    await sleep(450)
    const fallback2 = await evaluateJson(`(() => { const s = __geomine.link.state(); return { selected: s.selectedLayerCode, pinned: s.pinnedCode, notice: s.notice, eff: s.effectiveVisibility } })()`)
    check('继续隐藏当前层 → 再切到下一可见相交层并提示',
        fallback2.selected !== fallback1 && Boolean(fallback2.selected) && fallback2.pinned !== fallback1
        && /隐藏|切到/.test(fallback2.notice) && fallback2.eff[fallback1] === false,
        JSON.stringify({ fallback1, fallback2 }))

    // 全隐藏提示选择图层
    await evaluate(`Object.keys(__geomine.handles.sectionStore.objectStates).forEach(code => __geomine.section.setVisible(code, false))`)
    await sleep(500)
    const allHidden = await evaluateJson(`(() => {
        const s = __geomine.link.state()
        const fill = __geomine.handles.sectionFillManager
        let hiddenGroups = 0; let totalGroups = 0
        if (fill?.entries?.forEach) fill.entries.forEach(entry => { totalGroups += 1; if (!entry.group.visible) hiddenGroups += 1 })
        return {
            selected: s.selectedLayerCode, notice: s.notice,
            status: document.querySelector('.th-status')?.textContent || '',
            readoutLayer: __geomine.link.readout().layerCode,
            hiddenGroups, totalGroups,
        }
    })()`)
    const allHiddenSeries = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.profile-chart'))
        if (!inst) return { ids: [], subpaths: [] }
        const ids = (inst.getOption().series || []).map(item => item.id).filter(id => id && !String(id).startsWith('__'))
        const paths = inst.getZr().storage.getDisplayList()
            .filter(e => e.type === 'path' && typeof e.shape?.pathData === 'string')
            .map(e => (String(e.shape.pathData).match(/M/g) || []).length)
        return { ids, subpaths: paths.slice(0, ids.length) }
    })()`)
    check('全部图层隐藏：提示选择图层，填充/系列/选层曲线与读数清空',
        allHidden.selected === null && allHidden.readoutLayer === null
        && /全部|选择/.test(allHidden.notice) && /未选择|等待/.test(allHidden.status)
        && allHidden.hiddenGroups === allHidden.totalGroups && allHidden.totalGroups === 8
        && allHiddenSeries.subpaths.length === 8 && allHiddenSeries.subpaths.every(count => count === 0),
        JSON.stringify({ selected: allHidden.selected, notice: allHidden.notice, status: allHidden.status, groups: `${allHidden.hiddenGroups}/${allHidden.totalGroups}`, series: allHiddenSeries }))
    await evaluate(`Object.keys(__geomine.handles.sectionStore.objectStates).forEach(code => __geomine.section.setVisible(code, true))`)
    await sleep(400)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await sleep(200)
    await screenshot('1920-section-linkage')

    // 模型总开关 × 剖面局部开关取交集；隐藏模型后同一逻辑生效且局部状态不被改写
    const beforeModelHide = await evaluateJson(`(() => ({
        requests: ${javaRequests('section').length},
        stats: (() => { const d = __geomine.statistics.info(); return { loaded: d.loaded, kpis: d.kpis } })(),
    }))()`)
    await evaluate(`__geomine.handles.store.setModelVisible('41', false)`) // L06 = asset 41
    await sleep(500)
    const modelHidden = await evaluateJson(`(() => {
        const s = __geomine.link.state(); const info = __geomine.section.info()
        const fill = __geomine.handles.sectionFillManager
        const entry = fill?.entries?.get ? fill.entries.get('L06') : null
        return {
            selected: s.selectedLayerCode, pinned: s.pinnedCode, notice: s.notice,
            effective: s.effectiveVisibility, modelLayer: s.modelLayerVisibility,
            localL06: info.objectStates.L06,
            fillEntryVisible: entry ? entry.group.visible : null,
            fullNetArea: __geomine.link.readout().fullNetAreaM2,
            fullNote: document.querySelector('.ro-full-note')?.textContent || '',
            requests: ${javaRequests('section').length},
            stats: (() => { const d = __geomine.statistics.info(); return { loaded: d.loaded, kpis: d.kpis } })(),
        }
    })()`)
    const modelHiddenSeries = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.profile-chart'))
        if (!inst) return { ids: [], subpaths: [] }
        const ids = (inst.getOption().series || []).map(item => item.id).filter(id => id && !String(id).startsWith('__'))
        const paths = inst.getZr().storage.getDisplayList()
            .filter(e => e.type === 'path' && typeof e.shape?.pathData === 'string')
            .map(e => (String(e.shape.pathData).match(/M/g) || []).length)
        return { ids, subpaths: paths.slice(0, ids.length) }
    })()`)
    check('模型总开关隐藏 L06：与剖面局部取交集（填充/系列/选层回落、提示），局部开关保持 true',
        modelHidden.effective.L06 === false && modelHidden.modelLayer.L06 === false
        && modelHidden.localL06.visible === true
        && modelHidden.selected !== 'L06' && modelHidden.pinned !== 'L06'
        && /隐藏|切到/.test(modelHidden.notice)
        && modelHidden.fillEntryVisible === false && modelHiddenSeries.ids.includes('L06') && modelHiddenSeries.subpaths[6] === 0,
        JSON.stringify({ selected: modelHidden.selected, eff: modelHidden.effective, local: modelHidden.localL06, notice: modelHidden.notice, fill: modelHidden.fillEntryVisible }))
    check('全剖面净面积标「全部对象」且不随显隐变化；统计与剖面请求不变',
        modelHidden.fullNote.includes('全部对象') && near(modelHidden.fullNetArea, 2262880.188, 1)
        && modelHidden.requests === beforeModelHide.requests
        && JSON.stringify(modelHidden.stats) === JSON.stringify(beforeModelHide.stats),
        JSON.stringify({ full: round(modelHidden.fullNetArea, 2), note: modelHidden.fullNote, reqDelta: modelHidden.requests - beforeModelHide.requests, statsSame: JSON.stringify(modelHidden.stats) === JSON.stringify(beforeModelHide.stats) }))
    // 恢复 L06，再验证一级图层总开关
    await evaluate(`__geomine.handles.store.setModelVisible('41', true)`)
    await sleep(350)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await sleep(200)
    await evaluate(`__geomine.handles.visualPreferencesStore.changeStyle('stratum', undefined, { visible: false })`)
    await sleep(450)
    const layerHidden = await evaluateJson(`(() => {
        const s = __geomine.link.state()
        return { selected: s.selectedLayerCode, notice: s.notice, effective: s.effectiveVisibility }
    })()`)
    await evaluate(`__geomine.handles.visualPreferencesStore.changeStyle('stratum', undefined, { visible: true })`)
    await sleep(400)
    check('模型表示类别总开关隐藏全部地层：剖面同层联动回落并提示，恢复后可用',
        layerHidden.selected === null && /全部|选择/.test(layerHidden.notice)
        && Object.values(layerHidden.effective).every(value => value === false),
        JSON.stringify({ selected: layerHidden.selected, notice: layerHidden.notice, eff: layerHidden.effective }))
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await sleep(250)

    // 模型表示可见性（左树总开关）与剖面的交集
    const repBefore = await evaluateJson(`JSON.parse(JSON.stringify(__geomine.handles.visualPreferencesStore.preferences.representation))`)
    await evaluate(`__geomine.handles.visualPreferencesStore.changeStyle('stratum', 'stratum:L06', { visible: false })`)
    await sleep(450)
    const repHidden = await evaluateJson(`(() => { const s = __geomine.link.state(); return { selected: s.selectedLayerCode, notice: s.notice, effective: s.effectiveVisibility, local: __geomine.handles.sectionStore.objectStates.L06 } })()`)
    await evaluate(`__geomine.handles.visualPreferencesStore.changeStyle('stratum', 'stratum:L06', { visible: true })`)
    await sleep(400)
    check('模型表示总开关隐藏 L06 同样与剖面取交集，局部状态不被反写',
        repHidden.effective.L06 === false && repHidden.selected !== 'L06'
        && /隐藏|切到/.test(repHidden.notice) && repHidden.local.visible === true,
        JSON.stringify(repHidden))
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await sleep(200)

    // 选层暂未相交：保留选择并断线
    const originalResultInfo = await evaluateJson(`(() => { const r = __geomine.handles.sectionStore.result; return { objCount: r.objects.length, rings: r.ringCount } })()`)
    await evaluate(`(() => {
        const store = __geomine.handles.sectionStore
        const original = store.result
        window.__p6eOriginalResult = original
        const modified = {
            ...original,
            objects: original.objects.map(obj => obj.objectCode === 'L06' ? { ...obj, rings: [] } : obj),
        }
        store.result = modified
        return true
    })()`)
    await sleep(450)
    const nonIntersect = await evaluateJson(`(() => {
        const s = __geomine.link.state(); const rd = __geomine.link.readout()
        return {
            selected: s.selectedLayerCode, pinned: s.pinnedCode,
            status: rd.status, thickness: rd.thicknessM,
            statusText: document.querySelector('.th-status')?.textContent || '',
        }
    })()`)
    await evaluate(`(() => { __geomine.handles.sectionStore.result = window.__p6eOriginalResult; window.__p6eOriginalResult = null; return true })()`)
    await sleep(450)
    check('选层暂未相交：保留 L06 选择并断线（厚度 null、无相交提示），不自动换层',
        Boolean(originalResultInfo) && nonIntersect.selected === 'L06' && nonIntersect.pinned === 'L06'
        && nonIntersect.thickness === null
        && /无相交|无交|缺少|断线|未相交/.test(nonIntersect.statusText)
        && (nonIntersect.status === 'no-hit' || nonIntersect.status === 'missing'),
        JSON.stringify(nonIntersect))

    // 颜色/透明度/选择不重发剖面请求、不改版本统计、不改工程量
    const beforeCosmetic = await evaluateJson(`(() => ({
        requests: ${javaRequests('section').length},
        readout: (() => { const r = __geomine.link.readout(); return { thick: r.thicknessM, full: r.fullNetAreaM2, layer: r.layerCode } })(),
        stats: (() => { const d = __geomine.statistics.info(); return { loaded: d.loaded, kpis: d.kpis } })(),
    }))()`)
    const colorBefore = await evaluateJson(`(() => { const layer = __geomine.handles.store.stratumLayers.find(item => item.modelId === '41'); return layer ? layer.color : '' })()`)
    await evaluate(`__geomine.setStrataColors({ '煤3-1': '#336699' })`)
    await evaluate(`__geomine.section.setOpacity('L06', 0.45)`)
    await evaluate(`__geomine.link.hover('L02', 'remote')`)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await sleep(500)
    const afterCosmetic = await evaluateJson(`(() => ({
        requests: ${javaRequests('section').length},
        readout: (() => { const r = __geomine.link.readout(); return { thick: r.thicknessM, full: r.fullNetAreaM2, layer: r.layerCode } })(),
        stats: (() => { const d = __geomine.statistics.info(); return { loaded: d.loaded, kpis: d.kpis } })(),
        opacity: __geomine.section.info().objectStates.L06?.opacity,
        color: __geomine.handles.store.stratumLayers.find(item => item.modelId === '41')?.color || '',
    }))()`)
    check('颜色/透明度/悬停选择不重发剖面请求、不改版本统计与工程量',
        afterCosmetic.requests === beforeCosmetic.requests
        && JSON.stringify(afterCosmetic.readout) === JSON.stringify(beforeCosmetic.readout)
        && JSON.stringify(afterCosmetic.stats) === JSON.stringify(beforeCosmetic.stats)
        && near(afterCosmetic.opacity, 0.45, 1e-9)
        && afterCosmetic.color === '#336699' && colorBefore !== '',
        JSON.stringify({ reqDelta: afterCosmetic.requests - beforeCosmetic.requests, readout: afterCosmetic.readout, statsSame: JSON.stringify(afterCosmetic.stats) === JSON.stringify(beforeCosmetic.stats), color: afterCosmetic.color, opacity: afterCosmetic.opacity }))
    // 恢复颜色/透明度与表示（不保存个人设置）
    await evaluate(`__geomine.setStrataColors({ '煤3-1': ${JSON.stringify(colorBefore)} })`)
    await evaluate(`__geomine.section.setOpacity('L06', 1)`)
    await evaluate(`__geomine.handles.visualPreferencesStore.setRepresentation(${JSON.stringify(repBefore)})`)
    await sleep(250)
    evidence.linkage = {
        legendHover, chartHoverState, chartHoverAfter, lock1, lock2,
        hover3dStratum, hover3dAfter, afterLocalHide, fallback2, allHidden,
        modelHidden, layerHidden, repHidden, nonIntersect,
        cosmetic: { before: beforeCosmetic, after: afterCosmetic },
        statsBaseline, statsFinal: afterCosmetic.stats,
    }

    // ---------- 6) 虚拟孔：确认点请求 / 分层柱 / 邻孔同源实孔 / 空结果 ----------
    network.requests.length = 0
    await navigate('virtual')
    const virtualReady = await poll(`__geomine.virtualBorehole.info().result?.usedNeighbors === 8 ? 1 : 0`, { timeout: 40000 })
    check('虚拟孔开启默认确认当前线中点并收到 8 邻孔响应', virtualReady === 1)
    await sleep(400)
    const vbFirst = await evaluateJson('__geomine.virtualBorehole.info()')
    const vbReq = javaRequests('virtual')
    const vbBody = vbReq.length ? JSON.parse(vbReq[vbReq.length - 1].postData || '{}') : null
    check('虚拟孔请求 POST 传 modelVersionId、point、useResourceBoreholes=true',
        vbReq.length >= 1 && vbReq[0].method === 'POST' && vbBody
        && String(vbBody.modelVersionId) === VERSION_ID
        && near(vbBody.point?.x, VIRTUAL_MIDPOINT.x, 1e-6) && near(vbBody.point?.y, VIRTUAL_MIDPOINT.y, 1e-6)
        && vbBody.useResourceBoreholes === true,
        JSON.stringify(vbBody))
    check('虚拟孔使用正式版本 7，最近 8 邻孔与 Java 一致',
        String(vbFirst.result?.modelVersionId) === VERSION_ID
        && vbFirst.result?.neighbors.length === 8 && vbFirst.result.neighbors[0].code === 'J707'
        && near(vbFirst.result.neighbors[0].distanceM, 186.95, 0.01),
        `${vbFirst.result?.neighbors?.[0]?.code} ${vbFirst.result?.neighbors?.[0]?.distanceM}`)
    const vbDom = await evaluateJson(`(() => {
        const root = document.querySelector('.virtual-borehole')
        if (!root) return null
        return {
            selectedLayer: root.dataset.selectedLayer, selectedTop: root.dataset.selectedTop,
            selectedBottom: root.dataset.selectedBottom,
            metrics: [...root.querySelectorAll('.vb-key-metrics b')].map(el => el.textContent.trim()),
            rows: [...root.querySelectorAll('.neighbor-row')].map(row => ({
                code: row.dataset.neighborCode,
                distance: row.querySelector('.neighbor-distance')?.textContent?.trim() || '',
                barWidth: row.querySelector('.neighbor-bar i')?.style.width || '',
                selected: row.classList.contains('selected'),
            })),
            point: root.querySelector('.vb-point')?.innerText || '',
            trace: [...root.querySelectorAll('.vb-trace code')].map(el => el.getAttribute('title') || el.textContent || ''),
            columnCanvas: Boolean(root.querySelector('.vb-chart canvas')),
            columnNote: root.querySelector('.vb-chart-note')?.textContent || '',
            summaryText: root.querySelector('[data-testid="vb-summary"]')?.innerText || '',
            rect: root.getBoundingClientRect().toJSON(),
            dock: document.querySelector('.results')?.getBoundingClientRect().toJSON(),
            scrollW: root.scrollWidth, clientW: root.clientWidth,
        }
    })()`)
    const vbChart = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return { error: 'no echarts' }
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.vb-chart'))
        if (!inst) return { error: 'no instance' }
        const option = inst.getOption()
        const series = option.series?.[0]
        return {
            categories: option.yAxis?.[0]?.data || [],
            yAxisDepthInverse: option.yAxis?.[1]?.inverse === true,
            dataLength: series?.data?.length || 0,
            values: (series?.data || []).map(item => item.value),
            names: (series?.data || []).map(item => item.layerName),
            selectedFlags: (series?.data || []).map(item => Boolean(item.selected)),
            colors: (series?.data || []).map(item => item.itemStyle?.color),
        }
    })()`)
    check('底栏深度向下分层柱：17 层（y 轴反向/深度向下），煤3-1 厚度 3.24 高亮',
        Boolean(vbDom) && vbDom.columnCanvas && vbChart && vbChart.dataLength === vbFirst.result.layers.length
        && vbChart.dataLength === 17 && vbChart.yAxisDepthInverse === true
        && vbChart.categories.length === 17 && vbChart.categories.includes('煤3-1')
        && vbChart.values[vbChart.categories.indexOf('煤3-1')] === 3.24
        && vbChart.selectedFlags.filter(Boolean).length === 1
        && vbChart.names[vbChart.selectedFlags.indexOf(true)] === '煤3-1'
        && vbDom.selectedLayer === '煤3-1',
        JSON.stringify({ layers: vbChart?.dataLength, cats: vbChart?.categories?.length, coal: vbChart?.values?.[vbChart?.categories?.indexOf('煤3-1')] }))
    check('邻孔距离条形图（8 邻孔、J707 186.95 m、条宽归一）与右侧顶底厚/追溯',
        Boolean(vbDom) && vbDom.rows.length === 8 && vbDom.rows[0].code === 'J707'
        && vbDom.rows[0].distance === '186.95 m' && vbDom.rows.every(row => row.barWidth && row.barWidth.endsWith('%'))
        && vbDom.metrics.length === 3 && vbDom.metrics[0] === '104.83' && vbDom.metrics[1] === '108.08' && vbDom.metrics[2] === '3.24'
        && vbDom.selectedTop === '104.83' && vbDom.selectedBottom === '108.08'
        && vbDom.point.includes('37428072.485') && vbDom.point.includes('4300144.085')
        && vbDom.trace.length >= 2 && vbDom.trace.some(item => /^(excel|sqlite|modeling-input):/.test(item))
        && vbDom.trace.some(item => item.includes('virtual_borehole'))
        && vbDom.summaryText.includes('不混入统计孔数')
        && vbDom.scrollW <= vbDom.clientW + 1,
        JSON.stringify({ rows: vbDom?.rows?.slice(0, 2), metrics: vbDom?.metrics, trace: vbDom?.trace, point: vbDom?.point?.slice(0, 60) }))
    await screenshot('1920-virtual')

    // 仅确认点时发请求：拖线/输入不发，确认/点选才发
    const vbCountBefore = javaRequests('virtual').length
    await evaluate(`(() => {
        const line = __geomine.handles.sectionStore.line
        line.a.x = ${GOLDEN.a.x + 1234}; line.b.x = ${GOLDEN.b.x - 1234}
        return true
    })()`)
    await sleep(700)
    check('拖动/改动勘探线不自动请求虚拟孔', javaRequests('virtual').length === vbCountBefore,
        `${vbCountBefore} → ${javaRequests('virtual').length}`)
    const xyTarget = { x: VIRTUAL_MIDPOINT.x + 100, y: VIRTUAL_MIDPOINT.y + 80 }
    await evaluate(`(() => {
        const setInput = ${SET_INPUT}
        const x = document.querySelector('.virtual-sample-panel input[aria-label="虚拟孔工程 X"]')
        const y = document.querySelector('.virtual-sample-panel input[aria-label="虚拟孔工程 Y"]')
        if (!x || !y) return false
        setInput(x, ${JSON.stringify(String(xyTarget.x))})
        setInput(y, ${JSON.stringify(String(xyTarget.y))})
        return true
    })()`)
    await sleep(400)
    check('修改工程 XY 未确认前不发请求', javaRequests('virtual').length === vbCountBefore)
    await evaluate(`document.querySelector('[data-testid="virtual-xy-confirm"]')?.click()`)
    const xyApplied = await poll(`(() => {
        const i = __geomine.virtualBorehole.info()
        return i.point.x === ${xyTarget.x} && i.point.y === ${xyTarget.y} && i.lastConfirmed.reason === 'engineering-input' && !i.loading ? 1 : 0
    })()`, { timeout: 30000 })
    const xyReq = javaRequests('virtual')
    const xyBody = JSON.parse(xyReq[xyReq.length - 1].postData || '{}')
    check('工程 XY 确认后才发请求（点/版本/全量实孔参数正确）',
        xyApplied === 1 && xyReq.length === vbCountBefore + 1
        && xyBody.point?.x === xyTarget.x && xyBody.point?.y === xyTarget.y
        && String(xyBody.modelVersionId) === VERSION_ID && xyBody.useResourceBoreholes === true,
        JSON.stringify(xyBody))
    // 场景点选
    const canvasRect = await evaluateJson(`(() => { const c = document.querySelector('.scene-canvas canvas'); const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
    const pickStart = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.virtual-sample-panel button')].find(el => el.textContent.includes('场景点选'))
        if (!btn) return false
        btn.click(); return true
    })()`)
    const pickingState = await poll(`__geomine.handles.virtualBoreholeStore.scenePicking ? 1 : 0`, { timeout: 5000 })
    await mouseClick(Math.round(canvasRect.x + canvasRect.w * 0.5), Math.round(canvasRect.y + canvasRect.h * 0.55))
    const pickApplied = await poll(`(() => {
        const i = __geomine.virtualBorehole.info()
        return !__geomine.handles.virtualBoreholeStore.scenePicking && i.lastConfirmed.reason === 'scene-pick' && i.result && !i.loading ? JSON.stringify({ point: i.point, result: i.result.usedNeighbors }) : 0
    })()`, { timeout: 30000 })
    const pickState = pickApplied ? JSON.parse(pickApplied) : null
    const pickBody = JSON.parse(javaRequests('virtual').slice(-1)[0]?.postData || '{}')
    check('三维场景点选确认后请求并落点（请求点 = 确认点）',
        pickStart === true && pickingState === 1 && Boolean(pickState)
        && javaRequests('virtual').length === vbCountBefore + 2
        && near(pickBody.point?.x, pickState.point.x, 1e-6) && near(pickBody.point?.y, pickState.point.y, 1e-6),
        JSON.stringify({ point: pickState?.point, body: pickBody.point }))

    // 选段标亮虚拟柱对应深度 + 右侧顶底厚随选段/响应切换
    const layerPick = await evaluateAwaitJson(`(async () => {
        const info = __geomine.virtualBorehole.info()
        const layers = [...info.layers].sort((a, b) => a.topDepthM - b.topDepthM)
        const target = layers.find(layer => layer.layerName !== '煤3-1' && layer.thicknessM > 1) || layers[0]
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector('.vb-chart')
        const inst = getInstance && getInstance(dom)
        if (!inst) return { error: 'no instance' }
        const midDepth = (target.topDepthM + target.bottomDepthM) / 2
        const px = inst.convertToPixel({ xAxisIndex: 0, yAxisIndex: 1 }, [0.5, midDepth])
        if (!Array.isArray(px)) return { error: 'no pixel', target }
        const rect = dom.getBoundingClientRect()
        return { layer: target, x: Math.round(rect.left + px[0]), y: Math.round(rect.top + px[1]) }
    })()`)
    if (layerPick && !layerPick.error) await mouseClick(layerPick.x, layerPick.y)
    await sleep(400)
    let vbSelected = await evaluateJson(`(() => {
        const root = document.querySelector('.virtual-borehole')
        return {
            selected: root.dataset.selectedLayer, top: root.dataset.selectedTop, bottom: root.dataset.selectedBottom,
            metrics: [...root.querySelectorAll('.vb-key-metrics b')].map(el => el.textContent.trim()),
            storeSelected: __geomine.virtualBorehole.info().selectedLayerName,
            storeLayer: __geomine.virtualBorehole.info().selectedLayer,
        }
    })()`)
    let selectionVia = 'chart-click'
    if (!layerPick || layerPick.error || vbSelected.selected !== layerPick.layer.layerName) {
        // 退化路径：下拉选段也走同一 store.selectedLayer；仍核对标亮字段
        const name = layerPick?.layer?.layerName || vbFirst.result.layers.find(l => l.layerName !== '煤3-1')?.layerName || vbFirst.result.layers[0].layerName
        await evaluate(`__geomine.virtualBorehole.selectLayer(${JSON.stringify(name)})`)
        await sleep(300)
        vbSelected = await evaluateJson(`(() => {
            const root = document.querySelector('.virtual-borehole')
            return {
                selected: root.dataset.selectedLayer, top: root.dataset.selectedTop, bottom: root.dataset.selectedBottom,
                metrics: [...root.querySelectorAll('.vb-key-metrics b')].map(el => el.textContent.trim()),
                storeSelected: __geomine.virtualBorehole.info().selectedLayerName,
                storeLayer: __geomine.virtualBorehole.info().selectedLayer,
            }
        })()`)
        selectionVia = 'select-fallback'
    }
    const chosenLayer = vbSelected.storeLayer
    const vbChartAfterSelect = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.vb-chart'))
        if (!inst) return null
        const data = inst.getOption().series?.[0]?.data || []
        return data.filter(item => item.selected).map(item => item.layerName)
    })()`)
    check('选段（点分层柱/下拉）标亮对应深度并同步右侧顶/底/厚',
        Boolean(chosenLayer) && vbSelected.selected === chosenLayer.layerName
        && near(Number(vbSelected.top), chosenLayer.topDepthM, 1e-6)
        && near(Number(vbSelected.bottom), chosenLayer.bottomDepthM, 1e-6)
        && vbSelected.metrics[0] === chosenLayer.topDepthM.toFixed(2)
        && vbSelected.metrics[1] === chosenLayer.bottomDepthM.toFixed(2)
        && vbSelected.metrics[2] === chosenLayer.thicknessM.toFixed(2)
        && Array.isArray(vbChartAfterSelect) && vbChartAfterSelect.length === 1 && vbChartAfterSelect[0] === chosenLayer.layerName,
        JSON.stringify({ via: selectionVia, selected: vbSelected, chartSelected: vbChartAfterSelect }))

    // 点邻孔：未加载实孔只标位置；加载后标亮同源实孔
    const neighborEmptyBefore = await evaluate(`__geomine.virtualBorehole.info().neighborMark.status`)
    await evaluate(`document.querySelector('.neighbor-row[data-neighbor-code="J707"]')?.click()`)
    await sleep(600)
    const neighborUnloaded = await evaluateJson(`(() => {
        const info = __geomine.virtualBorehole.info()
        const marker = __geomine.handles.sceneManager.scene.getObjectByName('__neighbor_marker_J707__')
        return {
            selected: info.selectedNeighborCode, mark: info.neighborMark,
            marker: Boolean(marker),
            rowSelected: document.querySelector('.neighbor-row[data-neighbor-code="J707"]')?.classList.contains('selected') || false,
            domMark: document.querySelector('[data-testid="neighbor-mark"]')?.innerText || '',
        }
    })()`)
    check('点邻孔（实孔未加载）：只标位置并明确说明，不伪造实孔高亮',
        neighborUnloaded.selected === 'J707' && neighborUnloaded.mark.status === 'position-only'
        && neighborUnloaded.mark.detail.includes('未加载') && neighborUnloaded.marker === true
        && neighborUnloaded.rowSelected === true && neighborUnloaded.domMark.includes('J707')
        && neighborUnloaded.mark.modelId === null,
        JSON.stringify(neighborUnloaded))
    await evaluateAwaitJson(`(async () => {
        const resources = __geomine.handles.resourceStore
        await resources.ensure('borehole')
        const row = (resources.rows.borehole || []).find(item => item.code === 'J707')
        if (row) resources.load(row, 'render')
        return Boolean(row)
    })()`)
    const j707Loaded = await poll(`(() => {
        const m = __geomine.info().models.find(item => item.type === 'borehole' && item.id === 'borehole:J707')
        return m ? 1 : 0
    })()`, { timeout: 30000 })
    await evaluate(`__geomine.virtualBorehole.selectNeighbor(null)`)
    await sleep(250)
    const markerGone = await evaluate(`Boolean(__geomine.handles.sceneManager.scene.getObjectByName('__neighbor_marker_J707__'))`)
    await evaluate(`document.querySelector('.neighbor-row[data-neighbor-code="J707"]')?.click()`)
    await sleep(700)
    const neighborLoaded = await evaluateJson(`(() => {
        const info = __geomine.virtualBorehole.info()
        const marker = __geomine.handles.sceneManager.scene.getObjectByName('__neighbor_marker_J707__')
        return {
            selected: info.selectedNeighborCode, mark: info.neighborMark, marker: Boolean(marker),
            domMark: document.querySelector('[data-testid="neighbor-mark"]')?.innerText || '',
        }
    })()`)
    check('实孔加载后点邻孔：标亮同源实孔 J707（标记/状态/DOM），取消后标记清除',
        j707Loaded === 1 && markerGone === false && neighborLoaded.selected === 'J707'
        && neighborLoaded.mark.status === 'loaded' && neighborLoaded.mark.modelId === 'borehole:J707'
        && neighborLoaded.mark.detail.includes('已标亮同源实孔') && neighborLoaded.marker === true
        && neighborLoaded.domMark.includes('已标亮同源实孔'),
        JSON.stringify({ loaded: j707Loaded, markerGone, neighborLoaded }))

    // 邻孔为空 / 无结果明确显示；不混入统计孔数
    const synth = { ...javaVb, usedNeighbors: 0, nearestDistanceM: null, neighbors: [] }
    await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.virtualBoreholeStore
        window.__p6eSyntheticVb = ${JSON.stringify(synth)}
        store.setProvider(async () => window.__p6eSyntheticVb)
        await store.sample({ x: ${VIRTUAL_MIDPOINT.x}, y: ${VIRTUAL_MIDPOINT.y} }, 'manual')
        await new Promise(r => setTimeout(r, 300))
        return true
    })()`)
    const emptyNeighbors = await evaluateJson(`(() => {
        const info = __geomine.virtualBorehole.info()
        const el = document.querySelector('[data-testid="vb-neighbors-empty"]')
        const pane = document.querySelector('[data-testid="vb-neighbors"]')
        return {
            neighborsEmpty: info.neighborsEmpty,
            emptyDom: el ? (el.textContent || el.innerText || '').trim() : '',
            neighborsText: pane ? (pane.textContent || '').trim() : '',
            layers: info.layers?.length,
        }
    })()`)
    check('邻孔为空明确显示（不静默省略），分层柱仍可用',
        emptyNeighbors.neighborsEmpty === true
        && (emptyNeighbors.emptyDom.includes('邻孔为空') || emptyNeighbors.neighborsText.includes('邻孔为空'))
        && (emptyNeighbors.emptyDom.includes('无结果') || emptyNeighbors.neighborsText.includes('无结果'))
        && emptyNeighbors.layers === javaVb.layers.length,
        JSON.stringify(emptyNeighbors))
    await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.virtualBoreholeStore
        store.setProvider(async () => { throw new Error('虚拟孔测试失败') })
        await store.sample({ x: ${VIRTUAL_MIDPOINT.x}, y: ${VIRTUAL_MIDPOINT.y} }, 'manual')
        await new Promise(r => setTimeout(r, 300))
        return true
    })()`)
    const noResult = await evaluateJson(`(() => {
        const info = __geomine.virtualBorehole.info()
        return {
            result: Boolean(info.result), error: info.error,
            errorDom: document.querySelector('[data-testid="vb-error"]')?.innerText || '',
            emptyDom: document.querySelector('[data-testid="vb-empty"]')?.innerText || '',
            neighborsText: document.querySelector('[data-testid="vb-neighbors"]')?.innerText || '',
        }
    })()`)
    check('无结果/失败明确显示（错误文案 + 尚无结果占位，不保留旧结果）',
        noResult.result === false && String(noResult.error || '').includes('虚拟孔测试失败')
        && noResult.errorDom.includes('虚拟孔测试失败')
        && (noResult.emptyDom.includes('尚无结果') || noResult.neighborsText.includes('尚无结果')),
        JSON.stringify(noResult))
    await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.virtualBoreholeStore
        store.setProvider(null)
        await store.sample({ x: ${VIRTUAL_MIDPOINT.x}, y: ${VIRTUAL_MIDPOINT.y} }, 'manual')
        await new Promise(r => setTimeout(r, 300))
        return true
    })()`)
    await evaluateAwaitJson(`(async () => { await __geomine.handles.statisticsStore.load({ force: true }); return true })()`)
    await sleep(200)
    const statsVbAfter = await evaluateJson(`(() => {
        const d = __geomine.statistics.info()
        return { loaded: d.loaded, kpis: d.kpis }
    })()`)
    check('虚拟孔不混入统计孔数、不改版本统计（全量统计仍 182 孔 / 3268 段）',
        statsVbAfter.loaded === true && statsVbAfter.kpis.boreholes === 182
        && statsVbAfter.kpis.segments === 3268,
        JSON.stringify({ after: statsVbAfter.kpis.boreholes, segments: statsVbAfter.kpis.segments }))
    evidence.virtual = { vbBody, vbDom: { ...vbDom, trace: vbDom?.trace?.slice(0, 4) }, vbChart: { ...vbChart, values: undefined, names: undefined, colors: undefined }, selectionVia, vbSelected: { selected: vbSelected.selected, metrics: vbSelected.metrics }, neighborUnloaded, neighborLoaded, emptyNeighbors, noResult }

    // ---------- 7) 测量：两点记录 / 高亮 / 删除双边同步 / 预览 Esc ----------
    await navigate('measure')
    await evaluate(`__geomine.measure.enable(true)`)
    await sleep(500)
    await evaluate(`__geomine.setView({ azimuth: 55, elevation: 30, distanceFactor: 1.0 })`)
    await sleep(700)
    const box = await evaluateJson(`__geomine.info().box`)
    const size = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]
    const pointA = [box.min[0] + size[0] * 0.32, box.max[1], box.min[2] + size[2] * 0.38]
    const pointB = [box.min[0] + size[0] * 0.68, box.max[1], box.min[2] + size[2] * 0.62]
    const screenA = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(pointA)})`)
    const screenB = await evaluateJson(`__geomine.projectWorld(${JSON.stringify(pointB)})`)
    const clickA = { x: Math.round(screenA.x), y: Math.round(screenA.y) }
    const clickB = { x: Math.round(screenB.x), y: Math.round(screenB.y) }

    // 未完成仅预览、Esc 取消
    await mouseClick(clickA.x, clickA.y)
    await sleep(200)
    await mouseMove(clickB.x, clickB.y)
    await sleep(300)
    const pendingMeasure = await evaluateJson(`__geomine.measure.info()`)
    check('测量未完成仅预览（第一点/预览线可见，不追加记录）',
        pendingMeasure.count === 0 && pendingMeasure.pending?.active === true
        && pendingMeasure.pending?.previewVisible === true,
        JSON.stringify({ count: pendingMeasure.count, pending: pendingMeasure.pending }))
    await pressEscape()
    await sleep(300)
    const pendingAfterEsc = await evaluateJson(`__geomine.measure.info()`)
    check('Esc 取消未完成拾取（预览清除、记录数不变）',
        pendingAfterEsc.count === 0 && pendingAfterEsc.pending?.active === false
        && pendingAfterEsc.pending?.previewVisible === false,
        JSON.stringify({ count: pendingAfterEsc.count, pending: pendingAfterEsc.pending }))

    // 完成两条记录（含底栏工程 XYZ + 距离 m）
    await mouseClick(clickA.x, clickA.y)
    await sleep(180)
    await mouseClick(clickB.x, clickB.y)
    await poll(`__geomine.measure.info().count === 1 ? 1 : 0`, { timeout: 6000 })
    await mouseClick(clickA.x, clickA.y)
    await sleep(180)
    await mouseClick(clickB.x, clickB.y)
    await poll(`__geomine.measure.info().count === 2 ? 1 : 0`, { timeout: 6000 })
    await sleep(300)
    const measureFirst = await evaluateJson(`(() => {
        const info = __geomine.measure.info()
        const rows = [...document.querySelectorAll('[data-testid="measure-record-row"]')].map(row => ({
            id: row.dataset.recordId, text: row.innerText.replace(/\\s+/g, ' ').trim(), selected: row.classList.contains('selected'),
        }))
        const rec = info.records[0]
        return {
            count: info.count, records: info.records.length, toolCount: info.toolResultCount,
            rows, rec,
            readoutVisible: Boolean(document.querySelector('.measure-readout')),
        }
    })()`)
    const rec0 = measureFirst.rec
    const independent = rec0?.startEngineering && rec0?.endEngineering
        ? Math.hypot(
            rec0.endEngineering.x - rec0.startEngineering.x,
            rec0.endEngineering.y - rec0.startEngineering.y,
            rec0.endEngineering.z - rec0.startEngineering.z,
        )
        : null
    check('两点完成后底栏追加工程 XYZ 与距离 m（独立复算一致）',
        measureFirst.count === 2 && measureFirst.rows.length === 2
        && measureFirst.rows[0].text.includes(rec0.startEngineering.x.toFixed(3))
        && measureFirst.rows[0].text.includes(rec0.endEngineering.x.toFixed(3))
        && measureFirst.rows[0].text.includes(`${independent.toFixed(2)} m`)
        && independent !== null && Math.abs(independent - rec0.engineeringDistance) < 1e-6
        && Math.abs(rec0.distance - independent) < 1e-6
        && Boolean(rec0.basisSource),
        JSON.stringify({ dist: round(independent, 6), row: measureFirst.rows[0]?.text, basis: rec0.basisSource }))

    // 显示倍率不参与距离；关工具保留已完成记录
    await evaluate(`__geomine.setVerticalScale(5)`)
    await sleep(450)
    const afterScaleMeasure = await evaluateJson(`(() => { const r = __geomine.measure.info().records[0]; return { dist: r.engineeringDistance, scene: r.sceneDistance, eng: r.endEngineering } })()`)
    await evaluate(`__geomine.setVerticalScale(20)`)
    check('显示倍率不参与工程距离（倍率 5× 后同记录距离不变）',
        near(afterScaleMeasure.dist, rec0.engineeringDistance, 1e-9)
        && near(afterScaleMeasure.eng.z, rec0.endEngineering.z, 1e-9),
        `${round(rec0.engineeringDistance, 3)} → ${round(afterScaleMeasure.dist, 3)}`)
    await evaluate(`__geomine.measure.enable(false)`)
    await sleep(350)
    const measureOff = await evaluateJson(`(() => ({ info: __geomine.measure.info(), enabled: __geomine.measure.info().enabled }))()`)
    await evaluate(`__geomine.measure.enable(true)`)
    await sleep(350)
    const measureOnAgain = await evaluateJson(`__geomine.measure.info()`)
    check('关闭测量工具保留已完成记录（重新开启仍在）',
        measureOff.info.count === 2 && measureOff.enabled === false
        && measureOnAgain.count === 2 && measureOnAgain.toolResultCount === 2,
        `${measureOff.info.count} → ${measureOnAgain.count}`)

    // 点记录高亮三维线段（底栏/右栏），删除双边同步
    const id1 = measureFirst.rows[0].id
    const ids = await evaluateJson(`__geomine.measure.info().records.map(r => r.id)`)
    const id2 = ids.find(id => id !== id1)
    const row1 = await evaluate(`(() => {
        const row = document.querySelector('[data-testid="measure-record-row"][data-record-id="' + ${JSON.stringify(id1)} + '"]')
        if (!row) return null
        const r = row.getBoundingClientRect()
        return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (row1) await mouseClick(row1.x, row1.y)
    await sleep(350)
    const highlight1 = await evaluateJson(`(() => {
        const info = __geomine.measure.info()
        return {
            highlightedId: info.highlightedId, toolHighlightedId: info.toolHighlightedId,
            highlight: info.highlight,
            rowSelected: document.querySelector('[data-testid="measure-record-row"][data-record-id="' + ${JSON.stringify(id1)} + '"]')?.classList.contains('selected') || false,
        }
    })()`)
    check('点底栏记录：高亮对应三维线段（工程橙 → 高亮青），行选中',
        highlight1.highlightedId === id1 && highlight1.toolHighlightedId === id1
        && highlight1.highlight?.lineColor === '#57def4'
        && highlight1.rowSelected === true,
        JSON.stringify({ hl: highlight1.highlightedId, tool: highlight1.toolHighlightedId, color: highlight1.highlight?.lineColor, row: highlight1.rowSelected }))
    // 点右栏记录同样高亮
    const panelRow2 = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('[data-testid="measure-panel-record"]')]
        const row = rows.find(el => el.dataset.recordId === ${JSON.stringify(id2)})
        if (!row) return null
        const r = row.getBoundingClientRect()
        return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (panelRow2) await mouseClick(panelRow2.x, panelRow2.y)
    await sleep(350)
    const highlight2 = await evaluateJson(`__geomine.measure.info()`)
    check('点右栏记录切换三维高亮到该线段',
        highlight2.highlightedId === id2 && highlight2.toolHighlightedId === id2
        && highlight2.highlight?.lineColor === '#57def4',
        JSON.stringify({ hl: highlight2.highlightedId, tool: highlight2.toolHighlightedId }))
    // 删除 id1（点行内 ×）→ 列表与三维线段同步移除
    const countBeforeDelete = await evaluateJson(`__geomine.measure.info().count`)
    await evaluate(`(() => {
        const row = document.querySelector('[data-testid="measure-record-row"][data-record-id="' + ${JSON.stringify(id1)} + '"]')
        row?.querySelector('button')?.click()
        return true
    })()`)
    await sleep(450)
    const afterDelete = await evaluateJson(`(() => {
        const info = __geomine.measure.info()
        return {
            count: info.count, toolCount: info.toolResultCount,
            ids: info.records.map(r => r.id),
            rowIds: [...document.querySelectorAll('[data-testid="measure-record-row"]')].map(el => el.dataset.recordId),
            highlightedId: info.highlightedId, toolHighlightedId: info.toolHighlightedId,
            highlight: info.highlight,
        }
    })()`)
    check('删除记录列表与三维线段双边同步（记录/工具/行 DOM 同时移除）',
        countBeforeDelete === 2 && afterDelete.count === 1 && afterDelete.toolCount === 1
        && afterDelete.ids.length === 1 && afterDelete.ids[0] === id2
        && afterDelete.rowIds.length === 1 && afterDelete.rowIds[0] === id2
        && !afterDelete.ids.includes(id1),
        JSON.stringify(afterDelete))
    // 清空同步
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.measure-actions button')].find(el => el.textContent.includes('清空记录'))
        btn?.click(); return true
    })()`)
    await sleep(400)
    const afterClearMeasure = await evaluateJson(`(() => { const info = __geomine.measure.info(); return { count: info.count, toolCount: info.toolResultCount, rows: document.querySelectorAll('[data-testid="measure-record-row"]').length } })()`)
    check('清空记录双边同步（记录/三维工具/底栏行）',
        afterClearMeasure.count === 0 && afterClearMeasure.toolCount === 0 && afterClearMeasure.rows === 0,
        JSON.stringify(afterClearMeasure))
    await screenshot('1920-measure')
    evidence.measure = {
        rec0, independent, rows: measureFirst.rows, measureOffCount: measureOff.info.count,
        highlight1: { id: highlight1.highlightedId, color: highlight1.highlight?.lineColor },
        highlight2: { id: highlight2.highlightedId }, afterDelete,
        scaleStable: afterScaleMeasure,
    }

    // ---------- 8) 1280×800 两尺寸：无横向溢出、底栏不拥挤（方案 A 风格） ----------
    await setViewport(1280, 800)
    // 8a) 三轴剖切 1280
    await navigate('clip', 1280, 800)
    await poll(`document.querySelector('.clip-result-panel') && __geomine.clip.info().enabled ? 1 : 0`, { timeout: 15000 })
    await evaluate(`__geomine.clip.setAxis('x')`)
    await sleep(200)
    await evaluate(`__geomine.clip.seekEngineering(37428192.485)`)
    await poll(`(() => { const c = __geomine.clip.info(); return !c.building && Math.abs((c.applied?.engPosition ?? -1) - 37428192.485) < 1e-3 && c.applied?.triangleCount > 0 ? 1 : 0 })()`, { timeout: 20000 })
    await sleep(300)
    const clipLayout = await evaluateJson(`(() => {
        const panel = document.querySelector('.clip-result-panel')
        const side = document.querySelector('.clip-side')
        const wrap = document.querySelector('.clip-chart-wrap')
        const canvas = document.querySelector('.clip-samples-chart canvas')
        const dock = document.querySelector('.results')
        const rect = el => el ? el.getBoundingClientRect().toJSON() : null
        return {
            vw: innerWidth, vh: innerHeight,
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            dock: rect(dock), panel: rect(panel), side: rect(side), wrap: rect(wrap),
            canvas: canvas ? { w: canvas.width, h: canvas.height } : null,
            sideScroll: side ? side.scrollHeight : 0, sideClient: side ? side.clientHeight : 0,
            sideInside: Boolean(side && panel && side.getBoundingClientRect().right <= panel.getBoundingClientRect().right + 1
                && side.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1),
            samples: Number(panel?.dataset.sampleCount || 0),
        }
    })()`)
    check('1280 三轴剖切：无横向溢出、底栏约 216 px、阶梯图与右侧读数不拥挤',
        clipLayout.overflowX === false && clipLayout.dock.height >= 210 && clipLayout.dock.height <= 220
        && clipLayout.canvas && clipLayout.canvas.w > 200 && clipLayout.canvas.h > 60
        && clipLayout.sideScroll <= clipLayout.sideClient + 2 && clipLayout.sideInside
        && clipLayout.wrap.width > 300 && clipLayout.samples >= 1,
        JSON.stringify({ dock: clipLayout.dock?.height, canvas: clipLayout.canvas, side: [clipLayout.sideScroll, clipLayout.sideClient], wrapW: clipLayout.wrap?.width }))
    await screenshot('1280-clip')

    // 8b) 沉陷阶段 1280
    await navigate('settlement', 1280, 800)
    await poll(`__geomine.settlement.info().capability === 'ready' ? 1 : 0`, { timeout: 60000 })
    await evaluate(`__geomine.settlement.enable(true)`)
    await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 120000 })
    await poll(`__geomine.handles.settlementStore.profile ? 1 : 0`, { timeout: 30000 })
    await evaluateAwaitJson(`__geomine.settlement.waitPrefetch(8000)`)
    await sleep(400)
    const settleLayout = await evaluateJson(`(() => {
        const root = document.querySelector('.settlement-profile')
        const dock = document.querySelector('.results')
        const left = root?.querySelector('.sp-left')
        const right = root?.querySelector('.sp-right')
        const rect = el => el ? el.getBoundingClientRect().toJSON() : null
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            dock: rect(dock), root: rect(root), left: rect(left), right: rect(right),
            scrollH: root ? root.scrollHeight : 0, clientH: root ? root.clientHeight : 0,
            chartCanvas: (() => { const c = root?.querySelector('.sp-chart canvas'); return c ? { w: c.width, h: c.height } : null })(),
            timelineCanvas: (() => { const c = root?.querySelector('.sp-timeline-chart canvas'); return c ? { w: c.width, h: c.height } : null })(),
            chips: root ? root.querySelectorAll('.sp-month-chip').length : 0,
            inside: Boolean(left && right && right.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1),
        }
    })()`)
    check('1280 沉陷阶段：无横向溢出、底栏约 216 px、双图与月份不拥挤',
        settleLayout.overflowX === false && settleLayout.dock.height >= 210 && settleLayout.dock.height <= 220
        && settleLayout.scrollH <= settleLayout.clientH + 2 && settleLayout.inside
        && settleLayout.chartCanvas && settleLayout.chartCanvas.w > 200 && settleLayout.chartCanvas.h > 40
        && settleLayout.timelineCanvas && settleLayout.timelineCanvas.w > 100 && settleLayout.timelineCanvas.h > 40
        && settleLayout.chips === 4,
        JSON.stringify({ dock: settleLayout.dock?.height, chart: settleLayout.chartCanvas, timeline: settleLayout.timelineCanvas, left: settleLayout.left?.width, right: settleLayout.right?.width }))
    await screenshot('1280-settlement')

    // 8c) 虚拟孔 1280
    await navigate('virtual', 1280, 800)
    await poll(`__geomine.virtualBorehole.info().result?.usedNeighbors === 8 ? 1 : 0`, { timeout: 40000 })
    await sleep(400)
    const vbLayout = await evaluateJson(`(() => {
        const root = document.querySelector('.virtual-borehole')
        const dock = document.querySelector('.results')
        const rect = el => el ? el.getBoundingClientRect().toJSON() : null
        const col = root?.querySelector('.vb-column-wrap')
        const nb = root?.querySelector('.vb-neighbors')
        const brief = root?.querySelector('.vb-brief')
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            dock: rect(dock), root: rect(root), col: rect(col), nb: rect(nb), brief: rect(brief),
            rootScrollW: root ? root.scrollWidth : 0, rootClientW: root ? root.clientWidth : 0,
            chart: Boolean(root?.querySelector('.vb-chart canvas')),
            rows: root ? root.querySelectorAll('.neighbor-row').length : 0,
            metrics: [...(root?.querySelectorAll('.vb-key-metrics b') || [])].map(el => el.textContent.trim()),
            inside: Boolean(root && brief && brief.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1),
        }
    })()`)
    check('1280 虚拟孔：无横向溢出、底栏加高不拥挤、分层柱/邻孔/右侧读数完整',
        vbLayout.overflowX === false && vbLayout.dock.height >= 360 && vbLayout.dock.height <= 400
        && vbLayout.rootScrollW <= vbLayout.rootClientW + 1 && vbLayout.inside
        && vbLayout.chart === true && vbLayout.rows === 8
        && vbLayout.metrics[0] === '104.83' && vbLayout.metrics[2] === '3.24'
        && vbLayout.col.width >= 120 && vbLayout.nb.width >= 140 && vbLayout.brief.width >= 200,
        JSON.stringify({ dock: vbLayout.dock?.height, root: vbLayout.root, cols: [vbLayout.col?.width, vbLayout.nb?.width, vbLayout.brief?.width], scroll: [vbLayout.rootScrollW, vbLayout.rootClientW] }))
    await screenshot('1280-virtual')

    // 8d) 测量 1280
    await navigate('measure', 1280, 800)
    await evaluate(`__geomine.measure.enable(true)`)
    await sleep(500)
    const measureLayout = await evaluateJson(`(() => {
        const dock = document.querySelector('.results')
        const card = document.querySelector('.measure-result .measure-table-card')
        const panel = document.querySelector('.measure-panel')
        const rect = el => el ? el.getBoundingClientRect().toJSON() : null
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            dock: rect(dock), card: rect(card), panel: rect(panel),
            cardScrollW: card ? card.scrollWidth : 0, cardClientW: card ? card.clientWidth : 0,
            actions: Boolean(document.querySelector('.measure-actions')),
        }
    })()`)
    check('1280 测量：无横向溢出、底栏记录卡片与右栏面板不拥挤',
        measureLayout.overflowX === false && measureLayout.dock.height >= 210 && measureLayout.dock.height <= 220
        && measureLayout.cardScrollW <= measureLayout.cardClientW + 1
        && measureLayout.actions === true && measureLayout.panel.width > 200,
        JSON.stringify({ dock: measureLayout.dock?.height, card: [measureLayout.cardScrollW, measureLayout.cardClientW], panel: measureLayout.panel?.width }))
    await screenshot('1280-measure')

    // 8e) 勘探线 + 沉陷叠加细条 1280
    await navigate('section', 1280, 800)
    await poll(`(() => {
        const info = __geomine.section.info()
        return info.enabled && info.built && info.built.objectCount === 8 && info.objectCount === 8 && info.ringCount === 27 ? 1 : 0
    })()`, { timeout: 60000 })
    await poll(`__geomine.settlement.info().capability === 'ready' ? 1 : 0`, { timeout: 60000 })
    await evaluate(`__geomine.settlement.enable(true)`)
    await poll(`__geomine.settlement.info().boundLayers === 8 && __geomine.handles.settlementStore.availableLayers.length === 8 ? 1 : 0`, { timeout: 120000 })
    await evaluate(`__geomine.handles.workspaceStore.openDock('section')`)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await poll(`(() => {
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        return strip && strip.dataset.state === 'ready' && strip.dataset.exact === '1' && strip.dataset.layer === 'L06' ? 1 : 0
    })()`, { timeout: 20000 })
    await sleep(450)
    const sectionLayout = await evaluateJson(`(() => {
        const dock = document.querySelector('.results')
        const scene = document.querySelector('.scene')
        const chart = document.querySelector('.profile-chart')
        const thick = document.querySelector('.thickness-panel')
        const thickCanvas = document.querySelector('.thickness-chart canvas')
        const strip = document.querySelector('[data-testid="section-settlement-strip"]')
        const stripCanvas = strip?.querySelector('.ss-chart canvas')
        const readout = document.querySelector('.profile-readout')
        const rect = el => el ? el.getBoundingClientRect().toJSON() : null
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            dock: rect(dock), scene: rect(scene), chart: rect(chart), thick: rect(thick), strip: rect(strip), readout: rect(readout),
            chartCanvas: (() => { const c = document.querySelector('.profile-chart canvas'); return c ? { w: c.width, h: c.height } : null })(),
            thickCanvas: thickCanvas ? { w: thickCanvas.width, h: thickCanvas.height } : null,
            stripCanvas: stripCanvas ? { w: stripCanvas.width, h: stripCanvas.height } : null,
            stripState: strip?.dataset.state || '', stripLayer: strip?.dataset.layer || '',
            inside: Boolean(strip && thick && strip.getBoundingClientRect().left >= thick.getBoundingClientRect().left
                && strip.getBoundingClientRect().right <= thick.getBoundingClientRect().right + 1
                && strip.getBoundingClientRect().top >= thick.getBoundingClientRect().top
                && strip.getBoundingClientRect().bottom <= thick.getBoundingClientRect().bottom + 1),
            readoutThick: __geomine.link.readout().thicknessM,
        }
    })()`)
    check('1280 勘探线 + 沉陷细条：无溢出、主图/厚度/细条不拥挤且细条独立标轴',
        sectionLayout.overflowX === false && sectionLayout.dock.height >= 210 && sectionLayout.dock.height <= 220
        && sectionLayout.scene.height >= 300
        && sectionLayout.chartCanvas && sectionLayout.chartCanvas.w >= 650 && sectionLayout.chartCanvas.h > 60
        && sectionLayout.thickCanvas && sectionLayout.thickCanvas.w >= 650
        && sectionLayout.thick.height >= 56 && sectionLayout.thick.height <= 72
        && sectionLayout.inside && sectionLayout.stripCanvas && sectionLayout.stripCanvas.w > 80 && sectionLayout.stripCanvas.h > 12
        && sectionLayout.stripState === 'ready' && sectionLayout.stripLayer === 'L06'
        && near(sectionLayout.readoutThick, 3.174, 0.002),
        JSON.stringify({ dock: sectionLayout.dock?.height, scene: sectionLayout.scene?.height, chart: sectionLayout.chartCanvas, thickH: sectionLayout.thick?.height, thickCanvas: sectionLayout.thickCanvas, strip: sectionLayout.stripCanvas, inside: sectionLayout.inside }))
    await screenshot('1280-section-settlement-strip')
    evidence.layout = { clip: clipLayout, settlement: settleLayout, virtual: vbLayout, measure: measureLayout, section: sectionLayout }
    check('两尺寸（1920×1080 / 1280×800）截图与布局证据齐全',
        screenshots.some(name => name.startsWith('1920-')) && screenshots.some(name => name.startsWith('1280-')),
        screenshots.join(', '))



} catch (error) {
    console.error('验收脚本异常：', error)
    exitCode = 2
} finally {
    const failed = checks.filter(item => !item.ok)
    evidence.checks = checks
    evidence.failures = failed.map(item => item.name)
    evidence.finishedAt = new Date().toISOString()
    evidence.consoleLogs = consoleLogs.slice(-80)
    writeFileSync(path.join(OUT_DIR, 'p6e-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failed.length}/${checks.length} 通过`)
    if (failed.length) console.error('失败项：', failed.map(item => item.name).join(' | '))
    if (exitCode === 0 && failed.length) exitCode = 1
    process.exitCode = exitCode
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
