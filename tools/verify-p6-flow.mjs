/**
 * P6g 交付门槛：§3 连续操作流程自动化步骤清单（1920×1080 / 1280×800）。
 *
 * 同一次分析会话内不离开模态完成：
 *   拖动整线 → 播放扫掠 → 暂停 → 换工具（虚拟钻孔）并返回勘探线 → 切统计 → 返回分析，
 * 每步断言三维/主图/厚度条/趋势卡片/读数/工具状态同时可见、无后台推进、无横向溢出。
 *
 * 前置：Java 18080（project 7 / version 7）+ 交付前端 5185（--mode java）运行中。
 * 运行：node tools/verify-p6-flow.mjs
 * 证据：docs/v2-p6-redesign/final/continuous-flow.json + docs/v2-p6-redesign/final/flow/*.png
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P6G_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6G_CDP_PORT || 9389)
const BASE = process.env.P6G_BASE || 'http://localhost:5185'
const JAVA = process.env.P6G_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P6G_PROJECT_ID || '7'
const VERSION_ID = process.env.P6G_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign', 'final')
const SHOT_DIR = path.join(OUT_DIR, 'flow')
const GOLDEN = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    corridorHalfWidthM: 300,
    sProbe: 6400,
}

mkdirSync(SHOT_DIR, { recursive: true })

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
        modelVersionId: VERSION_ID,
        a: { x: GOLDEN.a.x, y: GOLDEN.a.y + d },
        b: { x: GOLDEN.b.x, y: GOLDEN.b.y + d },
        corridorHalfWidthM: GOLDEN.corridorHalfWidthM,
        useResourceBoreholes: true,
    }
    const [section, corridor] = await Promise.all([
        javaPost(`/projects/${PROJECT_ID}/analysis/section`, body),
        javaPost(`/projects/${PROJECT_ID}/analysis/section-boreholes`, body),
    ])
    const l06 = section.objects.find(obj => obj.objectCode === 'L06')
    const exterior = l06.rings.filter(ring => ring.role === 'EXTERIOR')
    const crossings = exterior.flatMap(ring => ringCrossings(ring, GOLDEN.sProbe)).sort((a, b) => a - b)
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
const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`,
    '--window-size=1920,1080', '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const consoleLogs = []
const network = { requests: [], websockets: [] }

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
async function poll(expression, { timeout = 40000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航/重载期间执行上下文短暂销毁 */ }
        await sleep(interval)
    }
    return null
}
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}
async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    if (!shot?.data) throw new Error(`截图失败: ${name}`)
    const file = path.join(SHOT_DIR, `${name}.png`)
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
    return `docs/v2-p6-redesign/final/flow/${name}.png`
}
async function waitBridge(timeout = 45000) {
    return poll(`typeof window.__geomine === 'object' && typeof __geomine.link === 'object' ? 1 : 0`, { timeout })
}
async function waitStrata(timeout = 120000) {
    return poll(`__geomine.info().models.filter(m => m.type === 'stratum').length >= 8 ? 1 : 0`, { timeout })
}

// 记录流程期间全部 Java 请求（序号、路径、方法、耗时、状态）与旧业务路径审计
const INSTALL_NET = `(() => {
    if (window.__p6FlowOrigFetch) return true
    window.__p6FlowOrigFetch = window.fetch.bind(window)
    window.__p6FlowNet = { seq: 0, calls: [] }
    window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const method = (init && init.method) || (input && input.method) || 'GET'
        const call = {
            seq: window.__p6FlowNet.seq += 1, url, method,
            startedAt: performance.now(), finishedAt: 0, durationMs: null, status: null, error: null,
        }
        window.__p6FlowNet.calls.push(call)
        try {
            const res = await window.__p6FlowOrigFetch(input, init)
            call.status = res.status
            return res
        } catch (err) {
            call.error = String(err && err.message || err)
            throw err
        } finally {
            call.finishedAt = performance.now()
            call.durationMs = Math.round((call.finishedAt - call.startedAt) * 10) / 10
        }
    }
    return true
})()`

async function flowCalls(since = 0) {
    return evaluateJson(`window.__p6FlowNet.calls.slice(${since})`)
}
async function sectionCalls(since = 0) {
    const calls = await flowCalls(since)
    return calls.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
}

