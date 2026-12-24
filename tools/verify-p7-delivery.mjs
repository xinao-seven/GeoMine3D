/**
 * P7a 交付验收：旧深链断言 + 关闭 Python 后的浏览器网络审计 + 两尺寸主流程。
 *
 * 运行：
 *   node tools/verify-p7-delivery.mjs --mode=dev    --base=http://localhost:5185 --out=docs/v2-p7/network-audit.json
 *   node tools/verify-p7-delivery.mjs --mode=static --base=http://localhost:5190 --out=docs/v2-p7/static-audit.json
 *
 * 前置：Java 18080（project 7 / active version 7，另有 READY version 8）与对应前端服务；
 *       Python 8000 业务代理已关闭（脚本先断言不可达）。
 * 证据：network-audit.json / static-audit.json + screenshots/ + exports/。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = Object.fromEntries(process.argv.slice(2).map(arg => {
    const m = arg.match(/^--([^=]+)(?:=(.*))?$/)
    return m ? [m[1], m[2] ?? '1'] : [arg, '1']
}))
const MODE = args.mode || 'dev'
const BASE = args.base || (MODE === 'static' ? 'http://localhost:5190' : 'http://localhost:5185')
const OUT = path.resolve(ROOT, args.out || `docs/v2-p7/${MODE === 'static' ? 'static-audit' : 'network-audit'}.json`)
const OUT_DIR = path.dirname(OUT)
const SHOT_DIR = path.join(ROOT, 'docs/v2-p7/screenshots')
const EXPORT_DIR = path.join(ROOT, 'docs/v2-p7/exports')
const PYTHON_BASE = process.env.P7_PYTHON_BASE || 'http://127.0.0.1:8000'
const CHROME = process.env.P7_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P7_CDP_PORT || (MODE === 'static' ? 9394 : 9392))
const PROJECT_ID = '7'
const VERSION_ID = '7'
mkdirSync(OUT_DIR, { recursive: true })
mkdirSync(SHOT_DIR, { recursive: true })
mkdirSync(EXPORT_DIR, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}

// ---------- 0) 前置：Python 业务代理关闭 ----------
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
check('Python 业务代理 8000 已关闭（连接被拒）', pythonProxy.reachable === false, pythonProxy.error || String(pythonProxy.status))

// ---------- 0.1) 静态分发洁净（static 模式检查 dist 与路由禁用入口） ----------
const distAudit = { checked: false }
function walk(dir, base = dir, out = []) {
    for (const name of readdirSync(dir)) {
        const full = path.join(dir, name)
        const rel = path.relative(base, full).replace(/\\/g, '/')
        if (statSync(full).isDirectory()) walk(full, base, out)
        else out.push(rel)
    }
    return out
}
function auditDist() {
    const dist = path.join(ROOT, 'GeoMine3D/dist')
    if (!existsSync(dist)) return { ok: false, error: 'dist 不存在' }
    const files = walk(dist)
    const forbiddenPaths = files.filter(f =>
        /^v2-mock\//.test(f) || /^fixtures\//.test(f) || /^samples\//.test(f)
        || /^templates\//.test(f) || f === 'settlement-prototype.html')
    const strings = { remoteWs: 0, staticModels: 0, workspaceApi: 0, fixture: 0, v2mock: 0, remoteBridge: 0, bakedPassword: 0 }
    for (const rel of files) {
        if (!/\.(js|css|html)$/.test(rel)) continue
        const text = readFileSync(path.join(dist, rel), 'utf8')
        strings.remoteWs += (text.match(/\/api\/v1\/remote\/ws/g) || []).length
        strings.staticModels += (text.match(/\/static\/models/g) || []).length
        strings.workspaceApi += (text.match(/workspaceApi/g) || []).length
        strings.fixture += (text.match(/section-bb-prime/g) || []).length
        strings.v2mock += (text.match(/v2-mock/g) || []).length
        strings.remoteBridge += (text.match(/startRemoteBridgeClient|new WebSocket\(/g) || []).length
        if (/\.(js|html)$/.test(rel)) strings.bakedPassword += (text.match(/VITE_JAVA_(?:PASSWORD|TOKEN)/g) || []).length
    }
    return {
        ok: forbiddenPaths.length === 0 && strings.remoteWs === 0 && strings.staticModels === 0
            && strings.workspaceApi === 0 && strings.fixture === 0 && strings.v2mock === 0 && strings.remoteBridge === 0
            && strings.bakedPassword === 0,
        fileCount: files.length,
        files,
        forbiddenPaths,
        strings,
    }
}
if (MODE === 'static') {
    distAudit.checked = true
    Object.assign(distAudit, auditDist())
    check('交付 dist 不含 v2-mock/fixtures/samples/templates，且无旧 Python/调试桥字符串',
        distAudit.ok, JSON.stringify({ files: distAudit.fileCount, forbidden: distAudit.forbiddenPaths, strings: distAudit.strings }))
}

// ---------- 1) Chrome + CDP ----------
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
async function evaluateJson(expression) {
    const raw = await evaluate(expression, true)
    return raw === undefined || raw === null ? null : JSON.parse(raw)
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
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await sleep(150)
}
async function screenshot(name) {
    try {
        const shot = await send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    } catch { /* 截图失败不阻塞断言 */ }
}

