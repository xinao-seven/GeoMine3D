/**
 * P6c + P6d 验收：同屏状态与调度 + 勘探线双轴（s 剖面/厚度，d 扫掠趋势）。
 * P6d 布局调整（方案 A）：底栏只保留 2D 剖面 + 薄厚度条；扫掠趋势改为 3D 视口右上角浮动卡片。
 *
 * 前置：Java 18080（project 7 / version 7）+ 交付前端 5185（--mode java --remote=1）运行中。
 * 运行：node tools/verify-p6-linkage.mjs
 * 产物：docs/v2-p6-redesign/p6cd-layout/p6cd-evidence.json + 关键帧截图（1920/1280）。
 ****************************************************************/
import { spawn, execSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6cd-layout')
const CHROME = process.env.P6C_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6C_CDP_PORT || 9382)
const BASE = process.env.P6C_BASE || 'http://localhost:5185'
const JAVA = process.env.P6C_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PERF_SECONDS = Number(process.env.P6_PERF_SECONDS || 30)
const PERF_ROUNDS = Number(process.env.P6_PERF_ROUNDS || 3)
const PERF_ENABLED = process.env.P6_PERF_SKIP !== '1'
const S_PROBE = 6400

const GOLDEN = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    corridorHalfWidthM: 300,
}

mkdirSync(OUT_DIR, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}
const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol
const round = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : null)
function pct(values, p) {
    if (!values.length) return null
    const sorted = [...values].sort((a, b) => a - b)
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return round(sorted[idx], 3)
}

// ==================== Java 独立复算（不引用前端实现） ====================

