/**
 * U03 → P6f 冒烟：工作台统计 + 白底访问契约（规范 URL + window.geomineCapture）。
 *
 * 旧 OverviewView 大屏与发布动态已移除；白底旧按钮/标签/导出按钮/clean 切换已删除。
 * 本脚本按当前实现验证：
 * - /workspace/7?version=7&mode=statistics 默认全量实测 182 孔 / 3268 段，可切冻结 12 / 268；
 * - 规范 URL /thesis/7/fig5-6?version=7&clean=1&mode=section 直开：无控件、无调试桥，
 *   window.geomineCapture.ready()/exportPng() 返回 Blob + provenance，保存后核 3840×2160 与哈希；
 * - clean=0 只读图注/状态；其余 fig5-4/5-5/5-7 规范直开与图元/读数；
 * - 旧 fig5-8 回同版本沉陷工具且不创建导出对象。
 *
 * 前置：Java 18080（project 7 / version 7）与交付前端 5185 运行中。
 * 运行：node tools/verify-u03-overview-thesis.mjs
 * 产物：docs/v2-p6-redesign/p6f/u03/（截图、exports、u03-verify-evidence.json）
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.U03_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U03_CDP_PORT || 9346)
const BASE = process.env.U03_BASE || 'http://localhost:5185'
const JAVA = process.env.U03_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT = process.env.U03_PROJECT_ID || '7'
const VERSION = process.env.U03_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.U03_OUT_DIR || path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6f', 'u03')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'exports')

rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const results = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    results.push({ name, ok: Boolean(ok), detail })
}
function sha256(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function sha256Buffer(buffer) {
    return createHash('sha256').update(buffer).digest('hex')
}

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const network = { section: [], corridor: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回：${expression.slice(0, 100)}`)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result?.value
}
const evaluateJson = async expr => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expr})))()`))
async function poll(expr, timeout = 40000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航中 */ }
        await sleep(200)
    }
    return null
}
async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, 20000)
    await sleep(500)
}
async function shot(name) {
    const image = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(image.data, 'base64'))
}

async function javaData(pathname) {
    const login = await (await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })).json()
    const token = login.data.accessToken
    const response = await fetch(`${JAVA}${pathname}`, { headers: { Authorization: `Bearer ${token}` } })
    return (await response.json()).data
}

async function waitForCaptureApi(timeout = 30000) {
    return poll(`typeof window.geomineCapture === 'object' && window.geomineCapture ? 1 : 0`, timeout)
}

async function exportViaApi() {
    const raw = await evaluate(`(async () => {
        try {
            const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
            const out = await window.geomineCapture.exportPng({ revision: info.revision })
            const bytes = new Uint8Array(await out.blob.arrayBuffer())
            let binary = ''
            const chunk = 0x8000
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
            }
            return JSON.stringify({
                ok: true, info, file: out.file, provenanceFile: out.provenanceFile,
                sha256: out.sha256, blobType: out.blob.type, blobSize: out.blob.size,
                base64: btoa(binary), provenance: out.provenance,
            })
        } catch (error) {
            return JSON.stringify({ ok: false, code: error.code || error.name, message: error.message })
        }
    })()`)
    return JSON.parse(raw)
}

