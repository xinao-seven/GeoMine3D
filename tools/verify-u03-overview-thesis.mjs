/**
 * U03 → P6 冒烟：工作台统计（原总览有效场景）+ 白底出图 fig5-4 ~ fig5-7。
 *
 * 旧 OverviewView 大屏与发布动态已移除；本脚本按当前实现验证：
 * - /workspace/{p}?mode=statistics 的 4 KPI / 2 直方图（真实 Java 同版本 + 来源切换）；
 * - /thesis/{p}/fig5-4 ~ fig5-7 白底舞台与 fig5-6 双请求导出（3840×2160 PNG + provenance）；
 * - 干净模式无控制条、旧 fig5-8 转沉陷；
 * - fig5-5 fixed measurement.ts 读数约 8242.045 m、fig5-7 同版本虚拟孔层柱。
 *
 * 前置：Java 18080（project 7 / version 7）与交付前端 5185 运行中。
 * 运行：node tools/verify-u03-overview-thesis.mjs
 * 产物：docs/v2-p6/u03/（截图、exports、u03-verify-evidence.json）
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
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6', 'u03')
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
function pngSize(file) {
    const bytes = readFileSync(file)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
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
        body: JSON.stringify({ username: 'admin', password: 'Admin@12345' }),
    })).json()
    const token = login.data.accessToken
    const response = await fetch(`${JAVA}${pathname}`, { headers: { Authorization: `Bearer ${token}` } })
    return (await response.json()).data
}

try {
    const assets = await javaData(`/projects/${PROJECT}/versions/${VERSION}/assets`)
    const holes = await javaData(`/projects/${PROJECT}/versions/${VERSION}/boreholes`)
    const segments = holes.reduce((sum, hole) => sum + hole.segments.length, 0)
    check('Java 独立复算统计样本 = 8 / 8 / 12 / 268',
        assets.length === 8 && new Set(assets.map(a => a.name)).size === 8
        && holes.length === 12 && segments === 268,
        `${assets.length}/${new Set(assets.map(a => a.name)).size}/${holes.length}/${segments}`)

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
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true })

    // 1. 工作台统计（原总览）
    await navigate(`${BASE}/workspace/${PROJECT}?version=${VERSION}&mode=statistics&remote=1`)
    const statsReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loading !== '1' && p.dataset.assetsCount === '8' ? 1 : 0
    })()`, 60000)
    const stats = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            assets: p?.dataset.assetsCount, layers: p?.dataset.layersCount,
            holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount,
            thicknessTotal: p?.dataset.thicknessBinTotal, thicknessValid: p?.dataset.thicknessValid,
            elevationTotal: p?.dataset.elevationBinTotal, elevationValid: p?.dataset.elevationValid,
            canvases: p?.querySelectorAll('canvas').length,
            nav: document.querySelectorAll('[data-testid="statistics-nav"] [data-nav]').length,
            controls: Boolean(document.querySelector('[data-testid="statistics-controls"]')),
        }
    })()`)
    check('统计模块可直达并显示 8 / 8 / 12 / 268 与 2 张直方图',
        statsReady === 1 && stats.assets === '8' && stats.layers === '8'
        && stats.holes === '12' && stats.segments === '268'
        && stats.thicknessTotal === stats.thicknessValid && stats.elevationTotal === stats.elevationValid
        && stats.canvases >= 2 && stats.nav === 5 && stats.controls,
        JSON.stringify(stats))
    await shot('u03-verify-stats')
    // 来源切全量实测
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('.stat-controls .el-radio-button')].find(el => el.textContent.includes('全量实测'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click(); return true
    })()`)
    const resource = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.source === 'RESOURCE' && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, 30000)
    check('统计来源可切到全量实测 182 孔 / 3268 段', resource === 1,
        await evaluate(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.segmentsCount`))

    // 2. 白底 fig5-6
    network.section.length = 0
    network.corridor.length = 0
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}`)
    const ready56 = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 180000)
    check('fig5-6 白底页面就绪', ready56 === 1)
    const bg = await evaluate(`getComputedStyle(document.querySelector('.paper-canvas')).backgroundColor`)
    check('fig5-6 画布纯白', bg === 'rgb(255, 255, 255)', bg)
    check('fig5-6 发同一冻结快照的两路 POST（section + section-boreholes）',
        network.section.length === 1 && network.corridor.length === 1 && network.section[0] === network.corridor[0],
        `${network.section.length}/${network.corridor.length}`)
    await shot('u03-verify-fig5-6')
    await evaluate(`document.querySelector('[data-testid="thesis-export"]')?.click()`)
    const deadline = Date.now() + 90000
    let files = []
    while (Date.now() < deadline) {
        files = readdirSync(DOWNLOAD_DIR)
        if (files.some(name => name.endsWith('.png')) && files.some(name => name.endsWith('.provenance.json'))) break
        await sleep(250)
    }
    const png = files.find(name => name.endsWith('.png'))
    const provName = files.find(name => name.endsWith('.provenance.json'))
    check('fig5-6 导出 PNG + provenance 伴随文件', Boolean(png && provName), files.join(', '))
    if (png && provName) {
        const pngPath = path.join(DOWNLOAD_DIR, png)
        const prov = JSON.parse(readFileSync(path.join(DOWNLOAD_DIR, provName), 'utf8'))
        const size = pngSize(pngPath)
        const hash = sha256(pngPath)
        check('fig5-6 PNG 为 3840×2160 且 SHA-256 与 provenance 对应',
            size.width === 3840 && size.height === 2160 && prov.output.sha256 === hash
            && prov.figureId === 'fig5-6' && prov.versionId === VERSION,
            JSON.stringify({ size, hash: hash.slice(0, 16), prov: prov.output.sha256.slice(0, 16) }))
        check('fig5-6 provenance 记录双请求、A/B、机位与 8/27 环',
            prov.section?.dualRequest === true
            && prov.section?.a?.x === 37421672.485 && prov.section?.b?.x === 37434472.485
            && prov.section?.objects === 8 && prov.section?.rings === 27
            && prov.camera === null && prov.displayZScale === 20
            && Array.isArray(prov.visibleLayers) && prov.visibleLayers.length === 8,
            JSON.stringify({ a: prov.section?.a, objects: prov.section?.objects, rings: prov.section?.rings }))
    }

    // 3. 干净模式
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=1`)
    const clean = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('.paper-canvas')
        return {
            clean: page?.dataset.clean,
            hasBar: Boolean(document.querySelector('.capture-bar')),
            hasCaption: Boolean(document.querySelector('.capture-caption')),
            background: canvas ? getComputedStyle(canvas).backgroundColor : null,
        }
    })()`)
    check('干净模式无控制条/图注且画布纯白',
        clean.clean === '1' && !clean.hasBar && !clean.hasCaption && clean.background === 'rgb(255, 255, 255)',
        JSON.stringify(clean))
    await shot('u03-verify-fig5-6-clean')

    // 4. 其余三维预设
    for (const figure of [
        { id: 'fig5-4', expect: '.model-stage canvas' },
        { id: 'fig5-5', expect: '[data-testid="measure-overlay"]' },
        { id: 'fig5-7', expect: '[data-testid="virtual-inset"]' },
    ]) {
        await navigate(`${BASE}/thesis/${PROJECT}/${figure.id}?version=${VERSION}`)
        const ready = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 180000)
        const dom = await evaluateJson(`(() => ({
            bg: getComputedStyle(document.querySelector('.paper-canvas')).backgroundColor,
            target: Boolean(document.querySelector(${JSON.stringify(figure.expect)})),
            body: document.body.innerText,
            legend: document.querySelectorAll('.paper-legend .legend-item').length,
        }))()`)
        const specific = figure.id === 'fig5-5'
            ? dom.body.includes('8242.045 m')
            : figure.id === 'fig5-7' ? dom.body.includes('煤3-1') && dom.body.includes('版本 7') : true
        check(`${figure.id} 白底预设就绪且图元/读数正确`,
            ready === 1 && dom.bg === 'rgb(255, 255, 255)' && dom.target && dom.legend === 8 && specific,
            JSON.stringify({ bg: dom.bg, target: dom.target, legend: dom.legend, specific }))
        await shot(`u03-verify-${figure.id}`)
    }

    // 5. 旧 fig5-8 → 同版本沉陷
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-8?version=${VERSION}`)
    const redirected = await poll(`location.pathname === '/workspace/${PROJECT}' && location.search.includes('mode=settlement') ? 1 : 0`, 20000)
    check('旧 fig5-8 深链转同版本工作台沉陷模块', redirected === 1,
        await evaluate('location.pathname + location.search'))

    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
} catch (error) {
    check('U03 冒烟脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}

const failed = results.filter(item => !item.ok)
console.log(`\n===== U03(P6) 冒烟：${failed.length ? `${failed.length} FAIL` : '全部 PASS'} (${results.length - failed.length}/${results.length}) =====`)
writeFileSync(path.join(OUT_DIR, 'u03-verify-evidence.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), base: BASE, java: JAVA, projectId: PROJECT, versionId: VERSION,
    results, pageErrors,
}, null, 2))
if (failed.length) process.exitCode = 1