const evidence = { startedAt: new Date().toISOString(), mode: MODE, base: BASE, pythonProxy, distAudit, routes: [], flow: [], checks: [], console: [] }

function legacyOf(requests) {
    const business = []
    for (const item of requests) {
        try {
            const url = new URL(item.url)
            if (['/api/', '/static/', '/data/'].some(prefix => url.pathname.startsWith(prefix))
                && !url.pathname.startsWith('/java-api/')) business.push(item.url)
            if (url.pathname.startsWith('/fixtures/') || url.pathname.startsWith('/v2-mock/')) business.push(item.url)
        } catch { /* ignore */ }
    }
    const oldWs = net.webSockets.filter(u => { try { return new URL(u).pathname.startsWith('/api/') } catch { return false } })
    return { business, oldWs }
}

async function navigate(url) {
    recording = true
    net.active.clear()
    const reqStart = net.requests.length
    const wsStart = net.webSockets.length
    const errStart = pageErrors.length
    await send('Page.navigate', { url: `${BASE}${url}` })
    await sleep(150)
    return { reqStart, wsStart, errStart }
}
async function waitQuiet(maxMs = 6000) {
    let quietSince = Date.now()
    let lastCount = net.requests.length
    const deadline = Date.now() + maxMs
    while (Date.now() < deadline) {
        await sleep(150)
        if (net.requests.length !== lastCount || net.active.size > 0) {
            lastCount = net.requests.length
            quietSince = Date.now()
        } else if (Date.now() - quietSince >= 600) break
    }
}
async function finishCase(name, started, extra = {}) {
    await waitQuiet()
    recording = false
    const requests = net.requests.slice(started.reqStart)
    const webSockets = net.webSockets.slice(started.wsStart)
    const errors = pageErrors.slice(started.errStart)
    const { business, oldWs } = legacyOf(requests)
    const oldWsHere = webSockets.filter(u => { try { return new URL(u).pathname.startsWith('/api/') } catch { return false } })
    const javaRequests = requests.filter(r => r.url.includes('/java-api/v1/'))
    let missingTrace = 0
    let unansweredJava = 0
    const missingTraceUrls = []
    for (const r of javaRequests) {
        const resp = net.responses.get(r.requestId)
        if (!resp) { unansweredJava++; continue }
        const trace = resp.headers?.['x-trace-id'] || resp.headers?.['X-Trace-Id']
        if (!trace) { missingTrace++; missingTraceUrls.push({ url: r.url, status: resp.status }) }
    }
    const state = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        pathname: location.pathname,
        search: location.search,
        source: document.querySelector('[data-testid="workspace-page"]')?.dataset.source || '',
        geomine: typeof window.__geomine,
        capture: typeof window.geomineCapture,
        messages: (window.__p7messages || []).slice(),
        bodyText: (document.body.innerText || '').slice(0, 600),
    })`).catch(() => null)
    const result = {
        name,
        requested: extra.requested || '',
        ...state,
        requests: requests.filter(r => r.url.includes('/java-api/')).length,
        javaRequestCount: javaRequests.length,
        javaEndpoints: [...new Set(javaRequests.map(r => {
            try { const u = new URL(r.url); return `${r.method} ${u.pathname.replace(/^\/java-api/, '')}` } catch { return r.url }
        }))],
        missingTraceHeaders: missingTrace,
        missingTraceUrls,
        unansweredJavaRequests: unansweredJava,
        legacyBusinessRequests: business,
        oldWebSockets: oldWsHere,
        webSockets,
        consoleErrors: errors,
        extra,
    }
    evidence.routes.push(result)
    return result
}

/** 通用深链断言：就绪 + 目标 URL/query + Java-only + trace 证据。 */
async function auditLink({ name, url, ready, path: expectPath, query = {}, absentQuery = [], expectJava, message, extraFn }) {
    const started = await navigate(url)
    let readyVal = 1
    if (ready) readyVal = await poll(ready, { timeout: 45000, interval: 200 })
    // 等 URL 规范化/版本回写收敛
    for (let i = 0; i < 30; i++) {
        const pathOk = await poll(`location.pathname === ${JSON.stringify(expectPath)} ? 1 : 0`, { timeout: 1000 })
        if (pathOk) break
        await sleep(200)
    }
    await sleep(300)
    const result = await finishCase(name, started, { requested: url })
    const queryObj = Object.fromEntries(new URLSearchParams(result.search || ''))
    const queryOk = Object.entries(query).every(([k, v]) => String(queryObj[k] ?? '') === String(v))
    const absentOk = absentQuery.every(k => queryObj[k] === undefined)
    const messageOk = !message || (result.messages || []).some(m => m.includes(message))
    const javaOk = expectJava === null
        ? (result.javaRequestCount === 0 && result.legacyBusinessRequests.length === 0)
        : (result.javaRequestCount > 0 && (!expectJava || result.javaEndpoints.some(e => expectJava.test(e)))
            && result.missingTraceHeaders === 0)
    const legacyOk = result.legacyBusinessRequests.length === 0 && result.oldWebSockets.length === 0 && result.consoleErrors.length === 0
    let extra = { ok: true }
    if (extraFn) extra = await extraFn(result)
    check(`深链 ${name}：${url} → ${expectPath}${message ? `（提示含「${message}」）` : ''}`,
        Boolean(readyVal) && result.pathname === expectPath && queryOk && absentOk && messageOk && javaOk && legacyOk && extra.ok,
        JSON.stringify({
            ready: Boolean(readyVal), url: result.url, queryOk, absentOk, messageOk, java: result.javaRequestCount,
            missingTrace: result.missingTraceHeaders, legacy: result.legacyBusinessRequests.length,
            oldWs: result.oldWebSockets.length, errors: result.consoleErrors.slice(0, 2), extra, messages: result.messages,
        }))
    return result
}

const WORKSPACE_READY = `document.querySelector('[data-testid="workspace-page"]') && document.body.innerText.includes('锦界煤矿三维地质模型') && document.querySelector('.scene-badges')?.textContent?.includes('8 层已载') ? 1 : 0`
const SECTION_READY = `document.querySelector('.section-profile .profile-chart canvas') && document.body.innerText.includes('16 / 305') ? 1 : 0`
const CLIP_READY = `document.querySelector('[data-testid="clip-target-applied"]') || document.body.innerText.includes('实时三轴剖切') ? 1 : 0`
const VIRTUAL_READY = `document.querySelector('[data-testid="virtual-borehole-panel"]') ? 1 : 0`
const MEASURE_READY = `document.querySelector('.measure-panel') || document.querySelector('[data-testid="measure-result-dock"]') ? 1 : 0`
const SETTLE_READY = `document.querySelector('[data-testid="settlement-stage-max"]') || document.body.innerText.includes('沉陷对比') ? 1 : 0`
const STATS_READY = `document.querySelector('[data-testid="statistics-panel"]') ? 1 : 0`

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
            net.requests.push({ requestId: message.params.requestId, url: req.url, method: req.method, type: message.params.type, ts: Date.now() })
            net.active.add(message.params.requestId)
        }
        if (message.method === 'Network.responseReceived') {
            net.responses.set(message.params.requestId, {
                status: message.params.response.status,
                url: message.params.response.url,
                headers: message.params.response.headers || {},
            })
        }
        if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
            net.active.delete(message.params.requestId)
        }
        if (message.method === 'Network.webSocketCreated') net.webSockets.push(message.params.url)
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
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            const start = () => {
                if (!document.documentElement) { setTimeout(start, 5); return; }
                window.__p7messages = window.__p7messages || [];
                const scan = () => {
                    document.querySelectorAll('.el-message').forEach(el => {
                        const t = (el.innerText || '').trim();
                        if (t && !window.__p7messages.includes(t)) window.__p7messages.push(t);
                    });
                };
                const obs = new MutationObserver(scan);
                obs.observe(document.documentElement, { childList: true, subtree: true });
                scan();
            };
            start();
        })();`,
    })
    if (MODE === 'static' && process.env.P7_RUNTIME_CONFIG) {
        // 仅测试进程注入运行期 Java 凭据，不写入 dist 文件（交付包不烘焙口令）。
        await send('Page.addScriptToEvaluateOnNewDocument', {
            source: `window.__GEOMINE_RUNTIME_CONFIG__ = Object.assign({}, window.__GEOMINE_RUNTIME_CONFIG__ || {}, ${process.env.P7_RUNTIME_CONFIG});`,
        })
    }
    await setViewport(1920, 1080)

    // ---------- 2) 旧深链断言（§4 表逐项） ----------
    await auditLink({
        name: 'root', url: '/', ready: WORKSPACE_READY, path: '/workspace/7',
        query: { version: VERSION_ID }, expectJava: /\/v1\/projects\/7\/(versions|assets)/,
    })
    await auditLink({
        name: 'projects', url: '/projects', ready: WORKSPACE_READY, path: '/workspace/7',
        query: { version: VERSION_ID }, expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'unknown-route', url: '/no/such/legacy/path', ready: WORKSPACE_READY, path: '/workspace/7',
        query: { version: VERSION_ID }, expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'overview-to-stats', url: `/overview/7?version=${VERSION_ID}`, ready: STATS_READY,
        path: '/workspace/7', query: { mode: 'statistics', version: VERSION_ID },
        expectJava: /\/v1\/projects\/7\/versions\/7\/(assets|boreholes)/,
    })
    await auditLink({
        name: 'modeling-disabled', url: '/projects/7/modeling?version=7&job=123', ready: WORKSPACE_READY,
        path: '/workspace/7', query: { version: VERSION_ID, unavailable: 'modeling' },
        message: '建模功能暂未开放', expectJava: /\/v1\/projects\/7\//,
        extraFn: async () => ({ ok: true, modelingRouteLoaded: await poll(`document.body.innerText.includes('建模任务') ? 1 : 0`, { timeout: 800 }) ? false : true }),
    })
    await auditLink({
        name: 'toolbox-section', url: `/workspace/7?version=${VERSION_ID}&toolbox=section`, ready: SECTION_READY,
        path: '/workspace/7', query: { mode: 'section', version: VERSION_ID }, absentQuery: ['toolbox'],
        expectJava: /\/v1\/projects\/7\/analysis\/section/,
    })
    await auditLink({
        name: 'toolbox-analysis', url: `/workspace/7?version=${VERSION_ID}&toolbox=analysis`, ready: SECTION_READY,
        path: '/workspace/7', query: { mode: 'section', version: VERSION_ID }, absentQuery: ['toolbox'],
        expectJava: /\/v1\/projects\/7\/analysis\/section/,
    })
    await auditLink({
        name: 'toolbox-measure', url: `/workspace/7?version=${VERSION_ID}&toolbox=measure`, ready: MEASURE_READY,
        path: '/workspace/7', query: { mode: 'measure', version: VERSION_ID }, absentQuery: ['toolbox'],
        expectJava: /\/v1\/projects\/7\/versions\/7\/assets/,
    })
    await auditLink({
        name: 'toolbox-clip', url: `/workspace/7?version=${VERSION_ID}&toolbox=clip`, ready: CLIP_READY,
        path: '/workspace/7', query: { mode: 'clip', version: VERSION_ID }, absentQuery: ['toolbox'],
        expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'toolbox-settlement', url: `/workspace/7?version=${VERSION_ID}&toolbox=settlement`, ready: SETTLE_READY,
        path: '/workspace/7', query: { mode: 'settlement', version: VERSION_ID }, absentQuery: ['toolbox'],
        expectJava: /\/v1\/projects\/7\/versions\/7\/(settlement-fields|assets)/,
    })
    await auditLink({
        name: 'mode-bookmarks', url: `/workspace/7?version=${VERSION_ID}&mode=bookmarks`, ready: SECTION_READY,
        path: '/workspace/7', query: { mode: 'section', version: VERSION_ID },
        expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'mode-virtual', url: `/workspace/7?version=${VERSION_ID}&mode=virtual`, ready: VIRTUAL_READY,
        path: '/workspace/7', query: { mode: 'virtual', version: VERSION_ID },
        expectJava: /\/v1\/projects\/7\/versions\/7\/assets/,
    })
    await auditLink({
        name: 'capture-legacy-param', url: `/workspace/7?version=${VERSION_ID}&capture=fig5-6`,
        ready: `typeof window.geomineCapture === 'object' ? 1 : 0`, path: '/thesis/7/fig5-6',
        query: { version: VERSION_ID, clean: '1' }, absentQuery: ['capture'],
        expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'thesis-legacy-query', url: `/thesis/7?fig=fig5-6&version=${VERSION_ID}`,
        ready: `typeof window.geomineCapture === 'object' ? 1 : 0`, path: '/thesis/7/fig5-6',
        query: { version: VERSION_ID, clean: '1' }, absentQuery: ['fig'],
        expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'thesis-fig5-8-back-settlement', url: `/thesis/7?fig=fig5-8&version=${VERSION_ID}`,
        ready: SETTLE_READY, path: '/workspace/7',
        query: { version: VERSION_ID, mode: 'settlement', figureFallback: 'settlement' },
        message: '旧图 5-8 预设已移除', expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'thesis-invalid-figure', url: `/thesis/7/fig5-9?version=${VERSION_ID}`,
        ready: WORKSPACE_READY, path: '/workspace/7', query: { invalidFigure: 'fig5-9' },
        message: '无效的图号', expectJava: /\/v1\/projects\/7\//,
        extraFn: async () => ({ ok: await evaluate('typeof window.geomineCapture') === 'undefined' }),
    })
    await auditLink({
        name: 'thesis-missing-version', url: '/thesis/7?fig=fig5-6',
        ready: `document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode === 'MISSING_VERSION' ? 1 : 0`,
        path: '/thesis/7/fig5-6', expectJava: null,
        extraFn: async () => {
            const state = await evaluateJson(`JSON.stringify({
                error: document.querySelector('[data-testid="thesis-error"]')?.innerText || '',
                capture: typeof window.geomineCapture,
            })`)
            const javaCount = evidence.routes.at(-1)?.javaRequestCount ?? 0
            return { ok: state.error.includes('缺少版本参数') && state.capture === 'undefined' && javaCount === 0, ...state, javaCount }
        },
    })
    await auditLink({
        name: 'cleared-project-to-home', url: '/workspace/999?version=999',
        ready: WORKSPACE_READY, path: '/workspace/7', query: { version: VERSION_ID },
        message: '项目已不可用', expectJava: /\/v1\/projects\/(999|7)\//,
    })
    await auditLink({
        name: 'cleared-version-to-active', url: `/workspace/7?version=999999`,
        ready: WORKSPACE_READY, path: '/workspace/7', query: { version: VERSION_ID },
        message: '已回到活动版本', expectJava: /\/v1\/projects\/7\/(versions|assets)/,
        extraFn: async () => ({ ok: await evaluate('location.search.includes("version=7")') === true }),
    })
    await auditLink({
        name: 'source-python-stripped', url: `/workspace/7?version=${VERSION_ID}&source=python`,
        ready: WORKSPACE_READY, path: '/workspace/7', query: { version: VERSION_ID }, absentQuery: ['source'],
        expectJava: /\/v1\/projects\/7\//,
        extraFn: async () => ({ ok: await evaluate(`document.querySelector('[data-testid="workspace-page"]')?.dataset.source === 'java'`) }),
    })
    await auditLink({
        name: 'local-entry', url: '/workspace/local',
        ready: MODE === 'static' ? WORKSPACE_READY
            : `document.querySelector('[data-testid="workspace-page"]') && document.body.innerText.includes('锦界煤矿三维地质模型') && !document.querySelector('.context-gate') ? 1 : 0`,
        path: MODE === 'static' ? '/workspace/7' : '/workspace/local',
        expectJava: /\/v1\/projects\/7\//,
    })
    await auditLink({
        name: 'version-switch-8-and-back', url: `/workspace/7?version=8`,
        ready: `document.querySelector('[data-testid="workspace-page"]') && document.querySelector('.rail-version')?.textContent?.includes('v2') ? 1 : 0`,
        path: '/workspace/7', query: { version: '8' },
        expectJava: /\/v1\/projects\/7\/versions\/8\/(assets|boreholes)/,
        extraFn: async () => {
            const v8 = await evaluateJson(`JSON.stringify({ version: document.querySelector('.rail-version')?.textContent || '', key: document.querySelector('[data-testid="workspace-page"]')?.dataset.contextKey || '' })`)
            const started = await navigate(`/workspace/7?version=${VERSION_ID}`)
            const back = await poll(WORKSPACE_READY, { timeout: 45000 })
            const backResult = await finishCase('version-switch-back-7', started, { requested: `/workspace/7?version=${VERSION_ID}` })
            const v7 = await evaluateJson(`JSON.stringify({ version: document.querySelector('.rail-version')?.textContent || '', key: document.querySelector('[data-testid="workspace-page"]')?.dataset.contextKey || '' })`)
            return { ok: Boolean(back) && v8.version !== v7.version && v8.key !== v7.key && backResult.javaRequestCount > 0, v8, v7, backJava: backResult.javaRequestCount }
        },
    })
    if (MODE === 'static') {
        await auditLink({
            name: 'static-remote-disabled', url: `/workspace/7?version=${VERSION_ID}&remote=1`,
            ready: WORKSPACE_READY, path: '/workspace/7', query: { version: VERSION_ID }, absentQuery: ['remote'],
            expectJava: /\/v1\/projects\/7\//,
            extraFn: async () => ({ ok: await evaluate('typeof window.__geomine') === 'undefined' }),
        })
    } else {
        await auditLink({
            name: 'dev-remote-bridge', url: `/workspace/7?version=${VERSION_ID}&remote=1`,
            ready: `document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`,
            path: '/workspace/7', query: { version: VERSION_ID },
            expectJava: /\/v1\/projects\/7\//,
            extraFn: async () => ({ ok: await evaluate('typeof window.__geomine') === 'object' }),
        })
    }

    // ---------- 3) 两尺寸主流程：工作台→资源→五项分析→统计四页→书签→白底 ----------
    const sizes = [{ name: '1920x1080', w: 1920, h: 1080 }, { name: '1280x800', w: 1280, h: 800 }]
    for (const size of sizes) {
        await setViewport(size.w, size.h)
        const flow = { size: size.name, steps: [] }
        const step = async (name, url, readyExpr, selectorText) => {
            const started = await navigate(url)
            const readyVal = await poll(readyExpr, { timeout: 60000, interval: 250 })
            await sleep(300)
            const result = await finishCase(`${size.name}:${name}`, started, { requested: url })
            await screenshot(`${size.name}-${name}`)
            const stepState = await evaluateJson(`JSON.stringify({
                overflowX: document.documentElement.scrollWidth > innerWidth,
                viewport: { w: innerWidth, h: innerHeight },
                text: ${selectorText ? `(document.querySelector(${JSON.stringify(selectorText)})?.innerText || '').slice(0, 160)` : `''`},
            })`)
            const ok = Boolean(readyVal) && result.legacyBusinessRequests.length === 0
                && result.oldWebSockets.length === 0 && result.missingTraceHeaders === 0
                && result.javaRequestCount > 0 && stepState && stepState.overflowX === false
            check(`[${size.name}] ${name} 就绪、无旧业务请求、有 Java trace/版本证据、无横向溢出`, ok,
                JSON.stringify({ url: result.url, java: result.javaRequestCount, missingTrace: result.missingTraceHeaders, overflowX: stepState?.overflowX, state: stepState?.text?.slice(0, 60) }))
            flow.steps.push({ name, url, result, state: stepState, ok })
        }
        await step('workspace-model', `/workspace/7?version=${VERSION_ID}`, WORKSPACE_READY, '.scene-badges')
        await step('analysis-section', `/workspace/7?version=${VERSION_ID}&mode=section`, `document.querySelector('.section-profile .profile-chart canvas') ? 1 : 0`, '.section-profile')
        await step('analysis-clip', `/workspace/7?version=${VERSION_ID}&mode=clip`, CLIP_READY, '.stage')
        await step('analysis-virtual', `/workspace/7?version=${VERSION_ID}&mode=virtual`, VIRTUAL_READY, '[data-testid="virtual-borehole-panel"]')
        await step('analysis-measure', `/workspace/7?version=${VERSION_ID}&mode=measure`, MEASURE_READY, '.stage')
        await step('analysis-settlement', `/workspace/7?version=${VERSION_ID}&mode=settlement`, SETTLE_READY, '.stage')
        await step('stats-mine', `/workspace/7?version=${VERSION_ID}&mode=statistics&stat=mine&scope=RESOURCE`, `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('资源总数') ? 1 : 0`, '[data-testid="statistics-panel"]')
        await step('stats-holes', `/workspace/7?version=${VERSION_ID}&mode=statistics&stat=holes&scope=RESOURCE`, `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('3268') ? 1 : 0`, '[data-testid="statistics-panel"]')
        await step('stats-strata', `/workspace/7?version=${VERSION_ID}&mode=statistics&stat=strata&scope=RESOURCE`, `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('模型构成') ? 1 : 0`, '[data-testid="statistics-panel"]')
        await step('stats-engineering', `/workspace/7?version=${VERSION_ID}&mode=statistics&stat=engineering&scope=RESOURCE`, `document.querySelector('[data-testid="statistics-panel"]') && document.body.innerText.includes('工程模型') ? 1 : 0`, '[data-testid="statistics-panel"]')

        // 书签恢复（剖面面板内正式/演示书签；测试书签由 P7b 清理）
        {
            const started = await navigate(`/workspace/7?version=${VERSION_ID}&mode=section`)
            await poll(SECTION_READY, { timeout: 60000 })
            const hasBookmark = await poll(`document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length > 0 ? 1 : 0`, { timeout: 20000 })
            let restored = false
            if (hasBookmark) {
                await evaluate(`document.querySelector('.bookmark-panel .bm-list .bm-main').click()`)
                restored = Boolean(await poll(`document.querySelector('.bookmark-panel .bm-list li.active') ? 1 : 0`, { timeout: 25000 }))
            }
            await sleep(300)
            const result = await finishCase(`${size.name}:bookmark-restore`, started, { requested: `/workspace/7?version=${VERSION_ID}&mode=section` })
            const bookmarkState = await evaluateJson(`JSON.stringify({
                count: document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length,
                active: document.querySelector('.bookmark-panel .bm-list li.active .bm-main')?.innerText || '',
                error: document.querySelector('.bookmark-panel .bm-note.warn')?.innerText || '',
            })`)
            await screenshot(`${size.name}-bookmark`)
            check(`[${size.name}] 书签列表加载${hasBookmark ? '并恢复首条' : '（当前无书签，空态）'}，全程 Java-only`,
                Boolean(hasBookmark) ? restored : false,
                JSON.stringify({ bookmarkState, java: result.javaRequestCount, legacy: result.legacyBusinessRequests.length }))
            flow.steps.push({ name: 'bookmark-restore', result, bookmarkState })
        }

        // 白底出图（仅 URL + window.geomineCapture，无页面入口）
        {
            const started = await navigate(`/thesis/7/fig5-6?version=${VERSION_ID}&clean=1&mode=section`)
            const apiReady = await poll(`typeof window.geomineCapture === 'object' ? 1 : 0`, { timeout: 30000 })
            await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, { timeout: 90000 })
            const ready = apiReady
                ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => JSON.stringify({ ok: true, value: v })).catch(e => JSON.stringify({ ok: false, code: e.code || e.name, message: e.message }))`)
                : { ok: false, code: 'NO_API' }
            let exported = { ok: false }
            if (size.name === '1920x1080' && ready.ok) {
                exported = await evaluateJson(`(async () => {
                    try {
                        const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
                        const out = await window.geomineCapture.exportPng({ revision: info.revision })
                        const bytes = new Uint8Array(await out.blob.arrayBuffer())
                        let binary = ''
                        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
                        return JSON.stringify({ ok: true, info, file: out.file, provenanceFile: out.provenanceFile, sha256: out.sha256, revision: out.revision, blobType: out.blob.type, blobSize: out.blob.size, base64: btoa(binary), provenance: out.provenance })
                    } catch (e) { return JSON.stringify({ ok: false, code: e.code || e.name, message: e.message }) }
                })()`)
                if (exported.ok) {
                    writeFileSync(path.join(EXPORT_DIR, exported.file || 'fig5-6.png'), Buffer.from(exported.base64, 'base64'))
                    writeFileSync(path.join(EXPORT_DIR, exported.provenanceFile || 'fig5-6.provenance.json'), JSON.stringify(exported.provenance, null, 2))
                    delete exported.base64
                }
            }
            await screenshot(`${size.name}-thesis-fig5-6`)
            const result = await finishCase(`${size.name}:thesis-fig5-6`, started, { requested: `/thesis/7/fig5-6?version=${VERSION_ID}&clean=1&mode=section` })
            const dom = await evaluateJson(`JSON.stringify({
                url: location.pathname + location.search,
                clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
                controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, .capture-bar, .capture-caption').length,
                debugBridge: typeof window.__geomine,
                overflowX: document.documentElement.scrollWidth > innerWidth,
            })`)
            const ok = apiReady === 1 && ready.ok && ready.value.projectId === PROJECT_ID
                && ready.value.versionId === VERSION_ID && ready.value.figureId === 'fig5-6'
                && dom.controls === 0 && dom.clean === '1' && result.legacyBusinessRequests.length === 0
                && result.missingTraceHeaders === 0
                && (size.name === '1920x1080'
                    ? exported.ok && exported.blobType === 'image/png' && exported.blobSize > 10000 && exported.provenance?.figureId === 'fig5-6'
                    : true)
            check(`[${size.name}] 白底 fig5-6 规范 URL + 脚本 API${size.name === '1920x1080' ? ' ready/exportPng 成功' : ' ready 成功'}，无入口/无旧请求`,
                ok, JSON.stringify({ ready, exported: exported.ok ? { file: exported.file, size: exported.blobSize, sha256: exported.sha256 } : exported, dom, legacy: result.legacyBusinessRequests.length, missingTrace: result.missingTraceHeaders }))
            flow.steps.push({ name: 'thesis-fig5-6', ready, exported: exported.ok ? { file: exported.file, sha256: exported.sha256, blobSize: exported.blobSize } : exported, dom })
        }
        evidence.flow.push(flow)
    }

    // ---------- 4) 汇总网络审计 ----------
    const allLegacy = evidence.routes.flatMap(r => r.legacyBusinessRequests || [])
    const allOldWs = evidence.routes.flatMap(r => r.oldWebSockets || [])
    const allWs = evidence.routes.flatMap(r => r.webSockets || [])
    const isHmr = u => { try { const p = new URL(u); return p.pathname === '/' && p.searchParams.has('token') } catch { return false } }
    const businessWs = allWs.filter(u => !isHmr(u))
    const allJava = evidence.routes.reduce((n, r) => n + (r.javaRequestCount || 0), 0)
    const allMissingTrace = evidence.routes.reduce((n, r) => n + (r.missingTraceHeaders || 0), 0)
    const allUnanswered = evidence.routes.reduce((n, r) => n + (r.unansweredJavaRequests || 0), 0)
    check('全程零 /api Python、零 /static/models、零 /data、零旧 WS、零 fixture/v2-mock 请求',
        allLegacy.length === 0 && allOldWs.length === 0 && businessWs.length === 0,
        JSON.stringify({ legacy: allLegacy.length, oldWs: allOldWs.length, businessWs, hmrWs: allWs.filter(isHmr).length }))
    check('所有已返回的 /java-api/v1 响应带 Java trace 证据（X-Trace-Id）',
        allJava > 0 && allMissingTrace === 0, JSON.stringify({ allJava, allMissingTrace, unanswered: allUnanswered }))
    evidence.networkSummary = {
        totalJavaRequests: allJava,
        missingTraceHeaders: allMissingTrace,
        unansweredJavaRequests: allUnanswered,
        legacyBusinessRequests: allLegacy,
        oldWebSockets: allOldWs,
        webSocketSummary: { total: allWs.length, hmr: allWs.filter(isHmr).length, business: businessWs, urls: [...new Set(allWs)] },
    }
    evidence.consoleErrors = pageErrors
} catch (error) {
    console.error('P7 审计异常：', error)
    exitCode = 2
    evidence.error = String(error?.stack || error)
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
    evidence.finishedAt = new Date().toISOString()
    evidence.checks = checks
    writeFileSync(OUT, JSON.stringify(evidence, null, 2))
    const failed = checks.filter(item => !item.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}  -> ${OUT}`)
    if (failed.length) exitCode = exitCode || 1
    process.exitCode = exitCode
}