try {
    const assets = await javaData(`/projects/${PROJECT}/versions/${VERSION}/assets`)
    const snapshotHoles = await javaData(`/projects/${PROJECT}/versions/${VERSION}/boreholes`)
    const resourceHoles = await javaData(`/projects/${PROJECT}/versions/${VERSION}/boreholes?scope=RESOURCE`)
    const snapshotSegments = snapshotHoles.reduce((sum, hole) => sum + hole.segments.length, 0)
    const resourceSegments = resourceHoles.reduce((sum, hole) => sum + hole.segments.length, 0)
    check('Java 独立复算统计样本 = 8/8 冻结 12/268 与全量 182/3268',
        assets.length === 8 && new Set(assets.map(a => a.name)).size === 8
        && snapshotHoles.length === 12 && snapshotSegments === 268
        && resourceHoles.length === 182 && resourceSegments === 3268,
        `${assets.length}/${snapshotHoles.length}/${snapshotSegments}/${resourceHoles.length}/${resourceSegments}`)

    await sleep(1500)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    ws = new WebSocket(tabs.find(item => item.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
            return
        }
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'exception')
        }
        if (message.method === 'Network.requestWillBeSent') {
            const request = message.params.request
            const url = request.url.split('?')[0]
            if (request.method === 'POST' && /\/analysis\/section$/.test(url)) network.section.push(request.postData)
            if (request.method === 'POST' && /\/analysis\/section-boreholes$/.test(url)) network.corridor.push(request.postData)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    // 1. 工作台统计（P6b 默认全量实测；可切冻结）
    await navigate(`${BASE}/workspace/${PROJECT}?version=${VERSION}&mode=statistics&remote=1`)
    const statsReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loading !== '1' && p.dataset.assetsCount === '8' && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, 60000)
    const stats = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            view: p?.dataset.view, source: p?.dataset.source,
            assets: p?.dataset.assetsCount, layers: p?.dataset.layersCount,
            holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount,
            thicknessTotal: p?.dataset.thicknessBinTotal, thicknessValid: p?.dataset.thicknessValid,
            elevationTotal: p?.dataset.elevationBinTotal, elevationValid: p?.dataset.elevationValid,
            canvases: p?.querySelectorAll('canvas').length,
            nav: document.querySelectorAll('[data-testid="statistics-nav"] [data-nav]').length,
            controls: Boolean(document.querySelector('[data-testid="statistics-controls"]')),
        }
    })()`)
    check('统计模块默认矿区概况（全量实测 182 孔 / 3268 段、四视图导航与右栏）',
        statsReady === 1 && stats.view === 'mine' && stats.source === 'RESOURCE'
        && stats.assets === '8' && stats.layers === '8'
        && stats.holes === '182' && stats.segments === '3268'
        && stats.nav === 4 && stats.controls,
        JSON.stringify(stats))
    await shot('u03-verify-stats')
    await evaluate(`document.querySelector('[data-testid="stat-nav-holes"]')?.click(); 1`)
    const holesReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'holes' && p.dataset.loading !== '1' && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, 30000)
    const holesStats = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            thicknessTotal: p?.dataset.thicknessBinTotal, thicknessValid: p?.dataset.thicknessValid,
            elevationTotal: p?.dataset.elevationBinTotal, elevationValid: p?.dataset.elevationValid,
            canvases: p?.querySelectorAll('canvas').length,
        }
    })()`)
    check('钻孔与层段视图：分箱合计 = 有效样本且两张直方图渲染',
        holesReady === 1 && holesStats.thicknessTotal === holesStats.thicknessValid
        && holesStats.elevationTotal === holesStats.elevationValid && holesStats.canvases >= 2,
        JSON.stringify(holesStats))
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')].find(el => el.textContent.includes('冻结快照'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click(); return true
    })()`)
    const snapshotReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.source === 'SNAPSHOT' && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268' ? 1 : 0
    })()`, 30000)
    check('统计来源可切到冻结快照 12 孔 / 268 段', snapshotReady === 1)

    // 2. 白底 fig5-6：规范 URL 直开 + 脚本 API 导出
    network.section.length = 0
    network.corridor.length = 0
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=1&mode=section`)
    const api56 = await waitForCaptureApi(30000)
    const ready56 = api56 === 1
        ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => ({ ok: true, value: v })).catch(e => ({ ok: false, code: e.code || e.name, message: e.message }))`)
        : { ok: false }
    const dom56 = await evaluateJson(`(() => ({
        url: location.pathname + location.search,
        clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        canvasW: document.querySelector('[data-testid="paper-canvas"]')?.offsetWidth,
        canvasH: document.querySelector('[data-testid="paper-canvas"]')?.offsetHeight,
        bg: getComputedStyle(document.querySelector('[data-testid="paper-canvas"]')).backgroundColor,
        controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] input, [data-testid="thesis-page"] [role="button"], .capture-bar, .bar-chips, .capture-caption').length,
        debugBridge: typeof window.__geomine,
    }))()`)
    check('fig5-6 规范 URL 直开：ready() 锁定上下文、clean=1 纯白 1920×1080 无控件',
        ready56.ok && ready56.value.figureId === 'fig5-6' && ready56.value.versionId === VERSION
        && dom56.url === `/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=1&mode=section`
        && dom56.clean === '1' && dom56.canvasW === 1920 && dom56.canvasH === 1080
        && dom56.bg === 'rgb(255, 255, 255)' && dom56.controls === 0 && dom56.debugBridge === 'undefined',
        JSON.stringify({ ready56, dom56 }))
    check('fig5-6 发同一冻结快照的两路 POST（section + section-boreholes）',
        network.section.length === 1 && network.corridor.length === 1 && network.section[0] === network.corridor[0],
        `${network.section.length}/${network.corridor.length}`)
    await shot('u03-verify-fig5-6')
    const payload = await exportViaApi()
    const pngPath = payload.ok ? path.join(DOWNLOAD_DIR, payload.file) : ''
    const provPath = payload.ok ? path.join(DOWNLOAD_DIR, payload.provenanceFile) : ''
    if (payload.ok) {
        writeFileSync(pngPath, Buffer.from(payload.base64, 'base64'))
        writeFileSync(provPath, JSON.stringify(payload.provenance, null, 2))
    }
    const bytes = payload.ok ? readFileSync(pngPath) : Buffer.alloc(0)
    const size = { width: bytes.length >= 24 ? bytes.readUInt32BE(16) : 0, height: bytes.length >= 24 ? bytes.readUInt32BE(20) : 0 }
    const hash = payload.ok ? sha256(pngPath) : ''
    check('fig5-6 exportPng 返回 PNG Blob + provenance，保存文件 3840×2160 且 SHA-256 对应',
        payload.ok && payload.blobType === 'image/png' && payload.blobSize === bytes.length
        && payload.provenanceFile === payload.file.replace(/\.png$/, '.provenance.json')
        && size.width === 3840 && size.height === 2160
        && hash === payload.sha256 && payload.sha256 === payload.provenance?.output?.sha256
        && sha256Buffer(bytes) === hash,
        JSON.stringify({ ok: payload.ok, error: payload.message, size, hash: hash.slice(0, 16), prov: String(payload.provenance?.output?.sha256 || '').slice(0, 16) }))
    const prov = payload.provenance || {}
    check('fig5-6 provenance 记录双请求、A/B、机位/投影、来源哈希与 8/27 环 + 走廊 16/305',
        payload.ok && prov.figureId === 'fig5-6' && prov.projectId === PROJECT && prov.versionId === VERSION
        && prov.camera === null && prov.projection?.type === '2d'
        && prov.section?.dualRequest === true
        && prov.section?.a?.x === 37421672.485 && prov.section?.b?.x === 37434472.485
        && prov.section?.objects === 8 && prov.section?.rings === 27
        && prov.analysis?.corridor?.resultSummary?.holeCount === 16
        && prov.analysis?.corridor?.resultSummary?.segmentCount === 305
        && /^[0-9a-f]{64}$/.test(String(prov.analysis?.section?.responseSha256 || ''))
        && /^[0-9a-f]{64}$/.test(String(prov.analysis?.corridor?.responseSha256 || ''))
        && prov.boreholeInput?.scope === 'RESOURCE'
        && typeof prov.boreholeInput?.sourceVersionId === 'string'
        && Array.isArray(prov.requests) && prov.requests.length > 0
        && Array.isArray(prov.visibleLayers) && prov.visibleLayers.length === 8,
        JSON.stringify({ a: prov.section?.a, objects: prov.section?.objects, rings: prov.section?.rings, corridor: prov.analysis?.corridor?.resultSummary }))

    // 3. clean=0 只读图注与状态
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=0&mode=section`)
    await waitForCaptureApi(30000)
    await poll(`document.querySelector('[data-testid="thesis-status"]') ? 1 : 0`, 60000)
    const clean = await evaluateJson(`(() => ({
        clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        hasBar: Boolean(document.querySelector('.capture-bar')),
        hasCaption: Boolean(document.querySelector('[data-testid="thesis-caption"]')),
        status: document.querySelector('[data-testid="thesis-status"]')?.textContent?.trim() || '',
        controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] [role="button"]').length,
        background: getComputedStyle(document.querySelector('[data-testid="paper-canvas"]')).backgroundColor,
        overflowX: document.documentElement.scrollWidth > innerWidth,
    }))()`)
    check('clean=0 无工具条/按钮，仅只读图注与状态且画布纯白',
        clean.clean === '0' && !clean.hasBar && clean.hasCaption && clean.status.includes('就绪')
        && clean.controls === 0 && clean.background === 'rgb(255, 255, 255)' && !clean.overflowX,
        JSON.stringify(clean))
    await shot('u03-verify-fig5-6-clean0')

    // 4. 其余三维预设（规范直开 + 脚本 API ready + clean=1 无控件）
    for (const figure of [
        { id: 'fig5-4', expect: '.model-stage canvas' },
        { id: 'fig5-5', expect: '[data-testid="measure-overlay"]' },
        { id: 'fig5-7', expect: '[data-testid="virtual-inset"]' },
    ]) {
        await navigate(`${BASE}/thesis/${PROJECT}/${figure.id}?version=${VERSION}&clean=1&mode=section`)
        await waitForCaptureApi(30000)
        const ready = await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => ({ ok: true, value: v })).catch(e => ({ ok: false, code: e.code || e.name, message: e.message }))`)
        const dom = await evaluateJson(`(() => ({
            bg: getComputedStyle(document.querySelector('[data-testid="paper-canvas"]')).backgroundColor,
            target: Boolean(document.querySelector(${JSON.stringify(figure.expect)})),
            body: document.body.innerText,
            legend: document.querySelectorAll('.paper-legend .legend-item').length,
            controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, .capture-bar, .capture-caption').length,
            debugBridge: typeof window.__geomine,
        }))()`)
        const specific = figure.id === 'fig5-5'
            ? dom.body.includes('8242.045 m')
            : figure.id === 'fig5-7' ? dom.body.includes('煤3-1') && dom.body.includes('版本 7') : true
        check(`${figure.id} 规范直开就绪、纯白无控件且图元/读数正确`,
            ready.ok && ready.value.figureId === figure.id
            && dom.bg === 'rgb(255, 255, 255)' && dom.target && dom.legend === 8
            && dom.controls === 0 && dom.debugBridge === 'undefined' && specific,
            JSON.stringify({ ready: ready.ok, bg: dom.bg, target: dom.target, legend: dom.legend, controls: dom.controls, specific }))
        await shot(`u03-verify-${figure.id}`)
    }

    // 5. 旧 fig5-8 → 同版本沉陷，且不创建导出对象
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-8?version=${VERSION}`)
    const redirected = await poll(`location.pathname === '/workspace/${PROJECT}' && location.search.includes('version=${VERSION}') && location.search.includes('mode=settlement') ? 1 : 0`, 20000)
    check('旧 fig5-8 深链转同版本工作台沉陷模块且不创建导出对象',
        redirected === 1 && await evaluate(`typeof window.geomineCapture === 'undefined'`) === true,
        await evaluate('location.pathname + location.search'))

    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
} catch (error) {
    check('U03 冒烟脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}

const failed = results.filter(item => !item.ok)
console.log(`\n===== U03(P6f) 冒烟：${failed.length ? `${failed.length} FAIL` : '全部 PASS'} (${results.length - failed.length}/${results.length}) =====`)
writeFileSync(path.join(OUT_DIR, 'u03-verify-evidence.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), base: BASE, java: JAVA, projectId: PROJECT, versionId: VERSION,
    results, pageErrors, exports: readdirSync(DOWNLOAD_DIR),
}, null, 2))
if (failed.length) process.exitCode = 1
