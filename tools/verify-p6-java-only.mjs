/**
 * P6g 交付门槛：关 Python 业务代理后 Java 主链路审计（普通用户路由，不带 ?remote=1）。
 *
 * 在 Python 8000 不可达的前提下，依次打开工作台模型、四个统计视图、分析五工具与白底四图，
 * 记录浏览器全部 HTTP/WS 请求，确认无 /api、/static、/data 旧业务请求与旧 WS（/api/v1/remote/ws），
 * 所有业务数据均来自 Java /java-api/v1。
 *
 * 前置：Java 18080（project 7 / version 7）+ 交付前端 5185（--mode java）运行中；Python 业务代理已关闭。
 * 运行：node tools/verify-p6-java-only.mjs
 * 证据：docs/v2-p6-redesign/final/java-only-audit.json
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P6G_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6G_AUDIT_CDP_PORT || 9390)
const BASE = process.env.P6G_BASE || 'http://localhost:5185'
const PYTHON_BASE = process.env.P6G_PYTHON_BASE || 'http://127.0.0.1:8000'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign', 'final')

mkdirSync(OUT_DIR, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}

// ---------- 0) Python 业务代理确实关闭 ----------
const pythonProxy = { base: PYTHON_BASE, reachable: false, error: null }
try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1500)
    const res = await fetch(`${PYTHON_BASE}/api/v1/projects`, { signal: controller.signal })
    clearTimeout(timer)
    pythonProxy.reachable = true
    pythonProxy.status = res.status
} catch (error) {
    pythonProxy.error = String(error?.cause?.code || error?.message || error)
}
check('Python 业务代理 8000 已关闭（连接被拒）', pythonProxy.reachable === false,
    `${pythonProxy.error || pythonProxy.status}`)

// ---------- 1) Chrome + CDP 网络审计 ----------
const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`,
    '--window-size=1920,1080', '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const net = { requests: [], responses: new Map(), webSockets: [], active: new Set() }
let recording = false

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression, awaitPromise = false) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
    if (result?.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval failed')
    }
    return result?.result?.value
}
async function poll(expression, { timeout = 45000, interval = 200 } = {}) {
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

const evidence = {
    startedAt: new Date().toISOString(),
    base: BASE,
    pythonProxy,
    routes: [],
    checks: [],
    console: [],
}

const ROUTES = [
    {
        name: 'workspace-model',
        url: '/workspace/7?version=7',
        ready: `document.querySelector('[data-testid="workspace-page"]') && document.body.innerText.includes('锦界煤矿三维地质模型') && document.querySelector('.scene-badges')?.textContent?.includes('8 层已载') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/assets/,
    },
    {
        name: 'stat-mine',
        url: '/workspace/7?version=7&mode=statistics&stat=mine&scope=RESOURCE',
        ready: `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('资源总数') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/(assets|boreholes|auxiliary-models|settlement-fields)/,
    },
    {
        name: 'stat-holes',
        url: '/workspace/7?version=7&mode=statistics&stat=holes&scope=RESOURCE',
        ready: `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('钻探规模') && document.body.innerText.includes('3268') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/boreholes\?/,
    },
    {
        name: 'stat-strata',
        url: '/workspace/7?version=7&mode=statistics&stat=strata&scope=RESOURCE',
        ready: `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('模型构成') && document.body.innerText.includes('分层目录') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/assets/,
    },
    {
        name: 'stat-engineering',
        url: '/workspace/7?version=7&mode=statistics&stat=engineering&scope=RESOURCE',
        ready: `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('工程模型') && document.body.innerText.includes('沉陷场') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/(auxiliary-models|settlement-fields)/,
    },
    {
        name: 'analysis-section',
        url: '/workspace/7?version=7&mode=section',
        ready: `document.querySelector('.section-profile .profile-chart canvas') && document.body.innerText.includes('16 / 305') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/analysis\/section/,
        settle: 800,
    },
    {
        name: 'analysis-virtual',
        url: '/workspace/7?version=7&mode=virtual',
        ready: `document.querySelector('[data-testid="virtual-borehole-panel"]') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/assets/,
        settle: 1200,
    },
    {
        name: 'analysis-clip',
        url: '/workspace/7?version=7&mode=clip',
        ready: `document.querySelector('[data-testid="clip-target-applied"]') || document.body.innerText.includes('实时三轴剖切') ? 1 : 0`,
        expectJava: /\/java-api\/v1\//,
        settle: 1200,
    },
    {
        name: 'analysis-settlement',
        url: '/workspace/7?version=7&mode=settlement',
        ready: `document.querySelector('[data-testid="settlement-stage-max"]') || document.body.innerText.includes('沉陷对比') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/(settlement-fields|assets)/,
        settle: 1200,
    },
    {
        name: 'analysis-measure',
        url: '/workspace/7?version=7&mode=measure',
        ready: `document.querySelector('.measure-panel') || document.querySelector('[data-testid="measure-result-dock"]') ? 1 : 0`,
        expectJava: /\/java-api\/v1\/projects\/7\/versions\/7\/assets/,
    },
    {
        name: 'thesis-fig5-4',
        url: '/thesis/7/fig5-4?version=7&clean=1&mode=section',
        thesis: true,
        expectJava: /\/java-api\/v1\/projects\/7\//,
    },
    {
        name: 'thesis-fig5-5',
        url: '/thesis/7/fig5-5?version=7&clean=1&mode=section',
        thesis: true,
        expectJava: /\/java-api\/v1\/projects\/7\//,
    },
    {
        name: 'thesis-fig5-6',
        url: '/thesis/7/fig5-6?version=7&clean=1&mode=section',
        thesis: true,
        expectJava: /\/java-api\/v1\/projects\/7\/analysis\/section/,
    },
    {
        name: 'thesis-fig5-7',
        url: '/thesis/7/fig5-7?version=7&clean=1&mode=section',
        thesis: true,
        expectJava: /\/java-api\/v1\/projects\/7\//,
    },
]

function legacyOf(list) {
    const business = []
    const oldWs = []
    for (const item of list) {
        try {
            const url = new URL(item.url)
            if (['/api/', '/static/', '/data/'].some(prefix => url.pathname.startsWith(prefix))
                && !url.pathname.startsWith('/java-api/')) {
                business.push(item)
            }
        } catch { /* ignore */ }
    }
    for (const wsUrl of net.webSockets) {
        try {
            if (new URL(wsUrl).pathname.startsWith('/api/')) oldWs.push(wsUrl)
        } catch { /* ignore */ }
    }
    return { business, oldWs }
}