const SNAPSHOT = `(() => {
    const q = selector => {
        const el = document.querySelector(selector)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }
    }
    const txt = selector => document.querySelector(selector)?.textContent?.trim() || ''
    const canvasOf = selector => {
        const c = document.querySelector(selector + ' canvas')
        return c ? { w: c.width, h: c.height } : null
    }
    const section = __geomine.section.info()
    const state = __geomine.link.state()
    const trend = __geomine.link.trend()
    const readout = __geomine.link.readout()
    const card = __geomine.link.card()
    const sceneEl = document.querySelector('.scene')
    const statsEl = document.querySelector('[data-testid="statistics-panel"]')
    const trendEl = document.querySelector('.sweep-trend')
    return {
        viewport: { w: innerWidth, h: innerHeight },
        overflowX: document.documentElement.scrollWidth > innerWidth,
        activeModule: document.querySelector('.module-rail button.on')?.textContent?.trim() || '',
        activeTask: document.querySelector('.task-item.on')?.getAttribute('data-tool') || '',
        tools: __geomine.analysisTools(),
        rendering: __geomine.info().rendering,
        sceneDisplay: sceneEl ? getComputedStyle(sceneEl).display : null,
        statsPanel: Boolean(statsEl),
        rects: {
            scene: q('.scene'), dock: q('.results'), profile: q('.profile-chart'),
            thickness: q('.thickness-chart'), trend: q('.sweep-trend'), readout: q('.profile-readout'),
            virtual: q('[data-testid="virtual-borehole-panel"]'), stats: q('[data-testid="statistics-panel"]'),
        },
        canvases: {
            scene: canvasOf('.scene'), profile: canvasOf('.profile-chart'),
            thickness: canvasOf('.thickness-chart'), trend: canvasOf('.sweep-trend-chart'),
        },
        section: {
            enabled: section.enabled, loading: section.loading, pending: Boolean(section.loading),
            objectCount: section.objectCount, ringCount: section.ringCount,
            corridor: section.corridor ? { holeCount: section.corridor.holeCount, segmentCount: section.corridor.segmentCount } : null,
            line: section.line, resultLine: section.resultLine, corridorLine: section.corridorLine,
            pairedSnapshotKey: section.pairedSnapshotKey ? 'paired' : '',
            requestInfo: section.requestInfo,
        },
        link: {
            sessionEpoch: state.sessionEpoch, tool: state.tool, target: state.target,
            applied: state.applied, appliedRing: state.appliedRing, appliedCorridor: state.appliedCorridor,
            cursorS: state.cursorS, pinnedCode: state.pinnedCode, selectedLayerCode: state.selectedLayerCode,
            trendPointCount: state.trendPointCount, trendMetric: state.trendMetric,
            trendCard: state.trendCard, playing: state.playing, sweep: state.sweep, stale: state.stale,
        },
        readout, card,
        trend: { points: trend.points, summary: trend.summary, series: { metric: trend.series?.metric, layerCode: trend.series?.layerCode, unit: trend.series?.unit } },
        sweep: __geomine.animation.sweep(),
        readoutDom: {
            layer: txt('[data-testid="profile-readout-layer"]'), s: txt('[data-testid="profile-readout-s"]'),
            thickness: txt('[data-testid="profile-readout-thickness"]'),
            topBottom: txt('[data-testid="profile-readout-top-bottom"]'),
            applied: txt('[data-testid="profile-readout-applied-d"]'), target: txt('[data-testid="profile-readout-target-d"]'),
            status: txt('[data-testid="readout-status"]'),
        },
        trendDom: {
            current: txt('[data-testid="trend-current-value"]'), targetApplied: txt('[data-testid="trend-target-applied"]'),
            pointCount: txt('[data-testid="trend-point-count"]'),
            dataset: trendEl ? { ...trendEl.dataset } : null,
        },
    }
})()`

const evidence = {
    startedAt: new Date().toISOString(),
    base: BASE, java: JAVA, projectId: PROJECT_ID, versionId: VERSION_ID,
    golden: GOLDEN,
    javaExpected: {},
    steps: [],
    checks: [],
    screenshots: [],
    requests: [],
}
const flowSteps = evidence.steps
function recordStep(step, phase, snapshot, extra = {}) {
    flowSteps.push({ step, phase, at: new Date().toISOString(), ...extra, state: snapshot })
}