let javaToken = ''
async function javaLogin() {
    const res = await fetch(`${JAVA}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })
    const body = await res.json()
    if (!res.ok || !body?.data?.accessToken) throw new Error(`Java 登录失败 HTTP ${res.status}`)
    javaToken = body.data.accessToken
}
async function javaPost(pathname, payload) {
    const res = await fetch(`${JAVA}${pathname}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${javaToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    if (!res.ok) throw new Error(`Java POST ${pathname} HTTP ${res.status}`)
    return (await res.json()).data
}
function ringCrossings(ring, s) {
    const raw = ring.vertices
    const pts = raw.slice()
    while (pts.length > 1 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-12
        && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-12) pts.pop()
    const out = []
    for (let i = 0; i < pts.length; i += 1) {
        const [s1, z1] = pts[i]
        const [s2, z2] = pts[(i + 1) % pts.length]
        if ((s1 > s) === (s2 > s)) continue
        if (s1 === s2) continue
        out.push(z1 + ((z2 - z1) * (s - s1)) / (s2 - s1))
    }
    return out.sort((a, b) => a - b)
}
async function javaExpected(d) {
    const body = {
        modelVersionId: '7',
        a: { x: GOLDEN.a.x, y: GOLDEN.a.y + d },
        b: { x: GOLDEN.b.x, y: GOLDEN.b.y + d },
        corridorHalfWidthM: GOLDEN.corridorHalfWidthM,
        useResourceBoreholes: true,
    }
    const [section, corridor] = await Promise.all([
        javaPost('/projects/7/analysis/section', body),
        javaPost('/projects/7/analysis/section-boreholes', body),
    ])
    const l06 = section.objects.find(obj => obj.objectCode === 'L06')
    const exterior = l06.rings.filter(ring => ring.role === 'EXTERIOR')
    const crossings = exterior.flatMap(ring => ringCrossings(ring, S_PROBE)).sort((a, b) => a - b)
    const thickness = crossings.length >= 2 ? crossings[1] - crossings[0] : null
    return {
        d,
        fullNetAreaM2: section.netAreaM2,
        l06NetAreaM2: l06.netAreaM2,
        topM: crossings[1] ?? null,
        bottomM: crossings[0] ?? null,
        thicknessM: thickness,
        holeCount: corridor.holeCount,
        segmentCount: corridor.segmentCount,
        objectCount: section.objectCount,
        ringCount: section.ringCount,
        body,
    }
}

// ==================== CDP ====================

const USE_SOFTWARE_GL = process.env.P6C_SOFTWARE === '1'
const chrome = spawn(CHROME, ['--headless=new',
    ...(USE_SOFTWARE_GL ? ['--disable-gpu', '--enable-unsafe-swiftshader'] : []),
    '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080', 'about:blank'],
{ stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const consoleLogs = []
const networkRequests = []

const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 100)}`)
    if (result.exceptionDetails) {
        throw new Error(`eval 失败: ${result.exceptionDetails.text} :: ${result.exceptionDetails.exception?.description ?? ''}`)
    }
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAwaitJson = async (expression) => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 20000, interval = 120 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value !== null && value !== undefined && value !== false && value !== 0) return value
        } catch {
            // 导航/重载期间执行上下文短暂销毁
        }
        await sleep(interval)
    }
    return null
}

async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}
async function clickAt(x, y, { moveFirst = true } = {}) {
    if (moveFirst) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}
async function screenshot(name) {
    try {
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        if (shot?.data) {
            writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
            return `docs/v2-p6-redesign/p6cd-layout/${name}.png`
        }
    } catch (err) {
        check(`截图 ${name}`, false, String(err))
    }
    return null
}
async function waitBridge(timeout = 45000) {
    return poll(`typeof window.__geomine === 'object' && typeof __geomine.link === 'object' ? 1 : 0`, { timeout })
}
async function setSweepAndWait(d, timeout = 20000) {
    await evaluate(`__geomine.link.setSweep(${d})`)
    return poll(`(() => {
        const st = __geomine.link.state()
        const sec = __geomine.section.info()
        if (sec.loading) return 0
        if (!st.appliedRing || Math.abs(st.appliedRing.d - ${d}) > 1e-3) return 0
        if (!st.applied || Math.abs(st.applied.position - ${d}) > 1e-3) return 0
        if (!sec.pairedSnapshotKey) return 0
        if (sec.corridor && sec.corridorSnapshotKey !== sec.pairedSnapshotKey) return 0
        return 1
    })()`, { timeout })
}
async function waitAppliedConverged(d, timeout = 12000) {
    return poll(`(() => {
        const st = __geomine.link.state()
        const sec = __geomine.section.info()
        return (!sec.loading && st.applied && Math.abs(st.applied.position - ${d}) < 1e-3
            && st.target && Math.abs(st.target.position - ${d}) < 1e-3) ? 1 : 0
    })()`, { timeout, interval: 80 })
}
async function resetToGolden(timeout = 20000) {
    await evaluate(`__geomine.link.reset('remote')`)
    await poll(`(() => {
        const line = __geomine.section.info().line
        const sec = __geomine.section.info()
        return (!sec.loading && Math.abs(line.a.x - ${GOLDEN.a.x}) < 1e-6 && Math.abs(line.a.y - ${GOLDEN.a.y}) < 1e-6
            && Math.abs(line.b.x - ${GOLDEN.b.x}) < 1e-6 && Math.abs(line.b.y - ${GOLDEN.b.y}) < 1e-6) ? 1 : 0
    })()`, { timeout })
    await evaluate(`__geomine.handles.sectionStore.finalizePending('reset-settle')`)
    await poll(`(() => !__geomine.section.info().loading ? 1 : 0)()`, { timeout })
}

// ==================== 注入 fetch 包装器（慢网/乱序/单路失败/404/请求流水） ====================

const INSTALL_FETCH = `(() => {
    if (window.__p6OrigFetch) return true
    window.__p6OrigFetch = window.fetch.bind(window)
    window.__p6Net = {
        calls: [], activeRings: 0, activeCorridors: 0,
        maxActiveRings: 0, maxActiveCorridors: 0,
        delayMs: 0, failNextRing: 0, failNextCorridor: 0, holdNextRing: 0, holdNextCorridor: 0,
    }
    window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        if (!/\\/analysis\\/section(?:-boreholes)?(?:\\?|$)/.test(url)) return window.__p6OrigFetch(input, init)
        const net = window.__p6Net
        const kind = /section-boreholes/.test(url) ? 'corridor' : 'ring'
        let body = null
        try { body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null } catch {}
        const call = {
            id: net.calls.length + 1, kind, url, body,
            startedAt: performance.now(), finishedAt: 0, fulfilledAt: 0,
            status: null, aborted: false, failed: false, held: false,
            holdResolve: null, holdReject: null,
        }
        net.calls.push(call)
        if (kind === 'ring') { net.activeRings += 1; net.maxActiveRings = Math.max(net.maxActiveRings, net.activeRings) }
        else { net.activeCorridors += 1; net.maxActiveCorridors = Math.max(net.maxActiveCorridors, net.activeCorridors) }
        let fail = false
        if (kind === 'ring' && net.failNextRing > 0) { net.failNextRing -= 1; fail = true }
        if (kind === 'corridor' && net.failNextCorridor > 0) { net.failNextCorridor -= 1; fail = true }
        let hold = false
        if (kind === 'ring' && net.holdNextRing > 0) { net.holdNextRing -= 1; hold = true }
        if (kind === 'corridor' && net.holdNextCorridor > 0) { net.holdNextCorridor -= 1; hold = true }
        const signal = init && init.signal
        try {
            if (hold) {
                call.held = true
                await new Promise((resolve, reject) => {
                    call.holdResolve = resolve
                    call.holdReject = reject
                    if (signal) {
                        if (signal.aborted) { call.aborted = true; reject(new DOMException('Aborted', 'AbortError')); return }
                        signal.addEventListener('abort', () => {
                            call.aborted = true
                            reject(new DOMException('Aborted', 'AbortError'))
                        }, { once: true })
                    }
                })
            } else if (net.delayMs > 0) {
                await new Promise((resolve, reject) => {
                    if (signal && signal.aborted) { call.aborted = true; reject(new DOMException('Aborted', 'AbortError')); return }
                    const timer = setTimeout(resolve, net.delayMs)
                    if (signal) {
                        signal.addEventListener('abort', () => {
                            clearTimeout(timer)
                            call.aborted = true
                            reject(new DOMException('Aborted', 'AbortError'))
                        }, { once: true })
                    }
                })
            } else if (signal && signal.aborted) {
                call.aborted = true
                throw new DOMException('Aborted', 'AbortError')
            }
            if (fail) {
                call.failed = true
                call.status = 500
                call.fulfilledAt = performance.now()
                return new Response(JSON.stringify({ code: 'P6_INJECTED', message: 'injected single-path failure' }), {
                    status: 500, headers: { 'Content-Type': 'application/json' },
                })
            }
            const res = await window.__p6OrigFetch(input, init)
            call.status = res.status
            call.fulfilledAt = performance.now()
            if (kind === 'ring' && res.ok) {
                try { res.clone().json().then(body => { const payload = body && body.data ? body.data : body; if (payload && Array.isArray(payload.objects)) window.__p6LastRing = payload }).catch(() => {}) } catch {}
            }
            return res
        } catch (err) {
            if (err && err.name === 'AbortError') call.aborted = true
            throw err
        } finally {
            call.finishedAt = performance.now()
            if (kind === 'ring') net.activeRings -= 1
            else net.activeCorridors -= 1
        }
    }
    return true
})()`

async function netSummary(since = 0) {
    return evaluateJson(`(() => {
        const calls = (window.__p6Net?.calls || []).slice(${since})
        return calls.map(c => ({
            id: c.id, kind: c.kind, body: c.body, startedAt: c.startedAt, finishedAt: c.finishedAt,
            fulfilledAt: c.fulfilledAt, status: c.status, aborted: c.aborted, failed: c.failed, held: c.held,
        }))
    })()`)
}
async function resetNetCounters() {
    await evaluate(`(() => {
        if (!window.__p6Net) return
        window.__p6Net.maxActiveRings = 0
        window.__p6Net.maxActiveCorridors = 0
        window.__p6Net.delayMs = 0
        window.__p6Net.failNextRing = 0
        window.__p6Net.failNextCorridor = 0
        window.__p6Net.holdNextRing = 0
        window.__p6Net.holdNextCorridor = 0
    })()`)
}

const evidence = {
    startedAt: new Date().toISOString(),
    commit: (() => { try { return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim() } catch { return 'unknown' } })(),
    base: BASE, java: JAVA, perfSeconds: PERF_SECONDS, perfRounds: PERF_ROUNDS,
    checks: [], javaExpected: {}, screenshots: [], layout: {}, scheduling: {}, performance: {}, unit: {}, environment: {},
}

// ==================== 页面布局辅助 ====================

const MEASURE_LAYOUT = `(() => {
    const q = selector => {
        const el = document.querySelector(selector)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom), right: Math.round(r.right) }
    }
    const canvasOf = selector => {
        const el = document.querySelector(selector + ' canvas')
        if (!el) return null
        return { w: el.width, h: el.height }
    }
    const overlap = (a, b) => Boolean(a && b && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y)
    const card = q('.sweep-trend')
    const scene = q('.scene')
    const rightPanel = q('.right-panel')
    const dock = q('.results')
    const cardData = document.querySelector('.sweep-trend')
    const trendLayer = document.querySelector('.sweep-trend-layer')
    const currentEl = document.querySelector('[data-testid="trend-current-value"]')
    const targetEl = document.querySelector('[data-testid="trend-target-applied"]')
    const outsideHit = scene ? document.elementFromPoint(scene.x + 40, scene.y + 80) : null
    const cardEl = cardData
    const insideHit = cardEl ? (() => {
        const r = cardEl.getBoundingClientRect()
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    })() : null
    return {
        hitOutsideCard: Boolean(outsideHit && cardEl && !cardEl.contains(outsideHit)),
        outsideHitTag: outsideHit ? outsideHit.tagName : '',
        hitInsideCard: Boolean(insideHit && cardEl && cardEl.contains(insideHit)),
        vw: innerWidth, vh: innerHeight,
        overflowX: document.documentElement.scrollWidth > innerWidth,
        dock, profile: q('.section-profile'), profileBody: q('.profile-body'), mainColumn: q('.main-column'),
        chart: q('.profile-chart'), chartCanvas: canvasOf('.profile-chart'),
        thicknessPanel: q('.thickness-panel'), thickness: q('.thickness-chart'),
        thicknessCanvas: canvasOf('.thickness-chart'),
        trend: card, trendTag: q('.sweep-trend-tag'), tagText: document.querySelector('.sweep-trend-tag')?.textContent?.trim() || '',
        trendCanvas: canvasOf('.sweep-trend-chart'), trendBox: q('.sweep-trend-chart'),
        trendInScene: Boolean(document.querySelector('.scene .sweep-trend')),
        trendInDock: Boolean(document.querySelector('.results .sweep-trend')),
        trendLayer: q('.sweep-trend-layer'),
        trendLayerPointerEvents: trendLayer ? getComputedStyle(trendLayer).pointerEvents : null,
        cardInScene: Boolean(card && scene && card.x >= scene.x && card.y >= scene.y && card.right <= scene.right + 1 && card.bottom <= scene.bottom + 1),
        cardOverlapsRightPanel: overlap(card, rightPanel),
        cardOverlapsDock: overlap(card, dock),
        cardOverlapsChart: overlap(card, q('.profile-chart')),
        cardRightGap: card && scene ? scene.right - card.right : null,
        cardTopGap: card && scene ? card.y - scene.y : null,
        cardData: cardData ? {
            pointCount: Number(cardData.dataset.pointCount), metric: cardData.dataset.metric,
            layer: cardData.dataset.layer, appliedD: cardData.dataset.appliedD, targetD: cardData.dataset.targetD,
            pinned: cardData.dataset.pinned, cardState: cardData.dataset.cardState,
        } : null,
        currentText: currentEl?.textContent || '',
        targetAppliedText: targetEl?.textContent || '',
        readout: q('.profile-readout'), scene, aside: q('.object-list'), rightPanel, splitter: q('.splitter'),
        bottomHasProfileAndThickness: Boolean(document.querySelector('.results .profile-chart canvas') && document.querySelector('.results .thickness-chart canvas')),
        bottomHasTrend: Boolean(document.querySelector('.results .sweep-trend') || document.querySelector('.results .sweep-trend-tag')),
        profileHasBothAxes: Boolean(document.querySelector('.profile-chart canvas') && document.querySelector('.thickness-chart canvas')),
    }
})()`

let exitCode = 0
try {
    // ---------- 0) Java 独立复算 ----------
    await javaLogin()
    for (const d of [0, 200, 400]) evidence.javaExpected[d] = await javaExpected(d)
    check('Java 独立复算 d=0 厚度 3.174 m / L06 42698 m² / 全剖面 2262880.188 m²',
        near(evidence.javaExpected[0].thicknessM, 3.174, 0.001)
        && near(evidence.javaExpected[0].l06NetAreaM2, 42698, 1)
        && near(evidence.javaExpected[0].fullNetAreaM2, 2262880.188, 1),
        JSON.stringify({ thick: round(evidence.javaExpected[0].thicknessM, 4), l06: round(evidence.javaExpected[0].l06NetAreaM2, 2) }))
    check('Java 独立复算 d=200/400 厚度 3.258 / 3.340 m 与面积/孔数',
        near(evidence.javaExpected[200].thicknessM, 3.258, 0.001)
        && near(evidence.javaExpected[400].thicknessM, 3.340, 0.001)
        && evidence.javaExpected[200].holeCount === 2 && evidence.javaExpected[400].holeCount === 2
        && near(evidence.javaExpected[200].l06NetAreaM2, 43349, 1)
        && near(evidence.javaExpected[400].l06NetAreaM2, 43927, 1)
        && near(evidence.javaExpected[200].fullNetAreaM2, 2288227.958, 1)
        && near(evidence.javaExpected[400].fullNetAreaM2, 2315931.905, 1),
        JSON.stringify([200, 400].map(d => ({ d, t: round(evidence.javaExpected[d].thicknessM, 4), l06: round(evidence.javaExpected[d].l06NetAreaM2, 1), full: round(evidence.javaExpected[d].fullNetAreaM2, 2), holes: evidence.javaExpected[d].holeCount }))))

    // ---------- 1) 打开浏览器与工作台 ----------
    await sleep(1500)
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
        if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
            consoleLogs.push(`${message.params.type}: ${message.params.args.map(a => a.value ?? a.description ?? '').join(' ')}`)
        }
        if (message.method === 'Runtime.exceptionThrown') {
            consoleLogs.push(`EX: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
        }
        if (message.method === 'Network.requestWillBeSent') {
            networkRequests.push({ url: message.params.request.url, method: message.params.request.method })
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/7?version=7&remote=1` })
    const bridgeReady = await waitBridge()
    check('工作台与远程桥就绪（1920）', bridgeReady === 1)
    const modelsLoaded = await poll(`(() => {
        const info = __geomine.info()
        return info.models && info.models.filter(m => m.type === 'stratum').length >= 8 ? 1 : 0
    })()`, { timeout: 120000, interval: 300 })
    check('8 个地层模型加载完成（含热帧/图表）', modelsLoaded === 1)
    await evaluate(INSTALL_FETCH)
    evidence.environment = await evaluateJson(`(() => {
        let glRenderer = ''
        try {
            const gl = __geomine.handles.rendererManager.renderer.getContext()
            const ext = gl.getExtension('WEBGL_debug_renderer_info')
            glRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
        } catch (err) { glRenderer = String(err) }
        return {
            userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, devicePixelRatio: devicePixelRatio,
            viewport: { w: innerWidth, h: innerHeight }, glRenderer,
            network: 'localhost（同机 Java 18080 + Vite 5185；性能分位为本机延迟）',
            buildNote: 'vite dev 5185 (--mode java)',
        }
    })()`)
    evidence.environment.chromeMode = USE_SOFTWARE_GL ? 'headless + SwiftShader' : 'headless + 硬件 GPU (ANGLE)'

    // 通过可见入口进入勘探线剖面
    const clickedMode = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.mode-seg button')].find(el => el.textContent.trim() === '剖面')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const sectionReady = await poll(`(() => {
        const root = document.querySelector('.section-profile')
        if (!root) return 0
        const info = __geomine.section.info()
        if (!info.enabled || info.objectCount !== 8 || info.ringCount !== 27) return 0
        if (!info.corridor || info.corridor.holeCount !== 16 || info.corridor.segmentCount !== 305) return 0
        if (!info.pairedSnapshotKey || info.stale || info.loading) return 0
        const canvas = document.querySelector('.profile-chart canvas')
        return canvas && canvas.width > 100 && canvas.height > 60 ? 1 : 0
    })()`, { timeout: 60000 })
    check('可见入口进入勘探线剖面，环/走廊双路同快照就绪', clickedMode === true && sectionReady === 1,
        JSON.stringify(await evaluateJson('(() => { const i = __geomine.section.info(); return { obj: i.objectCount, rings: i.ringCount, holes: i.corridor?.holeCount, paired: Boolean(i.pairedSnapshotKey) } })()')))

    // ---------- 2) 1920 布局（方案 A：底栏只保留 2D 剖面 + 薄厚度条；趋势为浮动卡片） ----------
    const layout1920 = await evaluateJson(MEASURE_LAYOUT)
    evidence.layout['1920'] = layout1920
    check('1920 底栏约 256 px（方案 A：250–260 px）', layout1920.dock && layout1920.dock.h >= 250 && layout1920.dock.h <= 260, `dock=${layout1920.dock?.h}`)
    check('1920 底栏只保留 2D 剖面 + 薄厚度条，主图占满宽度且共用 s 轴',
        layout1920.bottomHasProfileAndThickness && !layout1920.bottomHasTrend && layout1920.profileHasBothAxes
        && layout1920.chart && layout1920.thicknessPanel && layout1920.thickness
        && layout1920.chart.w >= layout1920.dock.w * 0.8
        && layout1920.thickness.w >= layout1920.chart.w * 0.9
        && layout1920.thicknessPanel.h >= 58 && layout1920.thicknessPanel.h <= 76,
        JSON.stringify({ chartW: layout1920.chart?.w, dockW: layout1920.dock?.w, thicknessPanelH: layout1920.thicknessPanel?.h, thicknessW: layout1920.thickness?.w, bottomHasTrend: layout1920.bottomHasTrend }))
    check('1920 剖面/厚度画布有实际尺寸、读数条固定、无横向溢出',
        layout1920.chartCanvas.w > 800 && layout1920.chartCanvas.h > 60
        && layout1920.thicknessCanvas.w > 800 && layout1920.thicknessCanvas.h > 30
        && layout1920.readout && near(layout1920.readout.bottom, layout1920.dock.bottom, 10)
        && !layout1920.overflowX && layout1920.scene.h >= 300,
        JSON.stringify({ profile: layout1920.chartCanvas, thickness: layout1920.thicknessCanvas, readoutH: layout1920.readout?.h, sceneH: layout1920.scene?.h }))
    check('1920 初始不显示浮动扫掠卡片（仅拖动整线/播放扫掠/扫掠定位触发）',
        !layout1920.trend && !layout1920.trendTag && !layout1920.bottomHasTrend && !layout1920.trendInDock,
        JSON.stringify({ trend: Boolean(layout1920.trend), tag: Boolean(layout1920.trendTag) }))
    evidence.screenshots.push(await screenshot('1920-layout-default'))

    // ---------- 2b) 拖动整线 → 浮动卡片自动出现；固定/收起/标签再展开/拖动 ----------
    const dragGolden = `__geomine.link.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(GOLDEN.b)}, `
    await evaluate(`${dragGolden}'drag', 'drag')`)
    await poll(`document.querySelector('.scene .sweep-trend') ? 1 : 0`, { timeout: 5000 })
    await sleep(200)
    const layoutCard0 = await evaluateJson(MEASURE_LAYOUT)
    evidence.layout['1920-card'] = layoutCard0
    await evaluate(`${dragGolden}'end', 'drag')`)
    await poll(`(() => {
        const sec = __geomine.section.info(); const st = __geomine.link.state()
        return (!sec.loading && st.applied && Math.abs(st.applied.position) < 1e-3) ? 1 : 0
    })()`, { timeout: 12000 })
    check('拖动整线自动出现浮动趋势卡片（3D 视口右上角，约 300×180 px，不在底栏）',
        Boolean(layoutCard0.trend) && layoutCard0.trendInScene && !layoutCard0.trendInDock
        && near(layoutCard0.trend.w, 300, 4) && near(layoutCard0.trend.h, 180, 4)
        && layoutCard0.cardInScene
        && layoutCard0.cardRightGap >= 0 && layoutCard0.cardRightGap <= 24
        && layoutCard0.cardTopGap >= 0 && layoutCard0.cardTopGap <= 60
        && layoutCard0.trendCanvas && layoutCard0.trendCanvas.w > 180 && layoutCard0.trendCanvas.h > 70
        && layoutCard0.currentText.includes('选层净面积')
        && layoutCard0.targetAppliedText.includes('目标') && layoutCard0.targetAppliedText.includes('已算'),
        JSON.stringify({ card: layoutCard0.trend, canvas: layoutCard0.trendCanvas, rightGap: layoutCard0.cardRightGap, topGap: layoutCard0.cardTopGap, current: layoutCard0.currentText }))
    check('浮动卡片不遮右栏与底栏主图；layer pointer-events:none，事件只在卡片上',
        !layoutCard0.cardOverlapsRightPanel && !layoutCard0.cardOverlapsDock && !layoutCard0.cardOverlapsChart
        && layoutCard0.trendLayerPointerEvents === 'none'
        && layoutCard0.hitOutsideCard && layoutCard0.hitInsideCard,
        JSON.stringify({ overlapsRight: layoutCard0.cardOverlapsRightPanel, overlapsDock: layoutCard0.cardOverlapsDock, overlapsChart: layoutCard0.cardOverlapsChart, layerPE: layoutCard0.trendLayerPointerEvents, hitOutsideCard: layoutCard0.hitOutsideCard, outsideTag: layoutCard0.outsideHitTag, hitInsideCard: layoutCard0.hitInsideCard }))
    // 固定常显
    await evaluate(`document.querySelector('[data-testid="trend-card-pin"]')?.click()`)
    await sleep(150)
    const pinnedCard = await evaluateJson(`(() => ({
        exists: Boolean(document.querySelector('.sweep-trend')),
        pinnedAttr: document.querySelector('.sweep-trend')?.dataset.pinned || '',
        state: __geomine.link.card(),
    }))()`)
    check('卡片固定常显：点击固定后 data-pinned=1 / store pinned=true',
        pinnedCard.exists && pinnedCard.pinnedAttr === '1' && pinnedCard.state.pinned === true
        && pinnedCard.state.visible === true && pinnedCard.state.collapsed === false,
        JSON.stringify(pinnedCard))
    // 主动收起为小标签
    await evaluate(`document.querySelector('[data-testid="trend-card-collapse"]')?.click()`)
    await sleep(200)
    const collapsedCard = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        tag: Boolean(document.querySelector('.sweep-trend-tag')),
        tagText: document.querySelector('.sweep-trend-tag')?.textContent?.trim() || '',
        state: __geomine.link.card(),
    }))()`)
    check('主动收起：卡片收成小标签「扫掠趋势」',
        !collapsedCard.card && collapsedCard.tag && collapsedCard.tagText.includes('扫掠趋势')
        && collapsedCard.state.collapsed === true && collapsedCard.state.tagVisible === true,
        JSON.stringify(collapsedCard))
    // 主动收起后再次拖动整线：不自动弹开
    await evaluate(`${dragGolden}'drag', 'drag')`)
    await sleep(150)
    await evaluate(`${dragGolden}'end', 'drag')`)
    await sleep(250)
    const collapsedAgainCard = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        tag: Boolean(document.querySelector('.sweep-trend-tag')),
        tagText: document.querySelector('.sweep-trend-tag')?.textContent?.trim() || '',
        state: __geomine.link.card(),
    }))()`)
    check('主动收起后拖动整线不自动弹开（保持小标签）',
        !collapsedAgainCard.card && collapsedAgainCard.tag && collapsedAgainCard.tagText.includes('扫掠趋势')
        && collapsedAgainCard.state.collapsed === true,
        JSON.stringify(collapsedAgainCard))
    // 点标签再展开
    await evaluate(`document.querySelector('.sweep-trend-tag')?.click()`)
    await sleep(250)
    const expandedCard = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        tag: Boolean(document.querySelector('.sweep-trend-tag')),
        state: __geomine.link.card(),
        chart: Boolean(document.querySelector('.sweep-trend-chart canvas')),
    }))()`)
    check('点击小标签再展开扫掠趋势卡片（保持固定状态与图表画布）',
        expandedCard.card && !expandedCard.tag && expandedCard.state.collapsed === false
        && expandedCard.state.visible === true && expandedCard.state.pinned === true && expandedCard.chart,
        JSON.stringify(expandedCard))
    // 卡片可拖动位置（限制在 3D 视口内，不遮底栏主图）
    const dragCardResult = await evaluateJson(`(() => {
        const header = document.querySelector('.sweep-trend .st-head')
        const card = document.querySelector('.sweep-trend')
        if (!header || !card) return { moved: false }
        const r = card.getBoundingClientRect()
        const x0 = r.left + 26, y0 = r.top + 12
        header.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x0, clientY: y0, pointerId: 11, button: 0 }))
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 - 140, clientY: y0 + 64, pointerId: 11 }))
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x0 - 140, clientY: y0 + 64, pointerId: 11 }))
        return { moved: true }
    })()`)
    await sleep(250)
    const draggedLayout = await evaluateJson(MEASURE_LAYOUT)
    const draggedCard = await evaluateJson('__geomine.link.card()')
    check('卡片可拖动位置，且始终限制在 3D 视口内、不遮右栏与底栏主图',
        dragCardResult.moved && Boolean(draggedCard.position.left) && draggedCard.position.left !== null
        && draggedLayout.trend.x < layoutCard0.trend.x && draggedLayout.trend.y > layoutCard0.trend.y
        && draggedLayout.cardInScene && !draggedLayout.cardOverlapsRightPanel
        && !draggedLayout.cardOverlapsDock && !draggedLayout.cardOverlapsChart,
        JSON.stringify({ from: { x: layoutCard0.trend.x, y: layoutCard0.trend.y }, to: { x: draggedLayout.trend?.x, y: draggedLayout.trend?.y }, pos: draggedCard.position }))
    await evaluate(`__geomine.link.resetCardPos()`)
    await sleep(150)
    // 切工具：固定常显保留并在回来时显示；未固定自动态清除，回来不自动弹
    await evaluate(`__geomine.handles.workspaceStore.openDock('virtual')`)
    await sleep(300)
    const cardAwayPinned = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')), tag: Boolean(document.querySelector('.sweep-trend-tag')),
        dock: __geomine.handles.workspaceStore.activeDock, cardState: __geomine.link.card(),
    }))()`)
    await evaluate(`__geomine.handles.workspaceStore.openDock('section')`)
    await poll(`(() => { const c = document.querySelector('.profile-chart canvas'); return c && c.width > 100 && c.height > 40 ? 1 : 0 })()`, { timeout: 10000 })
    await sleep(400)
    const cardBackPinned = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')), tag: Boolean(document.querySelector('.sweep-trend-tag')),
        dock: __geomine.handles.workspaceStore.activeDock, cardState: __geomine.link.card(),
        chart: Boolean(document.querySelector('.sweep-trend-chart canvas')),
    }))()`)
    check('切工具隐藏卡片并按原联动规则保留状态：固定常显卡片回来仍显示',
        cardAwayPinned.dock === 'virtual' && !cardAwayPinned.card && !cardAwayPinned.tag
        && cardAwayPinned.cardState.pinned === true
        && cardBackPinned.dock === 'section' && cardBackPinned.card && cardBackPinned.cardState.pinned === true
        && cardBackPinned.chart,
        JSON.stringify({ away: cardAwayPinned, back: cardBackPinned }))
    await evaluate(`document.querySelector('[data-testid="trend-card-pin"]')?.click()`)
    await sleep(150)
    await evaluate(`__geomine.handles.workspaceStore.openDock('virtual')`)
    await sleep(250)
    await evaluate(`__geomine.handles.workspaceStore.openDock('section')`)
    await poll(`(() => { const c = document.querySelector('.profile-chart canvas'); return c && c.width > 100 && c.height > 40 ? 1 : 0 })()`, { timeout: 10000 })
    await sleep(350)
    const cardBackUnpinned = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')), tag: Boolean(document.querySelector('.sweep-trend-tag')),
        cardState: __geomine.link.card(),
    }))()`)
    check('未固定卡片切工具再回来不自动弹出（需重新拖动整线或播放）',
        !cardBackUnpinned.card && !cardBackUnpinned.tag
        && cardBackUnpinned.cardState.pinned === false && cardBackUnpinned.cardState.autoShown === false,
        JSON.stringify(cardBackUnpinned))
    await evaluate(`${dragGolden}'drag', 'drag')`)
    await sleep(150)
    await evaluate(`${dragGolden}'end', 'drag')`)
    await poll(`document.querySelector('.scene .sweep-trend') ? 1 : 0`, { timeout: 5000 })
    await poll(`(() => {
        const sec = __geomine.section.info(); const st = __geomine.link.state()
        return (!sec.loading && st.applied && Math.abs(st.applied.position) < 1e-3) ? 1 : 0
    })()`, { timeout: 12000 })
    await evaluate(`document.querySelector('[data-testid="trend-card-pin"]')?.click()`)
    await sleep(150)

    // ---------- 3) 选层 + 精确游标读数 ----------
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await sleep(250)
    const readout0 = await evaluateJson('__geomine.link.readout()')
    const domReadout0 = await evaluateJson(`(() => ({
        layer: document.querySelector('[data-testid="profile-readout-layer"]')?.textContent || '',
        s: document.querySelector('[data-testid="profile-readout-s"]')?.textContent || '',
        thickness: document.querySelector('[data-testid="profile-readout-thickness"]')?.textContent || '',
        topBottom: document.querySelector('[data-testid="profile-readout-top-bottom"]')?.textContent || '',
        applied: document.querySelector('[data-testid="profile-readout-applied-d"]')?.textContent || '',
        target: document.querySelector('[data-testid="profile-readout-target-d"]')?.textContent || '',
        duplicateReadoutIds: ['readout-s', 'readout-top', 'readout-bottom', 'readout-thickness', 'readout-applied-d', 'readout-target-d']
            .filter(id => Boolean(document.querySelector('[data-testid="' + id + '"]'))),
        readoutStatus: document.querySelector('[data-testid="readout-status"]')?.textContent || '',
        rightPanelText: document.querySelector('.right-panel')?.innerText || '',
    }))()`)
    const exp0 = evidence.javaExpected[0]
    check('L06 / s=6400 首点读数与 Java 独立复算一致（厚 3.174 / 顶 1110.180 / 底 1107.006）',
        readout0.layerCode === 'L06' && near(readout0.s, 6400, 1e-6)
        && near(readout0.thicknessM, exp0.thicknessM, 0.002)
        && near(readout0.topM, exp0.topM, 0.002) && near(readout0.bottomM, exp0.bottomM, 0.002)
        && near(readout0.layerNetAreaM2, exp0.l06NetAreaM2, 0.5)
        && near(readout0.fullNetAreaM2, exp0.fullNetAreaM2, 0.5) && readout0.holeCount === exp0.holeCount,
        JSON.stringify({ thick: round(readout0.thicknessM, 4), top: round(readout0.topM, 3), bottom: round(readout0.bottomM, 3), l06: round(readout0.layerNetAreaM2, 1), full: round(readout0.fullNetAreaM2, 2), holes: readout0.holeCount }))
    check('读数条 DOM 与 store 一致（L06 / 6400.00 / 3.174 m），右栏去重不重复数值',
        domReadout0.layer.includes('L06') && domReadout0.s.includes('6400.00') && domReadout0.thickness.includes('3.174')
        && domReadout0.topBottom.includes('1110.180') && domReadout0.topBottom.includes('1107.006')
        && domReadout0.applied.trim() === '0 m' && domReadout0.target.trim() === '0 m'
        && domReadout0.duplicateReadoutIds.length === 0
        && domReadout0.readoutStatus.includes('已算') && domReadout0.readoutStatus.includes('有走廊')
        && !domReadout0.rightPanelText.includes('6400.00') && !domReadout0.rightPanelText.includes('3.174'),
        JSON.stringify(domReadout0))
    evidence.screenshots.push(await screenshot('1920-l06-s6400-d0'))

    // ---------- 4) 扫掠 d=0/200/400 硬断言 ----------
    const sweepRun = []
    let netBefore = (await netSummary()).length
    for (const d of [0, 200, 400]) {
        const started = (await netSummary()).length
        await setSweepAndWait(d)
        await sleep(180)
        const after = await netSummary()
        const fresh = after.slice(started)
        const ringCalls = fresh.filter(c => c.kind === 'ring')
        const corridorCalls = fresh.filter(c => c.kind === 'corridor')
        if (d > 0) {
            const ringBody = ringCalls[ringCalls.length - 1]?.body
            const corridorBody = corridorCalls[corridorCalls.length - 1]?.body
            const expectedBody = evidence.javaExpected[d].body
            check(`d=+${d} 真实发起同体双 POST（section + section-boreholes）`,
                ringCalls.length >= 1 && corridorCalls.length >= 1
                && ringBody && corridorBody
                && JSON.stringify(ringBody) === JSON.stringify(corridorBody)
                && String(ringBody.modelVersionId) === '7'
                && near(ringBody.a.y, GOLDEN.a.y + d, 1e-6) && near(ringBody.b.y, GOLDEN.b.y + d, 1e-6)
                && near(ringBody.a.x, expectedBody.a.x, 1e-6) && near(ringBody.b.x, expectedBody.b.x, 1e-6)
                && ringBody.corridorHalfWidthM === 300 && ringBody.useResourceBoreholes === true,
                JSON.stringify({ ring: ringCalls.length, corridor: corridorCalls.length, a: ringBody?.a, b: ringBody?.b, modelVersionId: ringBody?.modelVersionId }))
        }
        const readout = await evaluateJson('__geomine.link.readout()')
        const trend = await evaluateJson('__geomine.link.trend()')
        const secInfo = await evaluateJson('__geomine.section.info()')
        const exp = evidence.javaExpected[d]
        const point = trend.points.find(p => Math.abs(p.d - d) < 1e-3)
        check(`d=+${d} 读数来自真实响应：厚 ${round(exp.thicknessM, 3)} / L06 ${round(exp.l06NetAreaM2, 0)} / 全剖面 ${round(exp.fullNetAreaM2, 3)} m² / ${exp.holeCount} 孔`,
            near(readout.appliedD, d, 1e-3) && near(readout.targetD, d, 1e-3)
            && near(readout.thicknessM, exp.thicknessM, 0.002)
            && near(readout.topM, exp.topM, 0.002) && near(readout.bottomM, exp.bottomM, 0.002)
            && near(readout.layerNetAreaM2, exp.l06NetAreaM2, 0.5)
            && near(readout.fullNetAreaM2, exp.fullNetAreaM2, 0.5)
            && readout.holeCount === exp.holeCount && readout.segmentCount === exp.segmentCount
            && near(secInfo.resultLine?.a.y, GOLDEN.a.y + d, 1e-6) && near(secInfo.resultLine?.b.y, GOLDEN.b.y + d, 1e-6)
            && near(secInfo.corridorLine?.a.y, GOLDEN.a.y + d, 1e-6)
            && point && near(point.layers?.L06?.netAreaM2, exp.l06NetAreaM2, 0.5)
            && near(point.fullNetAreaM2, exp.fullNetAreaM2, 0.5) && point.holeCount === exp.holeCount
            && !readout.stale,
            JSON.stringify({ d, thick: round(readout.thicknessM, 4), l06: round(readout.layerNetAreaM2, 1), full: round(readout.fullNetAreaM2, 2), holes: readout.holeCount, applied: readout.appliedD, trendPoint: point ? { d: point.d, l06: round(point.layers?.L06?.netAreaM2, 1), holes: point.holeCount } : null }))
        sweepRun.push({ d, readout, point })
        if (d === 200 || d === 400) evidence.screenshots.push(await screenshot(`1920-l06-s6400-d${d}`))
    }
    const trendAfterSweep = await evaluateJson('__geomine.link.trend()')
    check('趋势 3 点按 d 排序，L06 净面积 42698→43349→43927 m²',
        trendAfterSweep.points.length === 3
        && trendAfterSweep.points.map(p => p.d).join(',') === '0,200,400'
        && trendAfterSweep.points.every((p, i) => near(p.layers.L06.netAreaM2, [42698, 43349, 43927][i], 0.5))
        && trendAfterSweep.series.metric === 'layer' && trendAfterSweep.series.layerCode === 'L06'
        && trendAfterSweep.summary.latest && near(trendAfterSweep.summary.latest.value, 43927, 0.5)
        && trendAfterSweep.summary.appliedD === 400,
        JSON.stringify(trendAfterSweep.points.map(p => ({ d: p.d, l06: round(p.layers?.L06?.netAreaM2, 1), full: round(p.fullNetAreaM2, 2), holes: p.holeCount }))))
    const cardAfterSweep = await evaluateJson(`(() => {
        const el = document.querySelector('.sweep-trend')
        return {
            exists: Boolean(el),
            current: document.querySelector('[data-testid="trend-current-value"]')?.textContent || '',
            targetApplied: document.querySelector('[data-testid="trend-target-applied"]')?.textContent || '',
            pointCount: document.querySelector('[data-testid="trend-point-count"]')?.textContent || '',
            data: el ? { ...el.dataset } : null,
        }
    })()`)
    check('浮动卡片当前 d/面积与目标/已算读数同步（d=+400 / 选层净面积 43,927.00 m²，3 点）',
        cardAfterSweep.exists && cardAfterSweep.current.includes('d +400 m')
        && cardAfterSweep.current.includes('选层净面积') && cardAfterSweep.current.includes('43,927.00 m²')
        && cardAfterSweep.targetApplied.includes('目标 +400') && cardAfterSweep.targetApplied.includes('已算 +400')
        && cardAfterSweep.pointCount.includes('点 3')
        && cardAfterSweep.data?.targetD === '+400' && cardAfterSweep.data?.appliedD === '+400',
        JSON.stringify(cardAfterSweep))

    // ---------- 5) 反扫复用缓存（不重发网络） ----------
    const hitsBefore = await evaluate(`__geomine.handles.sectionStore.cacheStats.hits`)
    const netBeforeReverse = (await netSummary()).length
    await setSweepAndWait(200)
    await sleep(200)
    const netAfterReverse = (await netSummary()).length
    const cacheAfterReverse = await evaluateJson(`(() => ({ ...__geomine.handles.sectionStore.cacheStats }))()`)
    const readoutReverse = await evaluateJson('__geomine.link.readout()')
    check('反扫回 +200 m 复用环缓存（无新网络、缓存命中、读数回到 3.258 m）',
        netAfterReverse === netBeforeReverse && cacheAfterReverse.hits > hitsBefore
        && near(readoutReverse.appliedD, 200, 1e-3) && near(readoutReverse.thicknessM, 3.258, 0.002),
        JSON.stringify({ newCalls: netAfterReverse - netBeforeReverse, hitsBefore, hitsAfter: cacheAfterReverse.hits, thickness: round(readoutReverse.thicknessM, 4) }))

    // ---------- 6) 换层/换量纲不重发请求 ----------
    const netBeforeSwitch = (await netSummary()).length
    const metricFull = await evaluateJson(`__geomine.link.setMetric('full', 'remote')`)
    const trendFull = await evaluateJson('__geomine.link.trend()')
    const metricHoles = await evaluateJson(`__geomine.link.setMetric('holes', 'remote')`)
    const trendHoles = await evaluateJson('__geomine.link.trend()')
    await evaluate(`__geomine.link.pin('L01', 'remote')`)
    await evaluate(`__geomine.link.setMetric('layer', 'remote')`)
    const trendL01 = await evaluateJson('__geomine.link.trend()')
    await sleep(200)
    const trendDom = await evaluateJson(`(() => {
        const el = document.querySelector('.sweep-trend')
        return { metric: el?.dataset.metric, layer: el?.dataset.layer, points: Number(el?.dataset.pointCount) }
    })()`)
    const netAfterSwitch = (await netSummary()).length
    const l01Expected = trendAfterSweep.points.find(p => p.d === 400).layers.L01.netAreaM2
    check('换量纲（全剖面净面积 / 走廊孔数）与换层（L01）零请求且趋势摘要同步',
        metricFull.metric === 'full' && trendFull.series.metric === 'full' && trendFull.series.unit === 'm²'
        && near(trendFull.points.find(p => p.d === 400).fullNetAreaM2, evidence.javaExpected[400].fullNetAreaM2, 0.5)
        && metricHoles.metric === 'holes' && trendHoles.series.unit === '孔'
        && trendHoles.series.entries.find(e => e.d === 400).value === 2
        && trendL01.series.layerCode === 'L01' && near(trendL01.summary.latest.value, l01Expected, 0.5)
        && netAfterSwitch === netBeforeSwitch
        && trendDom.metric === 'layer' && trendDom.layer === 'L01' && trendDom.points === 3,
        JSON.stringify({ newCalls: netAfterSwitch - netBeforeSwitch, full: round(trendFull.points.find(p => p.d === 400).fullNetAreaM2, 2), holesAt400: trendHoles.series.entries.find(e => e.d === 400).value, l01Latest: round(trendL01.summary.latest?.value ?? null, 1) }))
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.setMetric('layer', 'remote')`)

    // ---------- 7) 复位不改总数 ----------
    const pointsBeforeReset = (await evaluateJson('__geomine.link.trend()')).points.length
    await evaluate(`__geomine.link.reset('remote')`)
    await waitAppliedConverged(0)
    await sleep(200)
    const resetState = await evaluateJson(`(() => ({
        line: __geomine.section.info().line, sweep: __geomine.animation.sweep(),
        state: __geomine.link.state(), trend: __gmineTrendSafe(),
    }))()`.replace('__gmineTrendSafe()', '(function(){ return __geomine.link.trend().summary }())'))
    check('复位回到最初 A/B，停播/复位不改趋势总数',
        near(resetState.line.a.x, GOLDEN.a.x, 1e-6) && near(resetState.line.a.y, GOLDEN.a.y, 1e-6)
        && near(resetState.line.b.x, GOLDEN.b.x, 1e-6) && near(resetState.line.b.y, GOLDEN.b.y, 1e-6)
        && Math.abs(resetState.sweep.current) < 1e-9
        && near(resetState.state.target.position, 0, 1e-9) && near(resetState.state.applied?.position ?? NaN, 0, 1e-3)
        && resetState.trend.pointCount >= pointsBeforeReset,
        JSON.stringify({ current: resetState.sweep.current, pointCountBefore: pointsBeforeReset, pointCountAfter: resetState.trend.pointCount, applied: resetState.state.applied?.position }))

    // ---------- 8) 点击趋势实点：暂停并回到该平面 ----------
    async function trendPointPixel(d, value) {
        return evaluateAwaitJson(`(async () => {
            const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
            if (!url) return null
            const mod = await import(url)
            const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
            const dom = document.querySelector('.sweep-trend-chart')
            const inst = getInstance && getInstance(dom)
            if (!inst) return null
            const px = inst.convertToPixel({ gridIndex: 0 }, [${d}, ${value}])
            if (!Array.isArray(px)) return null
            const rect = dom.getBoundingClientRect()
            return { x: rect.left + px[0], y: rect.top + px[1], rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } }
        })()`)
    }
    const px200 = await trendPointPixel(200, 43349)
    if (px200) await clickAt(px200.x, px200.y)
    await poll(`(() => {
        const s = __geomine.link.state()
        return Math.abs(s.target.position - 200) < 1e-3 && s.appliedRing && Math.abs(s.appliedRing.d - 200) < 1e-3 && !__geomine.section.info().loading ? 1 : 0
    })()`, { timeout: 12000 })
    const clickState = await evaluateJson('__geomine.link.state()')
    check('真实点击趋势实点 d=+200：目标/已算回到该平面',
        Boolean(px200) && near(clickState.target.position, 200, 1e-3)
        && near(clickState.appliedRing?.d ?? NaN, 200, 1e-3)
        && near(clickState.sweep.current, 200, 1e-3),
        JSON.stringify({ pixel: px200 && { x: round(px200.x, 1), y: round(px200.y, 1) }, target: clickState.target.position, appliedRing: clickState.appliedRing?.d, sweepCurrent: clickState.sweep.current }))

    // 播放中点击实点（d=400）应立即暂停并回到该平面
    await evaluate(`__geomine.link.setSweep(0, 'remote')`)
    await waitAppliedConverged(0)
    await evaluate(`__geomine.animation.setSweep({ start: -200, end: 400, step: 100 })`)
    await evaluate(`__geomine.handles.animationStore.sweep.current = 0`)
    await evaluate(`__geomine.link.play('remote')`)
    await poll(`__geomine.animation.sweep().steps >= 1 ? 1 : 0`, { timeout: 6000 })
    const value400 = (await evaluateJson('__geomine.link.trend()')).points.find(p => Math.abs(p.d - 400) < 1e-3)?.layers?.L06?.netAreaM2 ?? 43927
    const px400 = await trendPointPixel(400, value400)
    if (px400) await clickAt(px400.x, px400.y)
    await poll(`(() => {
        const st = __geomine.link.state()
        return !st.playing && Math.abs(st.target.position - 400) < 1e-3 && st.appliedRing && Math.abs(st.appliedRing.d - 400) < 1e-3 && !__geomine.section.info().loading ? 1 : 0
    })()`, { timeout: 12000 })
    const playingClick = await evaluateJson('__geomine.link.state()')
    check('播放中点击趋势实点 d=+400：暂停并回到该平面',
        Boolean(px400) && playingClick.playing === false
        && near(playingClick.target.position, 400, 1e-3) && near(playingClick.appliedRing?.d ?? NaN, 400, 1e-3),
        JSON.stringify({ pixel: px400 && { x: round(px400.x, 1), y: round(px400.y, 1) }, target: playingClick.target.position, appliedRing: playingClick.appliedRing?.d, playing: playingClick.playing }))
    evidence.screenshots.push(await screenshot('1920-trend-click-d400'))

    // ---------- 9) 旋转/变长结束旧序列并从 0 开始 ----------
    const epochBeforeRotate = await evaluate(`__geomine.section.info().sessionEpoch`)
    const rotatedB = { x: GOLDEN.b.x + 200, y: GOLDEN.b.y + 80 }
    await evaluate(`__geomine.link.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(rotatedB)}, 'end', 'ui')`)
    await poll(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        return (!sec.loading && sec.resultLine && Math.abs(sec.resultLine.b.x - ${rotatedB.x}) < 1e-6
            && Math.abs(sec.resultLine.b.y - ${rotatedB.y}) < 1e-6 && st.appliedRing && Math.abs(st.appliedRing.d) < 1e-3) ? 1 : 0
    })()`, { timeout: 20000 })
    const rotatedState = await evaluateJson(`(() => ({ state: __geomine.link.state(), trend: __geomine.link.trend(), notice: __geomine.link.state().notice }))()`)
    const rotatedLength = Math.hypot(rotatedB.x - GOLDEN.a.x, rotatedB.y - GOLDEN.a.y)
    check('拖端点旋转/变长：epoch 递增、旧趋势结束、新基准从 d=0 重新开始',
        rotatedState.state.sessionEpoch > epochBeforeRotate
        && near(rotatedState.state.baseLine?.lengthM ?? 0, rotatedLength, 1e-3)
        && rotatedState.trend.points.length === 1 && near(rotatedState.trend.points[0].d, 0, 1e-3)
        && /趋势|基准|重新/.test(rotatedState.state.notice || ''),
        JSON.stringify({ epochBefore: epochBeforeRotate, epochAfter: rotatedState.state.sessionEpoch, length: round(rotatedState.state.baseLine?.lengthM, 2), points: rotatedState.trend.points.map(p => p.d), notice: rotatedState.state.notice }))
    await evaluate(`__geomine.link.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(GOLDEN.b)}, 'end', 'ui')`)
    await poll(`(() => {
        const sec = __geomine.section.info()
        return (!sec.loading && sec.resultLine && Math.abs(sec.resultLine.b.y - ${GOLDEN.b.y}) < 1e-6
            && Math.abs(sec.resultLine.b.x - ${GOLDEN.b.x}) < 1e-6) ? 1 : 0
    })()`, { timeout: 20000 })
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)

    // ---------- 10) 采样纯函数单测（半开边/孔/岛/多段/断线/平移判定/站点） ----------
    const unitResult = await evaluateAwaitJson(`(async () => {
        const m = await import('/src/analysis/sectionSamples.ts')
        const square = (s0, s1, z0, z1) => [[s0, z0], [s1, z0], [s1, z1], [s0, z1], [s0, z0]]
        const obj = (rings) => ({ objectCode: 'T', layerIndex: 0, name: 'T', colorHex: '#fff', netAreaM2: 0, rings })
        const ring = (id, role, depth, vertices, parentRingId = null) => ({
            ringId: id, parentRingId, depth, role, vertices, netSign: role === 'HOLE' ? -1 : 1, areaM2: 1,
        })
        // 1) 半开边：s=0 命中、s=5 厚 10、s=10 边界按半开规则无交
        const baseRing = ring('r', 'EXTERIOR', 0, square(0, 10, 0, 10))
        const at0 = m.sampleLayerAtS(obj([baseRing]), 0)
        const at5 = m.sampleLayerAtS(obj([baseRing]), 5)
        const at10 = m.sampleLayerAtS(obj([baseRing]), 10)
        // 2) 孔洞扣除 + 嵌套岛
        const withHole = obj([
            ring('e', 'EXTERIOR', 0, square(0, 10, 0, 10)),
            ring('h', 'HOLE', 1, square(2, 8, 3, 6), 'e'),
        ])
        const holeSample = m.sampleLayerAtS(withHole, 5)
        const withIsland = obj([
            ring('e', 'EXTERIOR', 0, square(0, 10, 0, 10)),
            ring('h', 'HOLE', 1, square(2, 8, 3, 6), 'e'),
            ring('i', 'EXTERIOR', 2, square(4, 6, 4, 5), 'h'),
        ])
        const islandSample = m.sampleLayerAtS(withIsland, 5)
        // 3) 多段实区：两段分离，各段顶底保留，合计 = 2 + 4（不是最高-最低=10）
        const multi = obj([
            ring('a', 'EXTERIOR', 0, square(0, 10, 0, 2)),
            ring('b', 'EXTERIOR', 0, square(0, 10, 6, 10)),
        ])
        const multiSample = m.sampleLayerAtS(multi, 5)
        // 4) 合并重叠实区（两个同层外环重叠）
        const overlap = obj([
            ring('a', 'EXTERIOR', 0, square(0, 10, 0, 4)),
            ring('b', 'EXTERIOR', 0, square(0, 10, 2, 6)),
        ])
        const overlapSample = m.sampleLayerAtS(overlap, 5)
        // 5) 无交/缺失断线（null，不是 0）
        const noHit = m.sampleLayerAtS(obj([baseRing]), 20)
        const missing = m.sampleLayerAtS(undefined, 5)
        // 6) 扫掠基准判定
        const base = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, corridorHalfWidthM: 30 }
        const trans = m.classifyLineChange(base, { a: { x: 0, y: 25 }, b: { x: 100, y: 25 }, corridorHalfWidthM: 30 })
        const transBack = m.classifyLineChange(base, { a: { x: 0, y: -10 }, b: { x: 100, y: -10 }, corridorHalfWidthM: 30 })
        const rot = m.classifyLineChange(base, { a: { x: 0, y: 0 }, b: { x: 100, y: 10 }, corridorHalfWidthM: 30 })
        const longer = m.classifyLineChange(base, { a: { x: 0, y: 0 }, b: { x: 120, y: 0 }, corridorHalfWidthM: 30 })
        const swapped = m.classifyLineChange(base, { a: { x: 100, y: 0 }, b: { x: 0, y: 0 }, corridorHalfWidthM: 30 })
        const width = m.classifyLineChange(base, { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, corridorHalfWidthM: 35 })
        // 7) 站点 256–512 与曲线断线
        const stations = [m.stationCountForWidth(100), m.stationCountForWidth(400), m.stationCountForWidth(9999)]
        const series = m.sampleLayerThicknessSeries(obj([baseRing]), 20, stations[1])
        return {
            at0: { status: at0.status, thick: at0.thicknessM },
            at5: { status: at5.status, thick: at5.thicknessM },
            at10: { status: at10.status, thick: at10.thicknessM },
            hole: { thick: holeSample.thicknessM, intervals: holeSample.intervals.map(i => [i.bottom, i.top]) },
            island: { thick: islandSample.thicknessM, intervals: islandSample.intervals.map(i => [i.bottom, i.top]) },
            multi: { thick: multiSample.thicknessM, segments: multiSample.segments.map(i => [i.bottom, i.top]), count: multiSample.segments.length },
            overlap: { thick: overlapSample.thicknessM, intervals: overlapSample.intervals.map(i => [i.bottom, i.top]) },
            noHit: { status: noHit.status, thick: noHit.thicknessM },
            missing: { status: missing.status, thick: missing.thicknessM },
            classify: { trans, transBack, rot, longer, swapped, width },
            stations,
            series: { stations: series.stations, first: series.thickness[0], last: series.thickness[series.stations - 1], nulls: series.thickness.filter(v => v === null).length },
            probeToS: m.projectPointToSection({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 120, y: 30 }),
            pointAtS: m.sectionPointAtS({ x: 0, y: 0 }, { x: 100, y: 0 }, 25),
        }
    })()`)
    evidence.unit = unitResult
    check('采样：半开边（s=0 命中、s=5 厚 10、s=10 边界无交 null）',
        unitResult.at0.status === 'ok' && unitResult.at0.thick === 10
        && unitResult.at5.status === 'ok' && unitResult.at5.thick === 10
        && unitResult.at10.status === 'no-hit' && unitResult.at10.thick === null,
        JSON.stringify({ at0: unitResult.at0, at5: unitResult.at5, at10: unitResult.at10 }))
    check('采样：扣除 HOLE 得 7 m、深度 2 岛回加得 8 m、多段合计 6 m 且保留两段顶底',
        near(unitResult.hole.thick, 7, 1e-9) && unitResult.hole.intervals.length === 2
        && near(unitResult.island.thick, 8, 1e-9) && unitResult.island.intervals.length === 3
        && near(unitResult.multi.thick, 6, 1e-9) && unitResult.multi.count === 2
        && near(unitResult.overlap.thick, 6, 1e-9) && unitResult.overlap.intervals.length === 1,
        JSON.stringify({ hole: unitResult.hole, island: unitResult.island, multi: unitResult.multi, overlap: unitResult.overlap }))
    check('采样：无交/缺层均为 null 断线，站点限制 256–512，曲线超界断线',
        unitResult.noHit.status === 'no-hit' && unitResult.noHit.thick === null
        && unitResult.missing.status === 'missing' && unitResult.missing.thick === null
        && unitResult.stations.join(',') === '256,400,512'
        && unitResult.series.stations === 400 && unitResult.series.first === 10 && unitResult.series.last === null && unitResult.series.nulls === 200,
        JSON.stringify({ stations: unitResult.stations, series: unitResult.series }))
    check('扫掠判定：整线平移累计有符号 d，旋转/变长/交换 A/B/改半宽结束旧序列',
        unitResult.classify.trans.kind === 'translation' && near(unitResult.classify.trans.d, 25, 1e-9)
        && unitResult.classify.transBack.kind === 'translation' && near(unitResult.classify.transBack.d, -10, 1e-9)
        && unitResult.classify.rot.kind === 'base-change'
        && unitResult.classify.longer.kind === 'base-change'
        && unitResult.classify.swapped.kind === 'base-change'
        && unitResult.classify.width.kind === 'base-change',
        JSON.stringify(unitResult.classify))
    check('3D/图表定位公式：s=clamp((Q−A)·u,0,L)，反向 A+s·u',
        near(unitResult.probeToS.s, 100, 1e-9) && near(unitResult.probeToS.offsetM, 30, 1e-9)
        && near(unitResult.pointAtS.x, 25, 1e-9) && near(unitResult.pointAtS.y, 0, 1e-9),
        JSON.stringify({ probeToS: unitResult.probeToS, pointAtS: unitResult.pointAtS }))

    // ---------- 11) 连续输入合并：≤150ms/组、单组在途、请求上限、末帧收敛 ----------
    await resetNetCounters()
    await resetToGolden()
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    const coalesceStart = (await netSummary()).length
    const dragRun = await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.analysisLinkStore
        const lat = []
        const start = performance.now()
        let d = 0
        while (performance.now() - start < 1500) {
            d = (performance.now() - start) * 0.2
            const a = { x: 37421672.485, y: 4300144.085 + d }
            const b = { x: 37434472.485, y: 4300144.085 + d }
            const t0 = performance.now()
            store.dragLine(a, b, 'drag', 'drag')
            await Promise.resolve()
            lat.push(performance.now() - t0)
            await new Promise(r => setTimeout(r, 20))
        }
        const finalD = d
        const a = { x: 37421672.485, y: 4300144.085 + finalD }
        const b = { x: 37434472.485, y: 4300144.085 + finalD }
        const tRel = performance.now()
        store.dragLine(a, b, 'end', 'drag')
        let converged = false
        while (performance.now() - tRel < 5000) {
            const s = store.sessionState
            const sec = __geomine.section.info()
            if (s.appliedRing && Math.abs(s.appliedRing.d - finalD) < 1e-3
                && s.appliedCorridor && Math.abs(s.appliedCorridor.d - finalD) < 1e-3 && !sec.loading) {
                converged = true
                break
            }
            await new Promise(r => setTimeout(r, 15))
        }
        return { finalD, converged, releaseMs: performance.now() - tRel, inputLatency: lat, state: store.sessionState }
    })()`)
    const dragCalls = (await netSummary(coalesceStart)).filter(c => c.kind === 'ring')
    const dragPairCalls = (await netSummary(coalesceStart)).filter(c => c.kind === 'corridor')
    const dragStarts = dragCalls.map(c => c.startedAt).sort((a, b) => a - b)
    const dragSpacings = dragStarts.slice(1).map((t, i) => t - dragStarts[i])
    const continuousSpacings = dragSpacings.slice(0, -1)
    let maxPerSecond = 0
    for (const t of dragStarts) {
        const count = dragStarts.filter(other => other >= t && other < t + 1000).length
        if (count > maxPerSecond) maxPerSecond = count
    }
    const lastRingBody = dragCalls[dragCalls.length - 1]?.body
    evidence.scheduling.coalesce = {
        finalD: round(dragRun.finalD, 4), groups: dragCalls.length, corridors: dragPairCalls.length,
        minSpacing: round(Math.min(...continuousSpacings), 1), maxPerSecond,
        maxActiveRings: await evaluate(`__p6Net.maxActiveRings`),
        maxActiveCorridors: await evaluate(`__p6Net.maxActiveCorridors`),
        releaseMs: round(dragRun.releaseMs, 1), inputP95: pct(dragRun.inputLatency, 95),
        converged: dragRun.converged,
    }
    check('连续拖动 1.5s：双 POST 合并（连续间隔≥150ms、每秒≤7组、单组在途）',
        dragCalls.length >= 3 && dragCalls.length <= 12 && dragCalls.length === dragPairCalls.length
        && Math.min(...continuousSpacings) >= 140
        && maxPerSecond <= 7 && evidence.scheduling.coalesce.maxActiveRings <= 1
        && evidence.scheduling.coalesce.maxActiveCorridors <= 1,
        JSON.stringify(evidence.scheduling.coalesce))
    check('松手优先提交最终目标并末帧收敛（applied=target=松手线）',
        dragRun.converged && near(lastRingBody?.a.y, GOLDEN.a.y + dragRun.finalD, 1e-6)
        && near(dragRun.state.applied?.position ?? NaN, dragRun.finalD, 1e-3)
        && near(dragRun.state.target.position, dragRun.finalD, 1e-3)
        && dragRun.state.applied?.seq === dragRun.state.target.seq,
        JSON.stringify({ finalD: round(dragRun.finalD, 3), lastBodyY: round(lastRingBody?.a.y, 3), applied: dragRun.state.applied, target: dragRun.state.target, converged: dragRun.converged }))
    check('输入→三维目标 p95 ≤ 50 ms', pct(dragRun.inputLatency, 95) <= 50, `p95=${pct(dragRun.inputLatency, 95)} ms`)

    // ---------- 12) 600 ms 慢网注入：无串帧、单组在途、最终收敛 ----------
    await resetToGolden()
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await resetNetCounters()
    await evaluate(`__p6Net.delayMs = 600`)
    const slowStart = (await netSummary()).length
    const slowRun = await evaluateAwaitJson(`(async () => {
        const store = __geomine.handles.analysisLinkStore
        const start = performance.now()
        let d = 0
        while (performance.now() - start < 2000) {
            d = (performance.now() - start) * 0.05
            const a = { x: 37421672.485, y: 4300144.085 + d }
            const b = { x: 37434472.485, y: 4300144.085 + d }
            store.dragLine(a, b, 'drag', 'drag')
            await new Promise(r => setTimeout(r, 30))
        }
        const finalD = d
        const a = { x: 37421672.485, y: 4300144.085 + finalD }
        const b = { x: 37434472.485, y: 4300144.085 + finalD }
        const tRel = performance.now()
        store.dragLine(a, b, 'end', 'drag')
        let converged = false
        while (performance.now() - tRel < 8000) {
            const s = store.sessionState
            const sec = __geomine.section.info()
            if (s.appliedRing && Math.abs(s.appliedRing.d - finalD) < 1e-3
                && s.appliedCorridor && Math.abs(s.appliedCorridor.d - finalD) < 1e-3 && !sec.loading) {
                converged = true
                break
            }
            await new Promise(r => setTimeout(r, 20))
        }
        const settleMs = performance.now() - tRel
        await new Promise(r => setTimeout(r, 700))
        const after = store.sessionState
        return { finalD, converged, settleMs, state: after }
    })()`)
    const slowCalls = await netSummary(slowStart)
    const slowRing = slowCalls.filter(c => c.kind === 'ring')
    const slowCorridor = slowCalls.filter(c => c.kind === 'corridor')
    const slowFinalRing = slowRing[slowRing.length - 1]
    const slowCountBefore = slowCalls.length
    await sleep(500)
    const slowCountAfter = (await netSummary(slowStart)).length
    evidence.scheduling.slowNet = {
        finalD: round(slowRun.finalD, 4), converged: slowRun.converged, settleMs: round(slowRun.settleMs, 1),
        groups: slowRing.length, corridors: slowCorridor.length,
        aborted: slowCalls.filter(c => c.aborted).length,
        maxActiveRings: await evaluate(`__p6Net.maxActiveRings`),
        maxActiveCorridors: await evaluate(`__p6Net.maxActiveCorridors`),
        noNewAfterSettle: slowCountAfter === slowCountBefore,
    }
    check('600ms 慢网拖动：无串帧（单组在途）、松手后最终收敛且静止后无新请求',
        slowRun.converged && near(slowFinalRing?.body?.a.y, GOLDEN.a.y + slowRun.finalD, 1e-6)
        && near(slowRun.state.appliedRing?.d ?? NaN, slowRun.finalD, 1e-3)
        && near(slowRun.state.appliedCorridor?.d ?? NaN, slowRun.finalD, 1e-3)
        && evidence.scheduling.slowNet.maxActiveRings <= 1 && evidence.scheduling.slowNet.maxActiveCorridors <= 1
        && slowCountAfter === slowCountBefore,
        JSON.stringify(evidence.scheduling.slowNet))
    await evaluate(`__p6Net.delayMs = 0`)
    await resetToGolden()

    // ---------- 13) 单路失败：只禁用依赖项 ----------
    const exp160 = await javaExpected(160)
    await evaluate(`__p6Net.failNextCorridor = 1`)
    await evaluate(`__geomine.link.setSweep(160, 'remote')`)
    await poll(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        return (!sec.loading && sec.corridorError && st.appliedRing && Math.abs(st.appliedRing.d - 160) < 1e-3) ? 1 : 0
    })()`, { timeout: 12000 })
    const corridorFailState = await evaluateJson(`(() => {
        const sec = __geomine.section.info(); const rd = __geomine.link.readout(); const tr = __geomine.link.trend()
        const point = tr.points.find(p => Math.abs(p.d - 160) < 1e-3)
        return { sec, rd, point, dataHoles: Number(document.querySelector('.section-profile')?.dataset.holeCount ?? -1) }
    })()`)
    check('走廊单路 500：环/厚度/净面积仍可用，仅走廊孔依赖项禁用并标错',
        Boolean(corridorFailState.sec.corridorError) && !corridorFailState.sec.ringError
        && corridorFailState.sec.resultLine && near(corridorFailState.sec.resultLine.a.y, GOLDEN.a.y + 160, 1e-6)
        && near(corridorFailState.rd.appliedD, 160, 1e-3) && near(corridorFailState.rd.thicknessM, exp160.thicknessM, 0.002)
        && !corridorFailState.sec.corridor && corridorFailState.sec.corridorSnapshotKey === ''
        && corridorFailState.point && corridorFailState.point.ringApplied === true && corridorFailState.point.corridorApplied === false
        && corridorFailState.point.holeCount === null && corridorFailState.dataHoles === 0,
        JSON.stringify({ corridorError: corridorFailState.sec.corridorError, ringError: corridorFailState.sec.ringError, thick: round(corridorFailState.rd.thicknessM, 3), point: corridorFailState.point && { ring: corridorFailState.point.ringApplied, corridor: corridorFailState.point.corridorApplied, holes: corridorFailState.point.holeCount } }))
    // 走廊恢复
    await setSweepAndWait(180)
    await sleep(200)
    const corridorRecovered = await evaluateJson(`(() => ({ sec: __geomine.section.info(), rd: __geomine.link.readout() }))()`)
    check('走廊恢复：下一次响应双路成对、孔数与错误清除',
        Boolean(corridorRecovered.sec.corridor) && !corridorRecovered.sec.corridorError
        && corridorRecovered.sec.pairedSnapshotKey && corridorRecovered.rd.holeCount > 0 && corridorRecovered.rd.paired === true,
        JSON.stringify({ holes: corridorRecovered.sec.corridor?.holeCount, paired: corridorRecovered.rd.paired, err: corridorRecovered.sec.corridorError }))
    // 环单路 500
    await evaluate(`__p6Net.failNextRing = 1`)
    await evaluate(`__geomine.link.setSweep(220, 'remote')`)
    await poll(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        return (!sec.loading && sec.ringError && st.appliedCorridor && Math.abs(st.appliedCorridor.d - 220) < 1e-3) ? 1 : 0
    })()`, { timeout: 12000 })
    await sleep(250)
    const ringFailState = await evaluateJson(`(() => {
        const sec = __geomine.section.info(); const rd = __geomine.link.readout(); const tr = __geomine.link.trend()
        const point = tr.points.find(p => Math.abs(p.d - 220) < 1e-3)
        return {
            sec, rd, point,
            alert: [...document.querySelectorAll('.profile-alert')].map(el => el.textContent || '').join(' | '),
            dataHoles: Number(document.querySelector('.section-profile')?.dataset.holeCount ?? -1),
            domSel: document.querySelector('.section-profile')?.dataset.selectedLayer ?? '',
            entryAt220: tr.series.entries.find(e => Math.abs(e.d - 220) < 1e-3),
        }
    })()`)
    const corridorHoleCount220 = ringFailState.sec.corridor?.holeCount ?? -1
    check('环单路 500：走廊独立画孔/里程轴并明确“无环”，趋势缺层留缺口',
        Boolean(ringFailState.sec.ringError) && ringFailState.sec.resultLine && near(ringFailState.sec.resultLine.a.y, GOLDEN.a.y + 180, 1e-6)
        && ringFailState.sec.corridor && ringFailState.sec.corridorLine && near(ringFailState.sec.corridorLine.a.y, GOLDEN.a.y + 220, 1e-6)
        && ringFailState.dataHoles === corridorHoleCount220 && corridorHoleCount220 > 0
        && /无环/.test(ringFailState.alert)
        && ringFailState.point && ringFailState.point.ringApplied === false && ringFailState.point.corridorApplied === true
        && ringFailState.point.holeCount === corridorHoleCount220 && Object.keys(ringFailState.point.layers || {}).length === 0
        && ringFailState.entryAt220 && ringFailState.entryAt220.value === null,
        JSON.stringify({ ringError: ringFailState.sec.ringError, corridorHoles: corridorHoleCount220, dataHoles: ringFailState.dataHoles, alert: ringFailState.alert, point: ringFailState.point && { ring: ringFailState.point.ringApplied, corridor: ringFailState.point.corridorApplied, holes: ringFailState.point.holeCount }, entry: ringFailState.entryAt220?.value }))
    // 环恢复
    await setSweepAndWait(200)
    await sleep(200)
    const ringRecovered = await evaluateJson('(() => ({ sec: __geomine.section.info(), rd: __geomine.link.readout() }))()')
    check('环恢复：双路成对、错误清除、读数回到 3.258 m',
        !ringRecovered.sec.ringError && !ringRecovered.sec.corridorError
        && ringRecovered.sec.pairedSnapshotKey && near(ringRecovered.rd.thicknessM, 3.258, 0.002),
        JSON.stringify({ err: ringRecovered.sec.ringError, thick: round(ringRecovered.rd.thicknessM, 4), paired: Boolean(ringRecovered.sec.pairedSnapshotKey) }))

    // ---------- 14) 乱序：晚到旧响应不得回写 ----------
    await resetToGolden()
    const providerAbortedBefore = await evaluate(`__geomine.section.requestInfo().aborted`)
    await evaluate(`(async () => {
        window.__p6ProviderCalls = []
        // P7a：交付服务不再提供 /fixtures 静态夹具；乱序测试复用本次真实 Java 剖面响应作为 200 负载。
        if (!window.__p6Fixture) window.__p6Fixture = window.__p6LastRing
        if (!window.__p6Fixture || !Array.isArray(window.__p6Fixture.objects)) throw new Error('P6 out-of-order fixture unavailable: no real Java ring response captured')
        __geomine.section.setProvider(async (req, opts) => {
            const fixture = window.__p6Fixture
            const a = { x: req.a.x, y: req.a.y }
            const b = { x: req.b.x, y: req.b.y }
            const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
            return await new Promise((resolve, reject) => {
                const entry = {
                    req: { a, b }, aborted: false,
                    resolve: () => resolve({
                        ...fixture, a, b, lengthM: length,
                        plane: { anchor: a, normal: { x: -(b.y - a.y) / length, y: (b.x - a.x) / length, z: 0 }, intersectionOffsetM: 0.001 },
                        algorithmVersion: 'p6-out-of-order', objects: fixture.objects.map(o => ({ ...o })),
                    }),
                }
                window.__p6ProviderCalls.push(entry)
                if (opts && opts.signal) {
                    opts.signal.addEventListener('abort', () => {
                        entry.aborted = true
                        reject(new DOMException('Aborted', 'AbortError'))
                    }, { once: true })
                }
            })
        })
        return true
    })()`)
    await evaluate(`__geomine.link.setSweep(200, 'remote')`)
    await poll(`window.__p6ProviderCalls.length >= 1 ? 1 : 0`, { timeout: 5000 })
    await evaluate(`__geomine.link.setSweep(400, 'remote')`)
    await poll(`window.__p6ProviderCalls.length >= 2 ? 1 : 0`, { timeout: 5000 })
    await evaluate(`window.__p6ProviderCalls[1].resolve()`)
    await poll(`(() => {
        const st = __geomine.link.state(); const sec = __geomine.section.info()
        return (!sec.loading && st.appliedRing && Math.abs(st.appliedRing.d - 400) < 1e-3
            && sec.resultLine && Math.abs(sec.resultLine.b.y - ${GOLDEN.b.y + 400}) < 1e-6) ? 1 : 0
    })()`, { timeout: 8000 })
    // 晚到旧响应（200）在 400 已应用后到达
    await evaluate(`window.__p6ProviderCalls[0].resolve && window.__p6ProviderCalls[0].resolve()`)
    await sleep(500)
    const outOfOrder = await evaluateJson(`(() => {
        const st = __geomine.link.state(); const sec = __geomine.section.info()
        return {
            state: st, sec, requestInfo: sec.requestInfo,
            provider: window.__p6ProviderCalls.map(c => ({ a: c.req.a, b: c.req.b, aborted: c.aborted })),
        }
    })()`)
    check('乱序注入：旧请求 200 晚到不得覆盖已应用的新结果 400（末帧收敛）',
        Boolean(outOfOrder.provider[0]?.aborted)
        && outOfOrder.requestInfo.aborted > providerAbortedBefore
        && near(outOfOrder.state.appliedRing?.d ?? NaN, 400, 1e-3)
        && outOfOrder.sec.resultLine && Math.abs(outOfOrder.sec.resultLine.b.y - (GOLDEN.b.y + 400)) < 1e-6
        && near(outOfOrder.state.target.position, 400, 1e-3)
        && near(outOfOrder.sec.resultLine?.a.y ?? NaN, GOLDEN.a.y + 400, 1e-6),
        JSON.stringify({ provider: outOfOrder.provider, applied: outOfOrder.state.appliedRing, resultB: outOfOrder.sec.resultLine, aborted: outOfOrder.requestInfo.aborted }))
    await evaluate(`__geomine.section.setProvider(null)`)
    await resetToGolden()

    // ---------- 15) 底栏收起 / 手动播放自动展开 / 页面隐藏 ----------
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 3000, step: 100 })`)
    await evaluate(`__geomine.handles.animationStore.sweep.current = 0`)
    await evaluate(`__geomine.link.play('remote')`)
    await poll(`__geomine.animation.sweep().steps >= 1 && __geomine.animation.sweep().playing ? 1 : 0`, { timeout: 6000 })
    const collapseCallsBefore = (await netSummary()).length
    await evaluate(`document.querySelector('.dock-close')?.click()`)
    await sleep(250)
    await poll(`(() => {
        const st = __geomine.link.state(); const sec = __geomine.section.info()
        return (!st.playing && !sec.loading && st.applied && Math.abs(st.applied.position - st.target.position) < 1e-3) ? 1 : 0
    })()`, { timeout: 8000 })
    const collapsed1 = await evaluateJson(`(() => ({ state: __geomine.link.state(), dock: Boolean(document.querySelector('.results')), section: Boolean(document.querySelector('.section-profile')), calls: __p6Net.calls.length }))()`)
    await sleep(900)
    const collapsed2 = await evaluateJson(`(() => ({ state: __geomine.link.state(), calls: __p6Net.calls.length }))()`)
    check('主动收起底栏：暂停播放、最终目标落定后无后台推进（无新请求/位置不变）',
        collapsed1.dock === false && collapsed1.section === false && collapsed1.state.playing === false
        && collapsed2.state.sweep.current === collapsed1.state.sweep.current
        && collapsed2.calls === collapsed1.calls,
        JSON.stringify({ dock: collapsed1.dock, playing: collapsed1.state.playing, current: round(collapsed1.state.sweep.current, 2), calls: `${collapsed1.calls}->${collapsed2.calls}` }))
    // 回来保留位置且不自动续播
    await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(el => el.title === '结果区显隐'); b?.click(); return Boolean(b) })()`)
    await poll(`document.querySelector('.section-profile') ? 1 : 0`, { timeout: 5000 })
    await sleep(250)
    const reopened = await evaluateJson(`(() => ({ state: __geomine.link.state(), section: Boolean(document.querySelector('.section-profile')) }))()`)
    check('重新展开底栏：位置保留且不自动续播',
        reopened.section && reopened.state.playing === false
        && reopened.state.sweep.current === collapsed1.state.sweep.current,
        JSON.stringify({ section: reopened.section, playing: reopened.state.playing, current: round(reopened.state.sweep.current, 2) }))
    // 收起状态下直接播放：自动展开底栏
    await evaluate(`document.querySelector('.dock-close')?.click()`)
    await sleep(250)
    const collapsedAgain = await evaluate(`!document.querySelector('.results')`)
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 3000, step: 100 }); __geomine.handles.animationStore.sweep.current = 0`)
    await evaluate(`__geomine.handles.analysisLinkStore.play('remote')`)
    await sleep(250)
    const autoExpanded = await evaluateJson(`(() => ({ section: Boolean(document.querySelector('.section-profile')), playing: __geomine.animation.sweep().playing }))()`)
    check('底栏收起状态下开始播放：自动展开结果区',
        collapsedAgain && autoExpanded.section && autoExpanded.playing === true,
        JSON.stringify({ collapsedAgain, ...autoExpanded }))
    // 页面隐藏：暂停并保持位置，恢复可见后不自动续播
    await poll(`__geomine.animation.sweep().steps >= 1 ? 1 : 0`, { timeout: 4000 })
    await evaluate(`(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        Object.defineProperty(document, 'hidden', { value: true, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
        return true
    })()`)
    await sleep(250)
    await poll(`!__geomine.animation.sweep().playing ? 1 : 0`, { timeout: 4000 })
    const hiddenState1 = await evaluateJson(`(() => ({
        state: __geomine.link.state(),
        visible: (() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); return true })(),
    }))()`)
    await sleep(600)
    const hiddenState2 = await evaluateJson(`(() => ({ state: __geomine.link.state() }))()`)
    check('页面隐藏：暂停播放并保留位置，恢复可见后不自动续播',
        hiddenState1.state.playing === false
        && hiddenState2.state.playing === false
        && hiddenState2.state.sweep.current === hiddenState1.state.sweep.current,
        JSON.stringify({ playing: hiddenState2.state.playing, current: round(hiddenState2.state.sweep.current, 2) }))
    await evaluate(`__geomine.link.pause('remote')`)
    await poll(`(() => !__geomine.section.info().loading ? 1 : 0)()`, { timeout: 6000 })
    await resetToGolden()

    // ---------- 16) 关工具：取消在途/定时器/缓存，晚到结果不回写 ----------
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await resetNetCounters()
    await evaluate(`__p6Net.delayMs = 600`)
    const closeEpochBefore = await evaluate(`__geomine.section.info().sessionEpoch`)
    const closeNetStart = (await netSummary()).length
    await evaluate(`__geomine.link.setSweep(150, 'remote')`)
    await poll(`(() => (__p6Net.calls || []).slice(${closeNetStart}).some(c => c.kind === 'ring') ? 1 : 0)()`, { timeout: 4000 })
    await evaluate(`__geomine.section.enable(false)`)
    await sleep(350)
    const closedState = await evaluateJson(`(() => {
        const sec = __geomine.section.info()
        return { sec, state: __geomine.link.state(), profile: Boolean(document.querySelector('.section-profile')), calls: __p6Net.calls.slice(${closeNetStart}).map(c => ({ kind: c.kind, aborted: c.aborted, status: c.status })) }
    })()`)
    await sleep(800)
    const closedAfter = await evaluateJson(`(() => {
        const sec = __geomine.section.info()
        return { result: sec.objectCount, corridor: Boolean(sec.corridor), loading: sec.loading, profile: Boolean(document.querySelector('.section-profile')) }
    })()`)
    check('关闭工具：epoch 递增、在途双路取消、待发清空、图表卸载且晚到结果不回写',
        closedState.sec.sessionEpoch > closeEpochBefore
        && closedState.sec.objectCount === 0 && closedState.sec.corridor === null
        && closedState.sec.loading === false && closedState.profile === false
        && closedState.state.tool === null && closedState.state.trendPointCount === 0
        && closedAfter.result === 0 && closedAfter.corridor === false && closedAfter.loading === false
        && closedState.calls.some(c => c.aborted === true),
        JSON.stringify({ epochBefore: closeEpochBefore, epochAfter: closedState.sec.sessionEpoch, result: closedAfter.result, profile: closedState.profile, calls: closedState.calls }))
    await evaluate(`__p6Net.delayMs = 0`)
    await evaluate(`__geomine.section.enable(true)`)
    const reopenReady = await poll(`(() => {
        const sec = __geomine.section.info()
        return (sec.enabled && sec.objectCount === 8 && sec.corridor?.holeCount === 16 && !sec.loading && sec.pairedSnapshotKey) ? 1 : 0
    })()`, { timeout: 45000 })
    const reopenedState = await evaluateJson(`(() => ({ sec: __geomine.section.info(), state: __geomine.link.state(), trend: __geomine.link.trend().summary }))()`)
    check('重新开启工具：新 epoch/新趋势序列从 d=0 开始，原始 A/B 保留',
        reopenReady === 1 && reopenedState.sec.sessionEpoch > closedState.sec.sessionEpoch
        && reopenedState.state.baseLine && near(reopenedState.state.baseLine.lengthM, 12800, 1e-3)
        && near(reopenedState.state.baseLine.a.y, GOLDEN.a.y, 1e-6)
        && reopenedState.trend.pointCount === 1 && near(reopenedState.trend.appliedD ?? NaN, 0, 1e-3),
        JSON.stringify({ epoch: reopenedState.sec.sessionEpoch, base: reopenedState.state.baseLine, trend: { points: reopenedState.trend.pointCount, appliedD: reopenedState.trend.appliedD } }))
    const reopenedCard = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        tag: Boolean(document.querySelector('.sweep-trend-tag')),
        cardState: __geomine.link.card(),
    }))()`)
    check('重新开启工具：浮动卡片回到初始隐藏/未固定状态',
        !reopenedCard.card && !reopenedCard.tag && reopenedCard.cardState.visible === false
        && reopenedCard.cardState.pinned === false && reopenedCard.cardState.collapsed === false,
        JSON.stringify(reopenedCard))
    // 播放扫掠 → 浮动卡片自动出现；卡片暂停/复位按钮可用
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 3000, step: 100 })`)
    await evaluate(`__geomine.handles.animationStore.sweep.current = 0`)
    await evaluate(`__geomine.link.play('remote')`)
    await poll(`document.querySelector('.scene .sweep-trend') && __geomine.animation.sweep().playing && __geomine.animation.sweep().steps >= 1 ? 1 : 0`, { timeout: 6000 })
    const cardAfterPlay = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        cardState: __geomine.link.card(),
        playing: __geomine.animation.sweep().playing,
        currentText: document.querySelector('[data-testid="trend-current-value"]')?.textContent || '',
    }))()`)
    check('播放扫掠自动出现浮动趋势卡片（自动态）',
        cardAfterPlay.card && cardAfterPlay.cardState.visible === true
        && cardAfterPlay.cardState.autoShown === true && cardAfterPlay.cardState.pinned === false
        && cardAfterPlay.playing === true,
        JSON.stringify(cardAfterPlay))
    await evaluate(`document.querySelector('[data-testid="trend-card-pause"]')?.click()`)
    await poll(`(() => {
        const st = __geomine.link.state(); const sec = __geomine.section.info()
        return (!__geomine.animation.sweep().playing && !sec.loading && st.applied
            && Math.abs(st.applied.position - st.target.position) < 1e-3) ? 1 : 0
    })()`, { timeout: 10000 })
    const cardPaused = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        playing: __geomine.animation.sweep().playing,
        applied: __geomine.link.state().applied,
        target: __geomine.link.state().target,
    }))()`)
    check('浮动卡片暂停按钮：暂停播放、最终目标落定且卡片保留',
        cardPaused.card && cardPaused.playing === false
        && cardPaused.applied && cardPaused.target
        && Math.abs(cardPaused.applied.position - cardPaused.target.position) < 1e-3,
        JSON.stringify({ card: cardPaused.card, playing: cardPaused.playing, applied: cardPaused.applied?.position, target: cardPaused.target?.position }))
    await evaluate(`document.querySelector('[data-testid="trend-card-reset"]')?.click()`)
    await poll(`(() => {
        const line = __geomine.section.info().line
        const sec = __geomine.section.info(); const st = __geomine.link.state()
        return (!sec.loading && Math.abs(line.a.x - ${GOLDEN.a.x}) < 1e-6 && Math.abs(line.a.y - ${GOLDEN.a.y}) < 1e-6
            && Math.abs(line.b.x - ${GOLDEN.b.x}) < 1e-6 && Math.abs(line.b.y - ${GOLDEN.b.y}) < 1e-6
            && st.applied && Math.abs(st.applied.position) < 1e-3) ? 1 : 0
    })()`, { timeout: 15000 })
    const cardReset = await evaluateJson(`(() => ({
        card: Boolean(document.querySelector('.sweep-trend')),
        playing: __geomine.animation.sweep().playing,
        line: __geomine.section.info().line,
        cardState: __geomine.link.card(),
    }))()`)
    check('浮动卡片复位按钮：回到基准 A/B 且卡片保留',
        cardReset.card && cardReset.playing === false
        && near(cardReset.line.a.x, GOLDEN.a.x, 1e-6) && near(cardReset.line.a.y, GOLDEN.a.y, 1e-6)
        && near(cardReset.line.b.x, GOLDEN.b.x, 1e-6) && near(cardReset.line.b.y, GOLDEN.b.y, 1e-6)
        && cardReset.cardState.visible === true,
        JSON.stringify({ card: cardReset.card, playing: cardReset.playing, line: cardReset.line, cardState: cardReset.cardState }))

    // ---------- 17) 跨版本：旧版本在途请求取消/旧代次不得回写 ----------
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await resetNetCounters()
    await evaluate(`__p6Net.delayMs = 600`)
    const versionEpochBefore = await evaluate(`__geomine.section.info().sessionEpoch`)
    const versionNetStart = (await netSummary()).length
    // 用未访问过的偏移（避免命中前序播放/复位用例留下的环缓存）确保在途双路可被切版本取消
    await evaluate(`__geomine.link.setSweep(137, 'remote')`)
    await poll(`(() => (__p6Net.calls || []).slice(${versionNetStart}).some(c => c.kind === 'ring') ? 1 : 0)()`, { timeout: 4000 })
    const switched = await evaluateAwaitJson(`(async () => {
        const trigger = document.querySelector('.vs-trigger')
        trigger?.click()
        await new Promise(r => setTimeout(r, 350))
        const items = [...document.querySelectorAll('.el-dropdown-menu__item')]
        const target = items.find(el => /模型生成示例|v2\\b/.test(el.textContent || ''))
        if (!target) return { clicked: false, items: items.map(i => i.textContent || '') }
        target.click()
        return { clicked: true, text: target.textContent || '' }
    })()`)
    const version8Ready = await poll(`(() => {
        const sec = __geomine.section.info()
        return (sec.modelVersionId === '8' && sec.objectCount === 8 && sec.corridor && !sec.loading && sec.pairedSnapshotKey) ? 1 : 0
    })()`, { timeout: 60000, interval: 200 })
    await sleep(1200)
    const versionState = await evaluateJson(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        const tr = __geomine.link.trend()
        return {
            sec, state: st, summary: tr.summary, points: tr.points.map(p => ({ d: p.d, modelVersionId: p.modelVersionId })),
            card: Boolean(document.querySelector('.sweep-trend')), tag: Boolean(document.querySelector('.sweep-trend-tag')),
            cardState: __geomine.link.card(),
            calls: __p6Net.calls.slice(${versionNetStart}).map(c => ({ kind: c.kind, body: c.body, aborted: c.aborted, status: c.status })),
        }
    })()`)
    check('切换到版本 8：旧版本在途请求被取消，新会话只应用版本 8 响应（无旧结果回写）',
        switched.clicked === true && version8Ready === 1
        && versionState.sec.modelVersionId === '8'
        && versionState.sec.sessionEpoch > versionEpochBefore
        && versionState.calls.some(c => c.body && String(c.body.modelVersionId) === '7' && c.aborted === true)
        && versionState.points.every(p => p.modelVersionId === '8' || p.modelVersionId === '')
        && versionState.state.baseLine && versionState.state.tool === 'section'
        && !versionState.card && !versionState.tag
        && versionState.cardState.pinned === false && versionState.cardState.collapsed === false
        && versionState.cardState.visible === false,
        JSON.stringify({ switched: switched.text, epochBefore: versionEpochBefore, epochAfter: versionState.sec.sessionEpoch, modelVersionId: versionState.sec.modelVersionId, points: versionState.points, card: versionState.card, cardState: versionState.cardState, calls: versionState.calls.map(c => ({ v: c.body?.modelVersionId, aborted: c.aborted, status: c.status })) }))
    await evaluate(`__p6Net.delayMs = 0`)
    // 切回版本 7
    const switchedBack = await evaluateAwaitJson(`(async () => {
        const trigger = document.querySelector('.vs-trigger')
        trigger?.click()
        await new Promise(r => setTimeout(r, 350))
        const items = [...document.querySelectorAll('.el-dropdown-menu__item')]
        const target = items.find(el => /hybrid_five_unit|v1\\b/.test(el.textContent || ''))
        if (!target) return { clicked: false, items: items.map(i => i.textContent || '') }
        target.click()
        return { clicked: true, text: target.textContent || '' }
    })()`)
    const version7Ready = await poll(`(() => {
        const sec = __geomine.section.info()
        return (sec.modelVersionId === '7' && sec.objectCount === 8 && sec.ringCount === 27 && sec.corridor?.holeCount === 16 && !sec.loading && sec.pairedSnapshotKey) ? 1 : 0
    })()`, { timeout: 60000, interval: 200 })
    check('切回版本 7 工作台恢复（8 对象 / 27 环 / 16 孔）', switchedBack.clicked === true && version7Ready === 1,
        JSON.stringify({ switched: switchedBack.text, ready: version7Ready }))
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)

    // ---------- 18) 3D↔图表双向定位 / 拖动锁 s / 隐藏选层 ----------
    await resetToGolden()
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await setSweepAndWait(200)
    await evaluate(`__geomine.fitView(1.2)`)
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 8, distanceFactor: 0.75 })`)
    await sleep(650)
    // 18a) 三维拾取剖面点 Q → s=clamp((Q.xy−A)·u,0,L) 且高亮对应对象
    // 暂时隐藏模型图层，避免射线命中被材质裁剪隐藏的模型表面（填充面仍可见可拾取）
    await evaluate(`['stratum','borehole','workingface','roadway'].forEach(t => __geomine.setLayerVisible(t, false))`)
    await sleep(350)
    const pick3d = await evaluateJson(`__geomine.section.objectScreen('L06')`)
    if (pick3d) await clickAt(pick3d.x, pick3d.y)
    await sleep(450)
    const after3dPick = await evaluateJson(`(() => ({
        state: __geomine.link.state(), sec: __geomine.section.info(), line: __geomine.section.line(),
        selected: __geomine.handles.store.selectedObject ? { type: __geomine.handles.store.selectedObject.type, name: __geomine.handles.store.selectedObject.name } : null,
    }))()`)
    await evaluate(`['stratum','borehole','workingface','roadway'].forEach(t => __geomine.setLayerVisible(t, true))`)
    await sleep(250)
    check('三维拾取剖面点 Q：游标 s 与命中点一致，并高亮/锁定对应图层（来源 3d）',
        Boolean(pick3d) && pick3d.sectionPoint && Number.isFinite(pick3d.sectionPoint.sM)
        && after3dPick.state.pinnedCode === 'L06'
        && after3dPick.sec.highlighted === 'L06' && after3dPick.sec.highlightSource === '3d'
        && typeof after3dPick.state.cursorS === 'number'
        && Math.abs(after3dPick.state.cursorS - Math.min(12800, Math.max(0, pick3d.sectionPoint.sM))) <= 25
        && after3dPick.line && after3dPick.line.cursorVisible === true
        && after3dPick.line.appliedA && Math.abs(after3dPick.line.appliedA.y - (GOLDEN.a.y + 200)) < 1e-6,
        JSON.stringify({ pick: pick3d && { x: round(pick3d.x, 1), y: round(pick3d.y, 1), sM: round(pick3d.sectionPoint?.sM, 2) }, cursorS: round(after3dPick.state.cursorS, 2), pinned: after3dPick.state.pinnedCode, source: after3dPick.sec.highlightSource, selected: after3dPick.selected, cursorVisible: after3dPick.line?.cursorVisible }))

    // 18b) 图表点击/悬停反向定位（主图 + 厚度图）
    async function mainChartPixel(s, z) {
        return evaluateAwaitJson(`(async () => {
            const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
            if (!url) return null
            const mod = await import(url)
            const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
            const dom = document.querySelector('.profile-chart')
            const inst = getInstance && getInstance(dom)
            if (!inst) return null
            const px = inst.convertToPixel({ gridIndex: 0 }, [${s}, ${z}])
            if (!Array.isArray(px)) return null
            const rect = dom.getBoundingClientRect()
            return { x: rect.left + px[0], y: rect.top + px[1] }
        })()`)
    }
    const sample3200 = await evaluateJson(`__geomine.link.sampleAt(3200, 'L06')`)
    const zMid3200 = sample3200.segments?.[0]
        ? (sample3200.segments[0].top + sample3200.segments[0].bottom) / 2 : 1100
    const mainPx = await mainChartPixel(3200, zMid3200)
    if (mainPx) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mainPx.x, y: mainPx.y, button: 'none', buttons: 0 })
    await sleep(220)
    const hoverState = await evaluateJson(`(() => {
        const state = __geomine.link.state(); const readout = __geomine.link.readout()
        return {
            state, readout, line: __geomine.section.line(),
            exact: __geomine.link.sampleAt(state.hoverS ?? -1, readout.layerCode),
        }
    })()`)
    check('主图悬停反向定位：hoverS≈3200、读数按精确 s 重算、三维游标同步',
        Boolean(mainPx) && typeof hoverState.state.hoverS === 'number'
        && Math.abs(hoverState.state.hoverS - 3200) <= 30
        && near(hoverState.readout.s, hoverState.state.hoverS, 1e-6)
        && ((hoverState.readout.thicknessM == null && hoverState.exact.thicknessM == null)
            || near(hoverState.readout.thicknessM, hoverState.exact.thicknessM, 1e-6))
        && hoverState.line && near(hoverState.line.cursorS, hoverState.state.hoverS, 1e-6),
        JSON.stringify({ pixelX: mainPx && round(mainPx.x, 1), hoverS: round(hoverState.state.hoverS, 2), readoutS: round(hoverState.readout.s, 2), layer: hoverState.readout.layerCode, thickness: round(hoverState.readout.thicknessM, 4), exact: round(hoverState.exact.thicknessM, 4), cursorS3d: round(hoverState.line?.cursorS, 2) }))
    if (mainPx) await clickAt(mainPx.x, mainPx.y)
    await sleep(250)
    const clickMainState = await evaluateJson(`(() => {
        const state = __geomine.link.state(); const readout = __geomine.link.readout()
        return {
            state, readout, line: __geomine.section.line(),
            exact: __geomine.link.sampleAt(state.cursorS ?? -1, readout.layerCode),
        }
    })()`)
    check('主图点击只锁里程：cursorS≈3200、读数按精确 s 重算且三维游标同步',
        typeof clickMainState.state.cursorS === 'number'
        && Math.abs(clickMainState.state.cursorS - 3200) <= 30
        && near(clickMainState.readout.s, clickMainState.state.cursorS, 1e-6)
        && ((clickMainState.readout.thicknessM == null && clickMainState.exact.thicknessM == null)
            || near(clickMainState.readout.thicknessM, clickMainState.exact.thicknessM, 1e-6))
        && clickMainState.line && near(clickMainState.line.cursorS, clickMainState.state.cursorS, 1e-6),
        JSON.stringify({ cursorS: round(clickMainState.state.cursorS, 2), readoutS: round(clickMainState.readout.s, 2), layer: clickMainState.readout.layerCode, thickness: round(clickMainState.readout.thicknessM, 4), exact: round(clickMainState.exact.thicknessM, 4), cursor3d: round(clickMainState.line?.cursorS, 2) }))
    // 厚度曲线点击
    const thickPx = await evaluateAwaitJson(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const dom = document.querySelector('.thickness-chart')
        const inst = getInstance && getInstance(dom)
        if (!inst) return null
        const px = inst.convertToPixel({ xAxisIndex: 0 }, 5000)
        const x = Array.isArray(px) ? px[0] : px
        if (!Number.isFinite(x)) return null
        const rect = dom.getBoundingClientRect()
        return { x: rect.left + x, y: rect.top + rect.height * 0.5 }
    })()`)
    if (thickPx) await clickAt(thickPx.x, thickPx.y)
    await sleep(250)
    const thickClick = await evaluateJson(`(() => ({ state: __geomine.link.state(), readout: __geomine.link.readout(), line: __geomine.section.line() }))()`)
    check('厚度曲线点击反向定位：游标锁到对应里程，读数与三维游标一致',
        Boolean(thickPx) && typeof thickClick.state.cursorS === 'number'
        && Math.abs(thickClick.state.cursorS - 5000) <= 45
        && near(thickClick.readout.s, thickClick.state.cursorS, 1e-6)
        && thickClick.line && near(thickClick.line.cursorS, thickClick.state.cursorS, 1e-6),
        JSON.stringify({ pixel: thickPx && { x: round(thickPx.x, 1), y: round(thickPx.y, 1) }, cursorS: round(thickClick.state.cursorS, 2), readoutS: round(thickClick.readout.s, 2), cursor3d: round(thickClick.line?.cursorS, 2) }))

    // 18c) 拖动锁 s：拖动中 seek 忽略；改线长超界截到新端点并提示
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await sleep(120)
    const lockLine = { a: { x: GOLDEN.a.x, y: GOLDEN.a.y + 200 }, b: { x: GOLDEN.b.x, y: GOLDEN.b.y + 200 } }
    await evaluate(`__geomine.handles.analysisLinkStore.dragLine(${JSON.stringify(lockLine.a)}, ${JSON.stringify(lockLine.b)}, 'drag', 'drag')`)
    await evaluate(`__geomine.link.seek(1000, 'remote')`)
    await evaluate(`__geomine.link.hoverS(2000, 'remote')`)
    await sleep(120)
    const lockedState = await evaluateJson(`__geomine.link.state()`)
    // 拖动端点旋转为较短线（长度 < 6400）触发超界截断提示
    const shortB = { x: GOLDEN.a.x + 3000, y: GOLDEN.a.y + 3000 }
    await evaluate(`__geomine.handles.analysisLinkStore.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(shortB)}, 'end', 'drag')`)
    await sleep(250)
    const clampedState = await evaluateJson(`__geomine.link.state()`)
    check('拖动锁 s：拖动中 seek/hover 不改变游标；改短后超界截到新端点并提示',
        lockedState.dragLock === true && near(lockedState.cursorS, 6400, 1e-6)
        && lockedState.hoverS === null
        && clampedState.dragLock === false
        && typeof clampedState.cursorS === 'number' && clampedState.cursorS <= Math.hypot(3000, 3000) + 1e-6
        && clampedState.cursorS <= 6400 + 1e-6 && clampedState.cursorS > 0
        && /截到|端点/.test(clampedState.notice || ''),
        JSON.stringify({ dragLock: lockedState.dragLock, cursorDuring: lockedState.cursorS, hoverDuring: lockedState.hoverS, cursorAfter: round(clampedState.cursorS, 2), newLen: round(Math.hypot(3000, 3000), 2), notice: clampedState.notice }))
    // 恢复原线
    await evaluate(`__geomine.handles.analysisLinkStore.dragLine(${JSON.stringify(GOLDEN.a)}, ${JSON.stringify(GOLDEN.b)}, 'end', 'drag')`)
    await poll(`(() => {
        const sec = __geomine.section.info()
        return !sec.loading && sec.resultLine && Math.abs(sec.resultLine.b.x - ${GOLDEN.b.x}) < 1e-6
            && Math.abs(sec.resultLine.b.y - ${GOLDEN.b.y}) < 1e-6 ? 1 : 0
    })()`, { timeout: 20000 })

    // 18d) 未落在剖面上的模型拾取：只选层不伪造里程
    await evaluate(`__geomine.link.pin('L01', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await sleep(150)
    await evaluate(`__geomine.handles.sectionStore.setEnabled(false)`)
    await sleep(450)
    const stratumModel = await evaluateJson(`(() => {
        const info = __geomine.info()
        const m = (info.models || []).find(item => item.type === 'stratum') || null
        if (!m) return null
        const pt = __geomine.projectModel(m.id)
        return { id: m.id, name: m.name, point: pt }
    })()`)
    let stratumClick = null
    if (stratumModel?.point) {
        await clickAt(stratumModel.point.x, stratumModel.point.y)
        await sleep(350)
        stratumClick = await evaluateJson(`(() => ({
            selected: __geomine.handles.store.selectedObject ? { type: __geomine.handles.store.selectedObject.type, name: __geomine.handles.store.selectedObject.name } : null,
            state: __geomine.link.state(), sec: __geomine.section.info(),
        }))()`)
    }
    check('未落在剖面上的模型拾取：只选层（或保持），不伪造里程',
        Boolean(stratumModel?.point) && stratumClick && stratumClick.selected?.type === 'stratum'
        && near(stratumClick.state.cursorS, 6400, 1e-6)
        && stratumClick.state.hoverS === null,
        JSON.stringify({ model: stratumModel && { name: stratumModel.name }, selected: stratumClick?.selected, cursorS: stratumClick?.state.cursorS, pinned: stratumClick?.state.pinnedCode }))
    await evaluate(`__geomine.handles.sectionStore.setEnabled(true)`)
    await evaluate(`__geomine.handles.sectionStore.setLineEditing(true)`)
    await poll(`(() => { const i = __geomine.section.info(); return i.enabled && i.built && i.built.objectCount === 8 ? 1 : 0 })()`, { timeout: 30000 })

    // 18e) 隐藏选层：切到下一可见相交层；全隐藏提示选择图层
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await sleep(250)
    await evaluate(`__geomine.section.setVisible('L06', false)`)
    await sleep(400)
    const hiddenLayerState = await evaluateJson(`(() => ({
        state: __geomine.link.state(), readout: __geomine.link.readout(),
        domLayer: document.querySelector('.section-profile')?.dataset.selectedLayer ?? '',
        curveLayer: document.querySelector('.th-layer')?.textContent || '',
    }))()`)
    check('隐藏选中层：自动切到下一可见相交层并提示，厚度曲线/读数跟随',
        hiddenLayerState.state.selectedLayerCode !== 'L06' && Boolean(hiddenLayerState.state.selectedLayerCode)
        && hiddenLayerState.state.pinnedCode !== 'L06'
        && /隐藏|切到/.test(hiddenLayerState.state.notice || '')
        && hiddenLayerState.domLayer === hiddenLayerState.state.selectedLayerCode
        && hiddenLayerState.readout.layerCode !== 'L06'
        && hiddenLayerState.curveLayer.includes(hiddenLayerState.state.selectedLayerCode),
        JSON.stringify({ selected: hiddenLayerState.state.selectedLayerCode, pinned: hiddenLayerState.state.pinnedCode, notice: hiddenLayerState.state.notice, domLayer: hiddenLayerState.domLayer }))
    await evaluate(`Object.keys(__geomine.handles.sectionStore.objectStates).forEach(code => __geomine.section.setVisible(code, false))`)
    await sleep(400)
    const allHiddenState = await evaluateJson(`(() => ({
        state: __geomine.link.state(), readout: __geomine.link.readout(),
        status: document.querySelector('.th-status')?.textContent || '',
    }))()`)
    check('全部图层隐藏：提示选择图层，不再显示选层曲线/读数',
        allHiddenState.state.selectedLayerCode === null && allHiddenState.readout.layerCode === null
        && /全部|选择/.test(allHiddenState.state.notice || '')
        && /未选择|等待/.test(allHiddenState.status),
        JSON.stringify({ selected: allHiddenState.state.selectedLayerCode, notice: allHiddenState.state.notice, status: allHiddenState.status }))
    await evaluate(`Object.keys(__geomine.handles.sectionStore.objectStates).forEach(code => __geomine.section.setVisible(code, true))`)
    await sleep(350)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await resetToGolden()
    await sleep(200)

    // ---------- 19) 性能分位（热身后连续拖动 30s×3 轮；可 P6_PERF_SKIP=1 跳过） ----------
    if (PERF_ENABLED) {
        await evaluateAwaitJson(`(async () => {
            const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
            const mod = await import(url)
            const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
            const dom = document.querySelector('.profile-chart')
            const inst = dom ? getInstance(dom) : null
            window.__p6Perf = { rendered: [], frames: [] }
            if (inst) {
                if (window.__p6RenderedHandler) inst.off('rendered', window.__p6RenderedHandler)
                window.__p6RenderedHandler = () => window.__p6Perf.rendered.push(performance.now())
                inst.on('rendered', window.__p6RenderedHandler)
            }
            return Boolean(inst)
        })()`)
        await evaluate(`window.__p6RunPerfRound = async function(durationMs) {
            const store = __geomine.handles.analysisLinkStore
            const sectionStore = __geomine.handles.sectionStore
            const net = __p6Net
            const callsStart = net.calls.length
            __p6Perf.rendered.length = 0
            __p6Perf.frames.length = 0
            const result = { inputLatency: [], cursorLatency: [], releaseLatency: [], releaseTimes: [], releaseTimeout: 0, burstCount: 0 }
            let rafRunning = true
            const frameLoop = ts => {
                if (!rafRunning) return
                __p6Perf.frames.push(ts)
                requestAnimationFrame(frameLoop)
            }
            requestAnimationFrame(frameLoop)
            const start = performance.now()
            let d = 0
            while (performance.now() - start < durationMs) {
                const burstStart = performance.now()
                const remaining = durationMs - (burstStart - start)
                const burstLen = Math.max(600, Math.min(4500, remaining))
                while (performance.now() - burstStart < burstLen) {
                    d += 0.3
                    const a = { x: 37421672.485, y: 4300144.085 + d }
                    const b = { x: 37434472.485, y: 4300144.085 + d }
                    const t0 = performance.now()
                    store.dragLine(a, b, 'drag', 'drag')
                    await Promise.resolve()
                    result.inputLatency.push(performance.now() - t0)
                    await new Promise(r => setTimeout(r, 24))
                }
                const finalD = d
                const a = { x: 37421672.485, y: 4300144.085 + finalD }
                const b = { x: 37434472.485, y: 4300144.085 + finalD }
                const tRel = performance.now()
                result.releaseTimes.push(tRel)
                store.dragLine(a, b, 'end', 'drag')
                let converged = false
                while (performance.now() - tRel < 4000) {
                    const s = store.sessionState
                    const sec = __geomine.section.info()
                    if (s.appliedRing && Math.abs(s.appliedRing.d - finalD) < 1e-3
                        && s.appliedCorridor && Math.abs(s.appliedCorridor.d - finalD) < 1e-3 && !sec.loading) {
                        converged = true
                        break
                    }
                    await new Promise(r => setTimeout(r, 10))
                }
                result.releaseLatency.push(performance.now() - tRel)
                if (!converged) result.releaseTimeout += 1
                for (let k = 0; k < 6; k += 1) {
                    const sPos = 1200 + ((result.burstCount * 6 + k) * 977) % 10000
                    const tc = performance.now()
                    store.seek(sPos, 'ui')
                    await Promise.resolve()
                    result.cursorLatency.push(performance.now() - tc)
                    await new Promise(r => setTimeout(r, 14))
                }
                result.burstCount += 1
                if (performance.now() - start >= durationMs) break
            }
            rafRunning = false
            await new Promise(r => setTimeout(r, 60))
            const frames = __p6Perf.frames.slice()
            const frameIntervals = []
            for (let i = 1; i < frames.length; i += 1) frameIntervals.push(frames[i] - frames[i - 1])
            const rendered = __p6Perf.rendered.slice()
            const ringCalls = net.calls.slice(callsStart).filter(c => c.kind === 'ring')
            const renderLatency = []
            for (const c of ringCalls) {
                if (!(c.fulfilledAt > 0)) continue
                const t = rendered.find(r => r >= c.fulfilledAt)
                if (t != null) renderLatency.push(t - c.fulfilledAt)
            }
            const calls = net.calls.slice(callsStart).map(c => ({
                kind: c.kind, startedAt: c.startedAt, finishedAt: c.finishedAt, fulfilledAt: c.fulfilledAt,
                status: c.status, aborted: c.aborted, failed: c.failed, body: c.body,
            }))
            return {
                ...result, frameIntervals, renderLatency, calls,
                maxActiveRings: net.maxActiveRings, maxActiveCorridors: net.maxActiveCorridors,
                trendPoints: store.sessionState.trendPointCount, cacheStats: store.sessionState.cacheStats,
                applied: store.sessionState.applied, target: store.sessionState.target,
            }
        }`)

        const runPerf = async (ms) => {
            await resetToGolden()
            await evaluate(`__p6Net.maxActiveRings = 0; __p6Net.maxActiveCorridors = 0; __p6Net.delayMs = 0`)
            await sleep(220)
            return evaluateAwaitJson(`window.__p6RunPerfRound(${ms})`)
        }
        // 热身（不计入分位）
        await runPerf(1500)
        const perfRounds = []
        const allInput = []
        const allCursor = []
        const allRelease = []
        const allFrame = []
        const allRender = []
        const requestLog = []
        let maxTrendPoints = 0
        let maxCacheEntries = 0
        let maxCacheBytes = 0
        let maxActiveRingsAll = 0
        let maxActiveCorridorsAll = 0
        let maxContinuousPerSecond = 0
        let maxAllPerSecond = 0
        for (let roundIndex = 0; roundIndex < PERF_ROUNDS; roundIndex += 1) {
            const perfRound = await runPerf(PERF_SECONDS * 1000)
            const ringCalls = perfRound.calls.filter(c => c.kind === 'ring')
            const starts = ringCalls.map(c => c.startedAt).sort((a, b) => a - b)
            const releaseTimes = perfRound.releaseTimes || []
            const continuousStarts = starts.filter(t => !releaseTimes.some(rel => t >= rel - 5 && t <= rel + 90))
            const maxWindow = list => {
                let best = 0
                for (const t of list) {
                    const count = list.filter(other => other >= t && other < t + 1000).length
                    if (count > best) best = count
                }
                return best
            }
            const roundContinuousMax = maxWindow(continuousStarts)
            const roundAllMax = maxWindow(starts)
            maxContinuousPerSecond = Math.max(maxContinuousPerSecond, roundContinuousMax)
            maxAllPerSecond = Math.max(maxAllPerSecond, roundAllMax)
            maxActiveRingsAll = Math.max(maxActiveRingsAll, perfRound.maxActiveRings)
            maxActiveCorridorsAll = Math.max(maxActiveCorridorsAll, perfRound.maxActiveCorridors)
            maxTrendPoints = Math.max(maxTrendPoints, perfRound.trendPoints)
            maxCacheEntries = Math.max(maxCacheEntries, perfRound.cacheStats?.entries ?? 0)
            maxCacheBytes = Math.max(maxCacheBytes, perfRound.cacheStats?.bytes ?? 0)
            for (const call of perfRound.calls) {
                requestLog.push({
                    round: roundIndex + 1, kind: call.kind,
                    d: call.body ? round(call.body.b.y - GOLDEN.b.y, 4) : null,
                    modelVersionId: call.body?.modelVersionId ?? null,
                    status: call.status, aborted: Boolean(call.aborted), failed: Boolean(call.failed),
                    startedAt: round(call.startedAt, 1), durationMs: round(call.finishedAt - call.startedAt, 1),
                    fulfilledAt: call.fulfilledAt ? round(call.fulfilledAt, 1) : null,
                })
            }
            allInput.push(...perfRound.inputLatency)
            allCursor.push(...perfRound.cursorLatency)
            allRelease.push(...perfRound.releaseLatency)
            allFrame.push(...perfRound.frameIntervals)
            allRender.push(...perfRound.renderLatency)
            perfRounds.push({
                round: roundIndex + 1, durationSeconds: PERF_SECONDS,
                inputSamples: perfRound.inputLatency.length, cursorSamples: perfRound.cursorLatency.length,
                releaseSamples: perfRound.releaseLatency.length, releaseTimeout: perfRound.releaseTimeout,
                bursts: perfRound.burstCount, groups: ringCalls.length, corridors: perfRound.calls.filter(c => c.kind === 'corridor').length,
                frameSamples: perfRound.frameIntervals.length,
                inputP95: pct(perfRound.inputLatency, 95), cursorP95: pct(perfRound.cursorLatency, 95),
                frameP95: pct(perfRound.frameIntervals, 95), renderP95: pct(perfRound.renderLatency, 95),
                releaseP95: pct(perfRound.releaseLatency, 95),
                continuousGroupsPerSecond: roundContinuousMax, allGroupsPerSecond: roundAllMax,
                maxActiveRings: perfRound.maxActiveRings, maxActiveCorridors: perfRound.maxActiveCorridors,
                trendPoints: perfRound.trendPoints,
                cache: perfRound.cacheStats,
                finalAppliedD: perfRound.applied?.position ?? null,
                finalTargetD: perfRound.target?.position ?? null,
            })
        }
        const aggregate = {
            rounds: perfRounds,
            thresholds: {
                inputToTargetP95Ms: 50, inputToCursorP95Ms: 50, frameIntervalP95Ms: 33,
                responseToChartP95Ms: 100, releaseToFinalP95Ms: 800,
                continuousGroupsPerSecond: 7, trendPoints: 256, cacheEntries: 8, cacheBytes: 32 * 1024 * 1024,
            },
            overall: {
                inputP95: pct(allInput, 95), inputP50: pct(allInput, 50), inputMax: pct(allInput, 100),
                cursorP95: pct(allCursor, 95), cursorP50: pct(allCursor, 50),
                frameP95: pct(allFrame, 95), frameP50: pct(allFrame, 50), frameMax: pct(allFrame, 100),
                renderP95: pct(allRender, 95), renderP50: pct(allRender, 50),
                releaseP95: pct(allRelease, 95), releaseP50: pct(allRelease, 50), releaseMax: pct(allRelease, 100),
                samples: { input: allInput.length, cursor: allCursor.length, frame: allFrame.length, render: allRender.length, release: allRelease.length },
                maxContinuousGroupsPerSecond: maxContinuousPerSecond,
                maxAllGroupsPerSecond: maxAllPerSecond,
                maxActiveRings: maxActiveRingsAll, maxActiveCorridors: maxActiveCorridorsAll,
                maxTrendPoints, maxCacheEntries, maxCacheBytes,
                method: '松手延迟在每个 ~4.5s 连续拖动段结束时采样并轮询至双路 appliedRing/appliedCorridor 与目标 d 一致；响应→图表绘制用 ring fetch resolve 到下一个 ECharts rendered 事件（含游标局部 markLine 更新）；帧间隔取 rAF 相邻时间差。',
            },
        }
        evidence.performance = aggregate
        writeFileSync(path.join(OUT_DIR, 'p6cd-requests.json'), JSON.stringify(requestLog, null, 1))
        const o = aggregate.overall
        check(`性能：输入→三维目标 p95 ≤ 50 ms（${PERF_ROUNDS}×${PERF_SECONDS}s）`, o.inputP95 <= 50, `p95=${o.inputP95} ms p50=${o.inputP50} ms n=${o.samples.input}`)
        check('性能：输入→三维游标 p95 ≤ 50 ms', o.cursorP95 <= 50, `p95=${o.cursorP95} ms p50=${o.cursorP50} ms n=${o.samples.cursor}`)
        check('性能：帧间隔 p95 ≤ 33 ms', o.frameP95 <= 33, `p95=${o.frameP95} ms p50=${o.frameP50} ms max=${o.frameMax} n=${o.samples.frame}`)
        check('性能：响应→图表绘制 p95 ≤ 100 ms', o.renderP95 <= 100, `p95=${o.renderP95} ms p50=${o.renderP50} ms n=${o.samples.render}`)
        check('性能：松手→最终双路完成 p95 ≤ 800 ms（且无超时）',
            o.releaseP95 <= 800 && perfRounds.every(r => r.releaseTimeout === 0),
            `p95=${o.releaseP95} ms p50=${o.releaseP50} ms max=${o.releaseMax} n=${o.samples.release}`)
        check('性能：连续请求 ≤7 组/秒、单组在途、趋势≤256点、环缓存≤8组/32MiB',
            o.maxContinuousGroupsPerSecond <= 7 && o.maxActiveRings <= 1 && o.maxActiveCorridors <= 1
            && o.maxTrendPoints <= 256 && o.maxCacheEntries <= 8 && o.maxCacheBytes <= 32 * 1024 * 1024,
            JSON.stringify({ continuousMax: o.maxContinuousGroupsPerSecond, allMax: o.maxAllGroupsPerSecond, active: [o.maxActiveRings, o.maxActiveCorridors], trend: o.maxTrendPoints, cacheEntries: o.maxCacheEntries, cacheBytes: o.maxCacheBytes }))
    } else {
        console.log('[SKIP] 性能分位（P6_PERF_SKIP=1）')
    }

    // ---------- 20) 1280×800 布局与关键帧 ----------
    await setViewport(1280, 800)
    await send('Page.navigate', { url: `${BASE}/workspace/7?version=7&mode=section&remote=1` })
    const bridge1280 = await waitBridge()
    const section1280 = await poll(`(() => {
        const root = document.querySelector('.section-profile')
        if (!root) return 0
        const sec = __geomine.section.info()
        const canvas = document.querySelector('.profile-chart canvas')
        return (sec.enabled && sec.objectCount === 8 && sec.ringCount === 27 && sec.corridor?.holeCount === 16
            && sec.pairedSnapshotKey && !sec.loading && canvas && canvas.width > 100 && canvas.height > 40) ? 1 : 0
    })()`, { timeout: 60000 })
    const layout1280 = await evaluateJson(MEASURE_LAYOUT)
    evidence.layout['1280'] = layout1280
    check('1280×800 工作台与剖面就绪、无横向溢出', bridge1280 === 1 && section1280 === 1 && !layout1280.overflowX)
    check('1280 底栏约 216 px（方案 A：210–220 px）、三维可视高度 ≥300 px、只保留 2D 剖面 + 薄厚度条',
        layout1280.dock && layout1280.dock.h >= 210 && layout1280.dock.h <= 220
        && layout1280.scene && layout1280.scene.h >= 300
        && layout1280.profileHasBothAxes && layout1280.bottomHasProfileAndThickness && !layout1280.bottomHasTrend
        && layout1280.readout && near(layout1280.readout.bottom, layout1280.dock.bottom, 10),
        JSON.stringify({ dock: layout1280.dock?.h, scene: layout1280.scene?.h, readoutH: layout1280.readout?.h, bottomHasTrend: layout1280.bottomHasTrend }))
    check('1280 主图占满宽度 ≥650 px、厚度条约 60 px、画布有实际尺寸',
        layout1280.chartCanvas && layout1280.chartCanvas.w >= 650 && layout1280.chartCanvas.h > 60
        && layout1280.thicknessPanel && layout1280.thicknessPanel.h >= 56 && layout1280.thicknessPanel.h <= 72
        && layout1280.thicknessCanvas && layout1280.thicknessCanvas.w >= 650
        && layout1280.chart.w >= layout1280.dock.w * 0.85
        && layout1280.thickness.w >= layout1280.chart.w * 0.9,
        JSON.stringify({ chartCanvas: layout1280.chartCanvas, thicknessPanelH: layout1280.thicknessPanel?.h, thicknessCanvas: layout1280.thicknessCanvas, chartW: layout1280.chart?.w }))
    check('1280 初始不显示浮动卡片',
        !layout1280.trend && !layout1280.trendTag && !layout1280.bottomHasTrend,
        JSON.stringify({ trend: Boolean(layout1280.trend), tag: Boolean(layout1280.trendTag) }))
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${S_PROBE}, 'remote')`)
    await setSweepAndWait(200)
    await sleep(300)
    const layout1280Card = await evaluateJson(MEASURE_LAYOUT)
    evidence.layout['1280-card'] = layout1280Card
    check('1280 浮动卡片自动出现：约 300×180 px、锚在 3D 视口右上角、不遮右栏与底栏主图',
        Boolean(layout1280Card.trend) && near(layout1280Card.trend.w, 300, 4) && near(layout1280Card.trend.h, 180, 4)
        && layout1280Card.trendInScene && !layout1280Card.trendInDock && layout1280Card.cardInScene
        && !layout1280Card.cardOverlapsRightPanel && !layout1280Card.cardOverlapsDock && !layout1280Card.cardOverlapsChart
        && layout1280Card.trendLayerPointerEvents === 'none'
        && layout1280Card.trendCanvas && layout1280Card.trendCanvas.w > 150 && layout1280Card.trendCanvas.h > 70
        && layout1280Card.currentText.includes('d +200 m') && layout1280Card.currentText.includes('43,349.00 m²')
        && layout1280Card.targetAppliedText.includes('目标 +200') && layout1280Card.targetAppliedText.includes('已算 +200'),
        JSON.stringify({ card: layout1280Card.trend, canvas: layout1280Card.trendCanvas, overlaps: [layout1280Card.cardOverlapsRightPanel, layout1280Card.cardOverlapsDock, layout1280Card.cardOverlapsChart], current: layout1280Card.currentText }))
    const readout1280 = await evaluateJson('__geomine.link.readout()')
    check('1280 同屏读数（L06 / s=6400 / d=+200 / 厚 3.258 m）',
        readout1280.layerCode === 'L06' && near(readout1280.thicknessM, 3.258, 0.002)
        && near(readout1280.appliedD, 200, 1e-3) && near(readout1280.layerNetAreaM2, 43349, 1),
        JSON.stringify({ thick: round(readout1280.thicknessM, 4), l06: round(readout1280.layerNetAreaM2, 1), holes: readout1280.holeCount }))
    evidence.screenshots.push(await screenshot('1280-l06-s6400-d200'))

    // ---------- 20b) 切统计：暂停/释放分析会话，无后台推进 ----------
    await evaluate(INSTALL_FETCH)
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 3000, step: 100 }); __geomine.handles.animationStore.sweep.current = 0`)
    await evaluate(`__geomine.link.play('remote')`)
    await poll(`__geomine.animation.sweep().steps >= 1 && __geomine.animation.sweep().playing ? 1 : 0`, { timeout: 6000 })
    const statsClicked = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('统计'))
        b?.click()
        return Boolean(b)
    })()`)
    await sleep(450)
    const statsSwitch = await evaluateJson(`(() => ({
        sec: __geomine.section.info(),
        playing: __geomine.animation.sweep().playing,
        sweepCurrent: __geomine.animation.sweep().current,
        rendering: __geomine.info().rendering,
        statsPanel: Boolean(document.querySelector('[data-testid="statistics-panel"]')),
        sceneDisplay: getComputedStyle(document.querySelector('.scene')).display,
        card: Boolean(document.querySelector('.sweep-trend')),
        cardState: __geomine.link.card(),
        calls: __p6Net.calls.length,
    }))()`)
    await sleep(900)
    const statsAfter = await evaluateJson(`(() => ({
        playing: __geomine.animation.sweep().playing,
        sweepCurrent: __geomine.animation.sweep().current,
        rendering: __geomine.info().rendering,
        calls: __p6Net.calls.length,
    }))()`)
    // 返回分析模块：保留原位置且不自动续播
    const backToAnalysis = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('分析'))
        b?.click()
        return Boolean(b)
    })()`)
    await sleep(450)
    const resumed = await evaluateJson(`(() => ({
        section: Boolean(document.querySelector('.section-profile')),
        sec: __geomine.section.info(),
        playing: __geomine.animation.sweep().playing,
        sweepCurrent: __geomine.animation.sweep().current,
        rendering: __geomine.info().rendering,
        card: Boolean(document.querySelector('.sweep-trend')),
        cardState: __geomine.link.card(),
        calls: __p6Net.calls.length,
    }))()`)
    evidence.scheduling.statsSwitch = { statsSwitch, statsAfter, resumed }
    check('切统计：暂停播放、隐藏并暂停场景渲染，无后台推进（位置不变/无新请求）',
        statsClicked === true && statsSwitch.statsPanel === true
        && statsSwitch.playing === false && statsAfter.playing === false
        && statsSwitch.rendering === false && statsAfter.rendering === false
        && statsSwitch.sceneDisplay === 'none'
        && statsAfter.sweepCurrent === statsSwitch.sweepCurrent
        && statsAfter.calls === statsSwitch.calls,
        JSON.stringify({ playing: `${statsSwitch.playing}->${statsAfter.playing}`, rendering: `${statsSwitch.rendering}->${statsAfter.rendering}`, current: `${round(statsSwitch.sweepCurrent, 2)}->${round(statsAfter.sweepCurrent, 2)}`, calls: `${statsSwitch.calls}->${statsAfter.calls}` }))
    check('切回分析模块：同屏结果保留位置且不自动续播',
        backToAnalysis === true && resumed.section === true && resumed.sec.enabled === true
        && resumed.playing === false && resumed.sweepCurrent === statsSwitch.sweepCurrent
        && resumed.calls === statsSwitch.calls && resumed.rendering === true
        && statsSwitch.card === false && resumed.card === true
        && resumed.cardState.collapsed === statsSwitch.cardState.collapsed
        && resumed.cardState.pinned === statsSwitch.cardState.pinned,
        JSON.stringify({ section: resumed.section, playing: resumed.playing, current: round(resumed.sweepCurrent, 2), enabled: resumed.sec.enabled, card: `${statsSwitch.card}->${resumed.card}`, cardState: resumed.cardState, calls: `${statsSwitch.calls}->${resumed.calls}` }))

    // ---------- 21) 控制台异常检查 ----------
    const runtimeErrors = consoleLogs.filter(line => line.startsWith('EX:') || /Uncaught|TypeError|ReferenceError|RangeError/.test(line))
    check('全程无未捕获异常 / 运行时控制台错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 4).join(' | '))



} catch (error) {
    console.error('验收脚本异常：', error)
    exitCode = 2
    evidence.error = String(error?.stack || error)
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
    evidence.finishedAt = new Date().toISOString()
    evidence.console = consoleLogs.slice(-80)
    const failed = checks.filter(item => !item.ok)
    evidence.checks = checks
    writeFileSync(path.join(OUT_DIR, 'p6cd-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    if (failed.length) console.log(failed.map(item => ` - ${item.name}`).join('\n'))
    if (exitCode === 0 && failed.length) exitCode = 1
    process.exitCode = exitCode
}