async function auditRoute(route) {
    const reqStart = net.requests.length
    const respStart = net.responses.size
    const wsStart = net.webSockets.length
    const errStart = pageErrors.length
    recording = true
    net.active.clear()
    await send('Page.navigate', { url: `${BASE}${route.url}` })
    let ready = 0
    if (route.thesis) {
        ready = await poll(`typeof window.geomineCapture === 'object' ? 1 : 0`, { timeout: 20000 })
        if (ready) {
            try {
                const locked = await evaluate(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(r => JSON.stringify(r))`, true)
                ready = locked ? 1 : 0
            } catch { ready = 0 }
        }
    } else {
        ready = await poll(route.ready, { timeout: 60000, interval: 250 })
    }
    // 等待网络静默（连续 700 ms 无新请求且无在途），最多 8 s
    let quietSince = Date.now()
    let lastCount = net.requests.length
    const quietDeadline = Date.now() + 8000
    while (Date.now() < quietDeadline) {
        await sleep(150)
        if (net.requests.length !== lastCount || net.active.size > 0) {
            lastCount = net.requests.length
            quietSince = Date.now()
        } else if (Date.now() - quietSince >= 700) {
            break
        }
    }
    if (route.settle) await sleep(route.settle)
    recording = false
    const requests = net.requests.slice(reqStart)
    const responses = [...net.responses.entries()].slice(respStart).map(([id, r]) => ({ id, ...r }))
    const webSockets = net.webSockets.slice(wsStart)
    const errors = pageErrors.slice(errStart)
    const { business, oldWs } = legacyOf(requests.map(r => ({ url: r.url })))
    const oldWsHere = webSockets.filter(u => { try { return new URL(u).pathname.startsWith('/api/') } catch { return false } })
    const javaRequests = requests.filter(r => r.url.includes('/java-api/v1/'))
    const nonJavaApi = requests.filter(r => {
        try { return new URL(r.url).pathname.startsWith('/java-api/') && !new URL(r.url).pathname.startsWith('/java-api/v1/') } catch { return false }
    })
    const statuses = {}
    for (const item of requests) {
        const pathname = (() => { try { return new URL(item.url).pathname + new URL(item.url).search } catch { return item.url } })()
        if (item.url.includes('/java-api/')) statuses[`${item.method} ${pathname}`] = net.responses.get(item.requestId)?.status ?? null
    }
    const result = {
        name: route.name,
        url: route.url,
        ready: Boolean(ready),
        requestCount: requests.length,
        javaRequestCount: javaRequests.length,
        javaEndpoints: [...new Set(javaRequests.map(r => {
            try {
                const u = new URL(r.url)
                return `${r.method} ${u.pathname.replace(/^\/java-api/, '')}`
            } catch { return r.url }
        }))],
        legacyBusinessRequests: business.map(r => r.url),
        oldWebSockets: oldWsHere,
        expectedJavaMatched: route.expectJava ? requests.some(r => route.expectJava.test(r.url)) : true,
        consoleErrors: errors,
        statuses,
        webSockets,
    }
    evidence.routes.push(result)
    check(`路由 ${route.name} 就绪且仅走 Java /java-api（无 /api、/static、/data、旧 WS）`,
        result.ready && result.javaRequestCount > 0 && result.expectedJavaMatched
        && result.legacyBusinessRequests.length === 0 && result.oldWebSockets.length === 0
        && result.consoleErrors.length === 0,
        JSON.stringify({
            ready: result.ready, java: result.javaRequestCount, expected: result.expectedJavaMatched,
            legacy: result.legacyBusinessRequests.length, oldWs: result.oldWebSockets.length,
            errors: result.consoleErrors.slice(0, 2), sample: result.javaEndpoints.slice(0, 3),
        }))
    return result
}

let exitCode = 0
try {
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
        if (!recording) return
        if (message.method === 'Network.requestWillBeSent') {
            const req = message.params.request
            net.requests.push({
                requestId: message.params.requestId, url: req.url, method: req.method,
                type: message.params.type, ts: Date.now(),
            })
            net.active.add(message.params.requestId)
        }
        if (message.method === 'Network.responseReceived') {
            net.responses.set(message.params.requestId, { status: message.params.response.status, url: message.params.response.url })
        }
        if (message.method === 'Network.loadingFinished') {
            net.active.delete(message.params.requestId)
        }
        if (message.method === 'Network.loadingFailed') {
            net.active.delete(message.params.requestId)
        }
        if (message.method === 'Network.webSocketCreated') {
            net.webSockets.push(message.params.url)
        }
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text ?? 'exception')
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            evidence.console.push(message.params.args.map(a => a.value ?? a.description ?? '').join(' '))
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })

    for (const route of ROUTES) {
        try {
            await auditRoute(route)
        } catch (error) {
            check(`路由 ${route.name} 审计异常`, false, String(error?.message || error))
            evidence.routes.push({ name: route.name, url: route.url, error: String(error?.stack || error) })
        }
    }

    // 汇总：全程旧业务请求/旧 WS 总数
    const allLegacy = evidence.routes.flatMap(r => r.legacyBusinessRequests || [])
    const allOldWs = evidence.routes.flatMap(r => r.oldWebSockets || [])
    const allWs = evidence.routes.flatMap(r => r.webSockets || [])
    const isHmrWs = u => {
        try {
            const parsed = new URL(u)
            return parsed.pathname === '/' && parsed.searchParams.has('token')
        } catch { return false }
    }
    const hmrWs = allWs.filter(isHmrWs)
    const businessWs = allWs.filter(u => !isHmrWs(u))
    check('全流程（普通用户路由，无 ?remote=1）无旧业务请求与旧 WS（仅 Vite HMR 同源 WS）',
        allLegacy.length === 0 && allOldWs.length === 0 && businessWs.length === 0,
        JSON.stringify({ legacy: allLegacy.length, oldWs: allOldWs.length, businessWs, hmrWs: hmrWs.length }))
    evidence.webSocketSummary = {
        total: allWs.length, hmrWebSockets: hmrWs.length, businessWebSockets: businessWs, urls: [...new Set(allWs)],
    }
} catch (error) {
    console.error('Java-only 审计异常：', error)
    exitCode = 2
    evidence.error = String(error?.stack || error)
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
    evidence.finishedAt = new Date().toISOString()
    evidence.checks = checks
    writeFileSync(path.join(OUT_DIR, 'java-only-audit.json'), JSON.stringify(evidence, null, 2))
    const failed = checks.filter(item => !item.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    if (failed.length) exitCode = exitCode || 1
    process.exitCode = exitCode
}