async function dragLineTo(d, phase = 'end') {
    const a = { x: GOLDEN.a.x, y: GOLDEN.a.y + d }
    const b = { x: GOLDEN.b.x, y: GOLDEN.b.y + d }
    await evaluate(`__geomine.link.dragLine(${JSON.stringify(a)}, ${JSON.stringify(b)}, ${JSON.stringify(phase)}, 'ui')`)
}
async function waitApplied(d, timeout = 20000) {
    return poll(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        if (sec.loading || sec.stale) return 0
        if (!st.applied || Math.abs(st.applied.position - ${d}) > 1e-3) return 0
        if (!st.appliedRing || Math.abs(st.appliedRing.d - ${d}) > 1e-3) return 0
        if (!st.appliedCorridor || Math.abs(st.appliedCorridor.d - ${d}) > 1e-3) return 0
        if (!sec.pairedSnapshotKey || sec.corridorSnapshotKey !== sec.pairedSnapshotKey) return 0
        return 1
    })()`, { timeout, interval: 100 })
}
async function waitPausedAndSettled(timeout = 20000) {
    return poll(`(() => {
        const sec = __geomine.section.info()
        const st = __geomine.link.state()
        if (sec.loading || st.playing) return 0
        if (!st.applied || !st.target || Math.abs(st.applied.position - st.target.position) > 1e-3) return 0
        return 1
    })()`, { timeout, interval: 120 })
}

let exitCode = 0
try {
    // ---------- 0) Java 独立复算 ----------
    await javaLogin()
    for (const d of [0, 200, 400, 600]) evidence.javaExpected[d] = await javaExpected(d)
    check('Java 独立复算 d=0 厚 3.174 m / L06 42698 m² / 全宽 2262880.188 m²',
        near(evidence.javaExpected[0].thicknessM, 3.174, 0.001)
        && near(evidence.javaExpected[0].l06NetAreaM2, 42698, 1)
        && near(evidence.javaExpected[0].fullNetAreaM2, 2262880.188, 1))
    check('Java 独立复算 d=+200/+400 厚 3.258/3.340 m、L06 43349/43927 m²、走廊 2/32',
        near(evidence.javaExpected[200].thicknessM, 3.258, 0.001)
        && near(evidence.javaExpected[400].thicknessM, 3.340, 0.001)
        && near(evidence.javaExpected[200].l06NetAreaM2, 43349, 1)
        && near(evidence.javaExpected[400].l06NetAreaM2, 43927, 1)
        && evidence.javaExpected[200].holeCount === 2 && evidence.javaExpected[200].segmentCount === 32
        && evidence.javaExpected[400].holeCount === 2 && evidence.javaExpected[400].segmentCount === 32)
    check('Java 独立复算 d=+600（1280 流程用）L06 44463 m²、走廊 12/176',
        near(evidence.javaExpected[600].l06NetAreaM2, 44463, 1)
        && evidence.javaExpected[600].holeCount === 12 && evidence.javaExpected[600].segmentCount === 176
        && near(evidence.javaExpected[600].fullNetAreaM2, 2342475.303, 1))

    // ---------- 1) 打开工作台 + 勘探线剖面 ----------
    await sleep(1200)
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
            network.requests.push({ url: message.params.request.url, method: message.params.request.method })
        }
        if (message.method === 'Network.webSocketCreated') {
            network.websockets.push(message.params.url)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=section&remote=1` })
    const bridgeReady = await waitBridge()
    const strataReady = await waitStrata()
    const sectionReady = await poll(`(() => {
        const info = __geomine.section.info()
        if (!info.enabled || info.objectCount !== 8 || info.ringCount !== 27) return 0
        if (!info.corridor || info.corridor.holeCount !== 16 || info.corridor.segmentCount !== 305) return 0
        if (!info.pairedSnapshotKey || info.stale || info.loading) return 0
        const c = document.querySelector('.profile-chart canvas')
        return c && c.width > 100 && c.height > 60 ? 1 : 0
    })()`, { timeout: 90000 })
    check('1920 工作台/8 地层/勘探线双路就绪（8/27 环、16/305 走廊、成对快照）',
        bridgeReady === 1 && strataReady === 1 && sectionReady === 1)
    await evaluate(INSTALL_NET)
    await evaluate(`__geomine.link.pin('L06', 'remote')`)
    await evaluate(`__geomine.link.seek(${GOLDEN.sProbe}, 'remote')`)
    await sleep(350)

    let snap = await evaluateJson(SNAPSHOT)
    recordStep('1920-init', 'setup', snap, { action: '进入工作台并打开勘探线、锁定 L06 / s=6400' })
    check('1920 初始：三维 + 剖面/厚度/读数可见、趋势卡片初始隐藏、无横向溢出',
        snap.canvases.scene && snap.canvases.scene.w > 300
        && snap.canvases.profile && snap.canvases.profile.w > 800 && snap.canvases.profile.h > 60
        && snap.canvases.thickness && snap.canvases.thickness.w > 800
        && snap.rects.scene && snap.rects.scene.h >= 300
        && !snap.overflowX && snap.activeTask === 'section' && snap.tools.section === true
        && near(snap.readout.thicknessM, 3.174, 0.002)
        && near(snap.readout.layerNetAreaM2, 42698, 1)
        && snap.readoutDom.thickness.includes('3.174') && snap.readoutDom.s.includes('6400.00')
        && snap.card.visible === false,
        JSON.stringify({ scene: snap.canvases.scene, profile: snap.canvases.profile, thick: round(snap.readout.thicknessM, 4), l06: round(snap.readout.layerNetAreaM2, 1), card: snap.card.visible, overflowX: snap.overflowX }))

    // ---------- 2) 1920：拖动整线到 +200 ----------
    let callMark = await evaluate('window.__p6FlowNet.calls.length')
    await dragLineTo(200, 'end')
    const applied200 = await waitApplied(200)
    await sleep(350)
    snap = await evaluateJson(SNAPSHOT)
    const callsDrag1920 = await sectionCalls(callMark)
    recordStep('1920-drag-d200', 'drag', snap, { action: '拖动整条 A—B 线北移 +200 m', calls: callsDrag1920 })
    check('1920 拖动整线 +200 m：真实双 POST、三维/两轴/读数/工具状态同屏更新',
        applied200 === 1 && callsDrag1920.filter(c => /\/analysis\/section(?:\?|$)/.test(c.url)).length >= 1
        && callsDrag1920.filter(c => /section-boreholes/.test(c.url)).length >= 1
        && near(snap.readout.appliedD, 200, 1e-3) && near(snap.readout.targetD, 200, 1e-3)
        && near(snap.readout.thicknessM, 3.258, 0.002)
        && near(snap.readout.layerNetAreaM2, 43349, 1)
        && snap.readout.holeCount === 2 && snap.readout.segmentCount === 32
        && snap.readoutDom.thickness.includes('3.258') && snap.readoutDom.applied.trim() === '+200 m'
        && snap.rects.trend && snap.rects.trend.w >= 290
        && snap.canvases.trend && snap.canvases.trend.w > 150
        && snap.card.visible === true && !snap.card.collapsed
        && snap.trendDom.current.includes('d +200 m') && snap.trendDom.current.includes('43,349.00 m²')
        && snap.canvases.scene && snap.canvases.profile && snap.canvases.thickness
        && snap.activeTask === 'section' && snap.tools.section === true
        && !snap.overflowX,
        JSON.stringify({ applied: snap.readout.appliedD, thick: round(snap.readout.thicknessM, 4), l06: round(snap.readout.layerNetAreaM2, 1), holes: snap.readout.holeCount, segments: snap.readout.segmentCount, card: snap.trendDom.current, cardRect: snap.rects.trend, overflowX: snap.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-01-drag-d200'))

    // 固定趋势卡片（真实点击固定按钮），后续换工具/切统计回来仍保持同屏可见
    const pinClicked = await evaluate(`(() => {
        const btn = document.querySelector('[data-testid="trend-card-pin"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    await sleep(180)
    const snapPinned = await evaluateJson(SNAPSHOT)
    recordStep('1920-pin-card', 'pin-card', snapPinned, { action: '点击固定按钮让扫掠趋势卡片常显' })
    check('1920 固定趋势卡片：data-pinned=1 / store pinned=true',
        pinClicked === true && snapPinned.card.pinned === true && snapPinned.card.visible === true,
        JSON.stringify({ pinClicked, card: snapPinned.card }))

    // ---------- 3) 1920：播放扫掠（真实点击按钮） ----------
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 600, step: 100 })`)
    await evaluate(`__geomine.handles.animationStore.sweep.current = 0`)
    await sleep(120)
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const playClicked = await evaluate(`(() => {
        const btn = document.querySelector('[data-testid="section-sweep-play"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const playingReached = await poll(`(() => {
        const sw = __geomine.animation.sweep()
        return sw.playing && sw.steps >= 1 ? 1 : 0
    })()`, { timeout: 8000 })
    await sleep(250)
    const snapPlaying = await evaluateJson(SNAPSHOT)
    const callsPlay = await sectionCalls(callMark)
    recordStep('1920-play', 'play', snapPlaying, { action: '真实点击“播放扫掠”按钮', calls: callsPlay })
    check('1920 播放扫掠：按钮启动播放、游标/目标推进、趋势与读数随实点变化、卡片可见',
        playClicked === true && playingReached === 1
        && snapPlaying.sweep.playing === true && snapPlaying.link.playing === true
        && snapPlaying.sweep.steps >= 1
        && callsPlay.length >= 1
        && snapPlaying.canvases.scene && snapPlaying.canvases.profile && snapPlaying.canvases.thickness
        && snapPlaying.card.visible === true
        && snapPlaying.trend.points.length >= 1
        && snapPlaying.activeTask === 'section' && !snapPlaying.overflowX,
        JSON.stringify({ playing: snapPlaying.sweep.playing, steps: snapPlaying.sweep.steps, current: round(snapPlaying.sweep.current, 1), target: snapPlaying.link.target, applied: snapPlaying.link.applied?.position, points: snapPlaying.trend.points.map(p => round(p.d, 1)), calls: callsPlay.length }))
    evidence.screenshots.push(await screenshot('1920-flow-02-playing'))

    // ---------- 4) 1920：暂停（再次点击同一按钮） ----------
    const pauseClicked = await evaluate(`(() => {
        const btn = document.querySelector('[data-testid="section-sweep-play"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const settled = await waitPausedAndSettled()
    await sleep(250)
    const snapPaused = await evaluateJson(SNAPSHOT)
    const callsAfterPause = await sectionCalls()
    await sleep(900)
    const snapPaused2 = await evaluateJson(SNAPSHOT)
    const callsAfterWait = await sectionCalls()
    recordStep('1920-pause', 'pause', snapPaused2, {
        action: '再次点击按钮暂停；等待 900 ms 确认无后台推进',
        callsAfterPause: callsAfterPause.length, callsAfterWait: callsAfterWait.length,
    })
    check('1920 暂停：停止推进、位置/读数/趋势保留、静止 900 ms 无新剖面请求、无横向溢出',
        pauseClicked === true && settled === 1
        && snapPaused2.sweep.playing === false && snapPaused2.link.playing === false
        && snapPaused2.sweep.steps === snapPaused.sweep.steps
        && near(snapPaused2.sweep.current, snapPaused2.link.applied?.position ?? NaN, 1e-3)
        && callsAfterWait.length === callsAfterPause.length
        && snapPaused2.trend.points.length >= snapPaused.trend.points.length
        && snapPaused2.canvases.scene && snapPaused2.canvases.profile && snapPaused2.card.visible === true
        && snapPaused2.activeTask === 'section' && !snapPaused2.overflowX,
        JSON.stringify({ playing: snapPaused2.sweep.playing, steps: snapPaused2.sweep.steps, current: round(snapPaused2.sweep.current, 2), applied: round(snapPaused2.link.applied?.position, 2), points: snapPaused2.trend.points.length, calls: `${callsAfterPause.length}->${callsAfterWait.length}`, overflowX: snapPaused2.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-03-paused'))

    const pausedD = snapPaused2.link.applied?.position ?? 0
    const pausedPoints = snapPaused2.trend.points.length

    // ---------- 5) 1920：换工具（虚拟钻孔）并返回勘探线 ----------
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const virtualOn = await evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-virtual"]')
        const target = root?.querySelector('.el-switch') || root
        if (!target) return false
        target.click()
        return true
    })()`)
    const virtualPanel = await poll(`(() => {
        const tools = __geomine.analysisTools()
        const panel = document.querySelector('[data-testid="virtual-borehole-panel"]')
        return tools.virtual === true && panel ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(600)
    const snapVirtual = await evaluateJson(SNAPSHOT)
    const callsVirtual = await flowCalls(callMark)
    const sectionDuringVirtual = callsVirtual.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1920-switch-virtual', 'switch-tool', snapVirtual, {
        action: '不离开分析模块开启“虚拟钻孔”工具（换工具）',
        calls: callsVirtual,
    })
    check('1920 换工具（虚拟钻孔）：底栏切换为该工具、三维保持、无横向溢出、无剖面后台请求',
        virtualOn === true && virtualPanel === 1
        && snapVirtual.tools.virtual === true
        && snapVirtual.activeTask === 'virtual' && snapVirtual.rects.virtual
        && snapVirtual.canvases.scene && snapVirtual.canvases.scene.w > 300
        && snapVirtual.link.playing === false
        && sectionDuringVirtual.length === 0
        && near(snapVirtual.sweep.current, pausedD, 1e-3)
        && snapVirtual.statsPanel === false && !snapVirtual.overflowX,
        JSON.stringify({ tools: snapVirtual.tools, activeTask: snapVirtual.activeTask, virtualRect: snapVirtual.rects.virtual, sectionCalls: sectionDuringVirtual.length, sweep: round(snapVirtual.sweep.current, 2), overflowX: snapVirtual.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-04-virtual'))

    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const backSectionClicked = await evaluate(`(() => {
        const item = document.querySelector('.task-item[data-tool="section"]')
        if (!item) return false
        item.click()
        return true
    })()`)
    const backSectionReady = await poll(`(() => {
        const sec = __geomine.section.info()
        const c = document.querySelector('.profile-chart canvas')
        return sec.enabled && !sec.loading && c && c.width > 100 && c.height > 60 && document.querySelector('.sweep-trend') ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(500)
    const snapBack = await evaluateJson(SNAPSHOT)
    const callsBack = await flowCalls(callMark)
    const sectionCallsBack = callsBack.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1920-back-section', 'switch-tool-back', snapBack, { action: '点击任务项切回“勘探线剖面”', calls: callsBack })
    check('1920 切回勘探线：保留停顿位置/趋势/读数与卡片，不自动续播、无新剖面请求',
        backSectionClicked === true && backSectionReady === 1
        && snapBack.activeTask === 'section' && snapBack.tools.section === true
        && snapBack.sweep.playing === false && snapBack.link.playing === false
        && near(snapBack.sweep.current, pausedD, 1e-3)
        && near(snapBack.link.applied?.position ?? NaN, pausedD, 1e-3)
        && snapBack.trend.points.length === pausedPoints
        && snapBack.card.visible === true
        && snapBack.canvases.scene && snapBack.canvases.profile && snapBack.canvases.thickness && snapBack.canvases.trend
        && sectionCallsBack.length === 0 && !snapBack.overflowX,
        JSON.stringify({ section: snapBack.activeTask, playing: snapBack.sweep.playing, current: round(snapBack.sweep.current, 2), points: snapBack.trend.points.length, card: snapBack.card.visible, sectionCalls: sectionCallsBack.length, overflowX: snapBack.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-05-back-section'))

    // 关闭虚拟孔工具，释放资源（仍在分析模块内）
    await evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-virtual"]')
        const target = root?.querySelector('.el-switch') || root
        if (target && __geomine.analysisTools().virtual) target.click()
        return true
    })()`)
    await poll(`__geomine.analysisTools().virtual === false ? 1 : 0`, { timeout: 8000 })
    await sleep(250)
    const snapAfterVirtualOff = await evaluateJson(SNAPSHOT)
    recordStep('1920-virtual-off', 'tool-off', snapAfterVirtualOff, { action: '关闭虚拟钻孔工具（仍在分析模块）' })

    // ---------- 6) 1920：切统计再返回 ----------
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const statsClicked = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('统计'))
        window.__pinTrace = []
        const t0 = performance.now()
        const iv = setInterval(() => {
            try {
                const st = __geomine.link.state()
                const sec = __geomine.section.info()
                window.__pinTrace.push({
                    t: Math.round(performance.now() - t0), pin: st.pinnedCode, sel: st.selectedLayerCode,
                    tool: st.tool, enabled: sec.enabled, objs: sec.objectCount, cardPinned: __geomine.link.card().pinned,
                })
            } catch {}
            if (window.__pinTrace.length >= 45) clearInterval(iv)
        }, 25)
        b?.click()
        return Boolean(b)
    })()`)
    const statsReady = await poll(`document.querySelector('[data-testid="statistics-panel"]') ? 1 : 0`, { timeout: 15000 })
    await sleep(900)
    const snapStats = await evaluateJson(SNAPSHOT)
    evidence.pinTrace = await evaluateJson('window.__pinTrace || []')
    const callsStats = await flowCalls(callMark)
    const sectionDuringStats = callsStats.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1920-stats', 'switch-stats', snapStats, { action: '切到“统计”模块并停留 900 ms', calls: callsStats })
    check('1920 切统计：统计视图显示、场景隐藏/暂停、无分析后台推进与新剖面请求、无横向溢出',
        statsClicked === true && statsReady === 1 && snapStats.statsPanel === true
        && snapStats.sceneDisplay === 'none' && snapStats.rendering === false
        && snapStats.sweep.playing === false
        && near(snapStats.sweep.current, pausedD, 1e-3)
        && snapStats.trend.points.length === pausedPoints
        && sectionDuringStats.length === 0 && !snapStats.overflowX
        && snapStats.rects.stats && snapStats.rects.stats.w > 600,
        JSON.stringify({ panel: snapStats.statsPanel, sceneDisplay: snapStats.sceneDisplay, rendering: snapStats.rendering, current: round(snapStats.sweep.current, 2), points: snapStats.trend.points.length, sectionCalls: sectionDuringStats.length, statsRect: snapStats.rects.stats, overflowX: snapStats.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-06-stats'))

    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const analysisClicked = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('分析'))
        b?.click()
        return Boolean(b)
    })()`)
    const returnReady = await poll(`(() => {
        const sec = __geomine.section.info()
        return !__geomine.info().rendering ? 0 : (sec.enabled && !sec.loading && document.querySelector('.profile-chart canvas') ? 1 : 0)
    })()`, { timeout: 15000 })
    await sleep(600)
    const snapReturn = await evaluateJson(SNAPSHOT)
    const callsReturn = await flowCalls(callMark)
    const sectionDuringReturn = callsReturn.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1920-return-analysis', 'return', snapReturn, { action: '返回“分析”模块并停留 600 ms', calls: callsReturn })
    check('1920 返回分析：勘探线/三维恢复、位置/趋势/读数与卡片保留、不自动续播、无新剖面请求',
        analysisClicked === true && returnReady === 1
        && snapReturn.activeTask === 'section' && snapReturn.statsPanel === false
        && snapReturn.rendering === true && snapReturn.sceneDisplay !== 'none'
        && snapReturn.sweep.playing === false && snapReturn.link.playing === false
        && near(snapReturn.sweep.current, pausedD, 1e-3)
        && near(snapReturn.link.applied?.position ?? NaN, pausedD, 1e-3)
        && snapReturn.trend.points.length === pausedPoints
        && snapReturn.card.visible === true && snapReturn.card.pinned === true
        && snapReturn.canvases.scene && snapReturn.canvases.profile && snapReturn.canvases.thickness
        && sectionDuringReturn.length === 0 && !snapReturn.overflowX,
        JSON.stringify({ section: snapReturn.activeTask, rendering: snapReturn.rendering, sceneDisplay: snapReturn.sceneDisplay, playing: snapReturn.sweep.playing, current: round(snapReturn.sweep.current, 2), points: snapReturn.trend.points.length, card: snapReturn.card, sectionCalls: sectionDuringReturn.length, overflowX: snapReturn.overflowX }))
    evidence.screenshots.push(await screenshot('1920-flow-07-return'))

    // ---------- 7) 1280×800 连续流程 ----------
    await setViewport(1280, 800)
    await sleep(700)
    let snap1280 = await evaluateJson(SNAPSHOT)
    recordStep('1280-init', 'setup', snap1280, { action: '切到 1280×800，保留当前会话状态' })
    check('1280 初始态：三维/剖面/厚度/趋势/读数同屏、无横向溢出',
        snap1280.viewport.w === 1280 && snap1280.viewport.h === 800
        && snap1280.canvases.scene && snap1280.rects.scene && snap1280.rects.scene.h >= 300
        && snap1280.canvases.profile && snap1280.canvases.profile.w >= 650
        && snap1280.canvases.thickness && snap1280.canvases.trend
        && snap1280.rects.trend && snap1280.rects.trend.w >= 290
        && snap1280.rects.readout && near(snap1280.rects.readout.bottom, snap1280.rects.dock.bottom, 12)
        && snap1280.card.visible === true && snap1280.card.pinned === true
        && near(snap1280.sweep.current, pausedD, 1e-3)
        && !snap1280.overflowX,
        JSON.stringify({ scene: snap1280.canvases.scene, profile: snap1280.canvases.profile, thick: snap1280.canvases.thickness, trend: snap1280.canvases.trend, trendRect: snap1280.rects.trend, dockH: snap1280.rects.dock?.h, overflowX: snap1280.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-01-init'))

    callMark = await evaluate('window.__p6FlowNet.calls.length')
    await dragLineTo(600, 'end')
    const applied600 = await waitApplied(600)
    await sleep(350)
    const snap1280Drag = await evaluateJson(SNAPSHOT)
    const callsDrag1280 = await sectionCalls(callMark)
    const exp600 = evidence.javaExpected[600]
    recordStep('1280-drag-d600', 'drag', snap1280Drag, { action: '1280 下拖动整线至 +600 m', calls: callsDrag1280 })
    check('1280 拖动整线 +600 m：真实双 POST、读数/趋势/卡片同步（Java 独立复算一致）',
        applied600 === 1 && callsDrag1280.length >= 2
        && callsDrag1280.filter(c => /\/analysis\/section(?:\?|$)/.test(c.url)).length >= 1
        && callsDrag1280.filter(c => /section-boreholes/.test(c.url)).length >= 1
        && near(snap1280Drag.readout.appliedD, 600, 1e-3)
        && near(snap1280Drag.readout.thicknessM, exp600.thicknessM, 0.002)
        && near(snap1280Drag.readout.layerNetAreaM2, exp600.l06NetAreaM2, 1)
        && snap1280Drag.readout.holeCount === exp600.holeCount && snap1280Drag.readout.segmentCount === exp600.segmentCount
        && snap1280Drag.readoutDom.thickness.includes(snap1280Drag.readout.thicknessM.toFixed(3))
        && snap1280Drag.trendDom.current.includes('d +600 m') && snap1280Drag.trendDom.current.includes('44,463.00 m²')
        && snap1280Drag.card.visible === true
        && snap1280Drag.canvases.scene && snap1280Drag.canvases.profile && snap1280Drag.canvases.thickness && snap1280Drag.canvases.trend
        && snap1280Drag.rects.trend && snap1280Drag.rects.trend.w >= 290
        && !snap1280Drag.overflowX,
        JSON.stringify({ thick: round(snap1280Drag.readout.thicknessM, 4), expThick: round(exp600.thicknessM, 4), l06: round(snap1280Drag.readout.layerNetAreaM2, 1), holes: snap1280Drag.readout.holeCount, segs: snap1280Drag.readout.segmentCount, card: snap1280Drag.trendDom.current, trendRect: snap1280Drag.rects.trend, overflowX: snap1280Drag.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-02-drag-d600'))

    // 1280 播放 / 暂停
    await evaluate(`__geomine.animation.setSweep({ start: 0, end: 600, step: 100 })`)
    await evaluate(`__geomine.handles.animationStore.sweep.current = 0`)
    await sleep(120)
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const play1280 = await evaluate(`(() => { const b = document.querySelector('[data-testid="section-sweep-play"]'); if (!b) return false; b.click(); return true })()`)
    const playing1280 = await poll(`(() => { const sw = __geomine.animation.sweep(); return sw.playing && sw.steps >= 1 ? 1 : 0 })()`, { timeout: 8000 })
    await sleep(200)
    const snap1280Play = await evaluateJson(SNAPSHOT)
    recordStep('1280-play', 'play', snap1280Play, { action: '1280 下真实点击播放扫掠', calls: await sectionCalls(callMark) })
    check('1280 播放扫掠：播放中三维/两轴/卡片/读数保持同屏、无横向溢出',
        play1280 === true && playing1280 === 1
        && snap1280Play.sweep.playing === true && snap1280Play.sweep.steps >= 1
        && snap1280Play.card.visible === true
        && snap1280Play.canvases.scene && snap1280Play.canvases.profile && snap1280Play.canvases.thickness && snap1280Play.canvases.trend
        && snap1280Play.rects.trend && snap1280Play.rects.trend.w >= 290
        && !snap1280Play.overflowX,
        JSON.stringify({ playing: snap1280Play.sweep.playing, steps: snap1280Play.sweep.steps, current: round(snap1280Play.sweep.current, 1), card: snap1280Play.card.visible, overflowX: snap1280Play.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-03-playing'))

    const pause1280 = await evaluate(`(() => { const b = document.querySelector('[data-testid="section-sweep-play"]'); if (!b) return false; b.click(); return true })()`)
    const settled1280 = await waitPausedAndSettled()
    await sleep(250)
    const snap1280Paused = await evaluateJson(SNAPSHOT)
    const calls1280Paused = await sectionCalls()
    await sleep(900)
    const snap1280Paused2 = await evaluateJson(SNAPSHOT)
    const calls1280After = await sectionCalls()
    recordStep('1280-pause', 'pause', snap1280Paused2, {
        action: '1280 下暂停；等待 900 ms 确认无后台推进',
        callsAfterPause: calls1280Paused.length, callsAfterWait: calls1280After.length,
    })
    check('1280 暂停：停止推进、读数/趋势保留、静止 900 ms 无新剖面请求、无横向溢出',
        pause1280 === true && settled1280 === 1
        && snap1280Paused2.sweep.playing === false && snap1280Paused2.link.playing === false
        && calls1280After.length === calls1280Paused.length
        && near(snap1280Paused2.sweep.current, snap1280Paused2.link.applied?.position ?? NaN, 1e-3)
        && snap1280Paused2.card.visible === true && !snap1280Paused2.overflowX,
        JSON.stringify({ current: round(snap1280Paused2.sweep.current, 2), applied: round(snap1280Paused2.link.applied?.position, 2), calls: `${calls1280Paused.length}->${calls1280After.length}`, overflowX: snap1280Paused2.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-04-paused'))

    const paused1280D = snap1280Paused2.link.applied?.position ?? 0
    const paused1280Points = snap1280Paused2.trend.points.length

    // 1280 换工具（虚拟）再返回
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const virtual1280On = await evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-virtual"]')
        const target = root?.querySelector('.el-switch') || root
        if (!target) return false
        target.click()
        return true
    })()`)
    const virtual1280Ready = await poll(`(() => {
        const tools = __geomine.analysisTools()
        const panel = document.querySelector('[data-testid="virtual-borehole-panel"]')
        return tools.virtual === true && panel ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(500)
    const snap1280Virtual = await evaluateJson(SNAPSHOT)
    const calls1280Virtual = await flowCalls(callMark)
    const sectionDuringVirtual1280 = calls1280Virtual.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1280-switch-virtual', 'switch-tool', snap1280Virtual, { action: '1280 下换工具（虚拟钻孔）', calls: calls1280Virtual })
    check('1280 换工具（虚拟钻孔）：底栏切换、三维保持、无剖面后台请求、无横向溢出',
        virtual1280On === true && virtual1280Ready === 1
        && snap1280Virtual.activeTask === 'virtual' && snap1280Virtual.rects.virtual
        && snap1280Virtual.canvases.scene
        && snap1280Virtual.link.playing === false
        && sectionDuringVirtual1280.length === 0
        && near(snap1280Virtual.sweep.current, paused1280D, 1e-3)
        && !snap1280Virtual.overflowX,
        JSON.stringify({ activeTask: snap1280Virtual.activeTask, virtualRect: snap1280Virtual.rects.virtual, sectionCalls: sectionDuringVirtual1280.length, overflowX: snap1280Virtual.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-05-virtual'))

    callMark = await evaluate('window.__p6FlowNet.calls.length')
    await evaluate(`document.querySelector('.task-item[data-tool="section"]')?.click()`)
    const back1280 = await poll(`(() => {
        const sec = __geomine.section.info()
        return sec.enabled && !sec.loading && document.querySelector('.profile-chart canvas') && document.querySelector('.sweep-trend') ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(450)
    const snap1280Back = await evaluateJson(SNAPSHOT)
    const calls1280Back = await flowCalls(callMark)
    const sectionCallsBack1280 = calls1280Back.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1280-back-section', 'switch-tool-back', snap1280Back, { action: '1280 下切回勘探线剖面', calls: calls1280Back })
    check('1280 切回勘探线：保留位置/趋势/读数与卡片、不自动续播、无新剖面请求、无横向溢出',
        back1280 === 1 && snap1280Back.activeTask === 'section'
        && snap1280Back.sweep.playing === false
        && near(snap1280Back.sweep.current, paused1280D, 1e-3)
        && snap1280Back.trend.points.length === paused1280Points
        && snap1280Back.card.visible === true
        && snap1280Back.canvases.scene && snap1280Back.canvases.profile && snap1280Back.canvases.thickness
        && sectionCallsBack1280.length === 0 && !snap1280Back.overflowX,
        JSON.stringify({ playing: snap1280Back.sweep.playing, current: round(snap1280Back.sweep.current, 2), points: snap1280Back.trend.points.length, sectionCalls: sectionCallsBack1280.length, overflowX: snap1280Back.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-06-back-section'))

    await evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-virtual"]')
        const target = root?.querySelector('.el-switch') || root
        if (target && __geomine.analysisTools().virtual) target.click()
        return true
    })()`)
    await poll(`__geomine.analysisTools().virtual === false ? 1 : 0`, { timeout: 8000 })

    // 1280 切统计再返回
    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const stats1280Clicked = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('统计'))
        b?.click()
        return Boolean(b)
    })()`)
    const stats1280Ready = await poll(`document.querySelector('[data-testid="statistics-panel"]') ? 1 : 0`, { timeout: 15000 })
    await sleep(900)
    const snap1280Stats = await evaluateJson(SNAPSHOT)
    const calls1280Stats = await flowCalls(callMark)
    const sectionDuringStats1280 = calls1280Stats.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1280-stats', 'switch-stats', snap1280Stats, { action: '1280 下切到统计模块并停留 900 ms', calls: calls1280Stats })
    check('1280 切统计：统计视图显示、场景隐藏/暂停、无新剖面请求、无横向溢出',
        stats1280Clicked === true && stats1280Ready === 1 && snap1280Stats.statsPanel === true
        && snap1280Stats.sceneDisplay === 'none' && snap1280Stats.rendering === false
        && snap1280Stats.sweep.playing === false
        && near(snap1280Stats.sweep.current, paused1280D, 1e-3)
        && snap1280Stats.trend.points.length === paused1280Points
        && sectionDuringStats1280.length === 0 && !snap1280Stats.overflowX
        && snap1280Stats.rects.stats && snap1280Stats.rects.stats.w > 500,
        JSON.stringify({ panel: snap1280Stats.statsPanel, sceneDisplay: snap1280Stats.sceneDisplay, rendering: snap1280Stats.rendering, sectionCalls: sectionDuringStats1280.length, statsRect: snap1280Stats.rects.stats, overflowX: snap1280Stats.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-07-stats'))

    callMark = await evaluate('window.__p6FlowNet.calls.length')
    const analysis1280Clicked = await evaluate(`(() => {
        const b = [...document.querySelectorAll('.module-rail button')].find(el => (el.textContent || '').includes('分析'))
        b?.click()
        return Boolean(b)
    })()`)
    const return1280 = await poll(`(() => {
        const sec = __geomine.section.info()
        return __geomine.info().rendering && sec.enabled && !sec.loading && document.querySelector('.profile-chart canvas') ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(550)
    const snap1280Return = await evaluateJson(SNAPSHOT)
    const calls1280Return = await flowCalls(callMark)
    const sectionDuringReturn1280 = calls1280Return.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    recordStep('1280-return-analysis', 'return', snap1280Return, { action: '1280 下返回分析模块并停留 550 ms', calls: calls1280Return })
    check('1280 返回分析：勘探线/三维恢复、位置/趋势/读数保留、不自动续播、无新剖面请求、无横向溢出',
        analysis1280Clicked === true && return1280 === 1
        && snap1280Return.activeTask === 'section' && snap1280Return.statsPanel === false
        && snap1280Return.rendering === true && snap1280Return.sweep.playing === false
        && near(snap1280Return.sweep.current, paused1280D, 1e-3)
        && snap1280Return.trend.points.length === paused1280Points
        && snap1280Return.canvases.scene && snap1280Return.canvases.profile && snap1280Return.canvases.thickness
        && sectionDuringReturn1280.length === 0 && !snap1280Return.overflowX,
        JSON.stringify({ section: snap1280Return.activeTask, playing: snap1280Return.sweep.playing, current: round(snap1280Return.sweep.current, 2), points: snap1280Return.trend.points.length, sectionCalls: sectionDuringReturn1280.length, overflowX: snap1280Return.overflowX }))
    evidence.screenshots.push(await screenshot('1280-flow-08-return'))

    // ---------- 8) 请求序号与延迟记录、旧业务路径审计 ----------
    evidence.linkEvents = await evaluateJson('(typeof __geomine.link.events === "function" ? __geomine.link.events() : [])')
    evidence.requests = await evaluateJson('window.__p6FlowNet.calls')
    const sectionReqList = evidence.requests.filter(c => /\/analysis\/section(?:-boreholes)?(?:\?|$)/.test(c.url))
    const durations = sectionReqList.map(c => c.durationMs).filter(v => typeof v === 'number' && Number.isFinite(v))
    const sorted = [...durations].sort((a, b) => a - b)
    const pct = p => sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))], 2) : null
    evidence.requestSummary = {
        totalCalls: evidence.requests.length,
        sectionCalls: sectionReqList.length,
        latencyMs: { p50: pct(50), p95: pct(95), max: pct(100), count: durations.length },
        firstSeq: evidence.requests[0]?.seq ?? null,
        lastSeq: evidence.requests[evidence.requests.length - 1]?.seq ?? null,
    }
    const businessLegacy = network.requests.filter(item => {
        try {
            const url = new URL(item.url)
            return ['/api/', '/static/', '/data/'].some(prefix => url.pathname.startsWith(prefix))
                && !url.pathname.startsWith('/java-api/')
        } catch { return false }
    })
    const debugBridgeWs = network.websockets.filter(url => {
        try { return new URL(url).pathname === '/api/v1/remote/ws' } catch { return false }
    })
    const legacyWs = network.websockets.filter(url => {
        try {
            const pathname = new URL(url).pathname
            return pathname.startsWith('/api/') && pathname !== '/api/v1/remote/ws'
        } catch { return false }
    })
    evidence.networkAudit = {
        totalRequests: network.requests.length,
        webSockets: network.websockets,
        debugBridgeWebSockets: debugBridgeWs,
        legacyBusinessRequests: businessLegacy,
        legacyWebSockets: legacyWs,
        note: '自动化脚本以 ?remote=1 开启 window.__geomine 调试桥，会尝试连接旧 MCP 中继 WS（Python 代理关闭时连接被拒）；普通用户路由审计见 java-only-audit.json（无 remote=1，零 WS）。',
    }
    check('连续流程请求序号连续、剖面双路延迟已记录', sectionReqList.length >= 6
        && evidence.requestSummary.latencyMs.count === sectionReqList.length
        && evidence.requests.every((c, i) => c.seq === i + 1),
        JSON.stringify(evidence.requestSummary))
    check('流程中无 Python 旧业务请求（/api、/static/models、/data）与业务 WS；?remote=1 调试桥 WS 单列',
        businessLegacy.length === 0 && legacyWs.length === 0,
        businessLegacy.slice(0, 4).map(i => i.url).concat(legacyWs.slice(0, 2)).join(' | '))

    const runtimeErrors = consoleLogs.filter(line => line.startsWith('EX:') || /Uncaught|TypeError|ReferenceError|RangeError/.test(line))
    check('连续流程无未捕获异常 / 运行时控制台错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 4).join(' | '))
} catch (error) {
    console.error('连续流程脚本异常：', error)
    exitCode = 2
    evidence.error = String(error?.stack || error)
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
    evidence.finishedAt = new Date().toISOString()
    evidence.checks = checks
    evidence.console = consoleLogs.slice(-80)
    writeFileSync(path.join(OUT_DIR, 'continuous-flow.json'), JSON.stringify(evidence, null, 2))
    const failed = checks.filter(item => !item.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    if (failed.length) exitCode = exitCode || 1
    process.exitCode = exitCode
}
