/**
 * 第五章 V2 · P6 验收：P6b 四视图统计 + 白底出图（fig5-4 ~ fig5-7）+ provenance + 帧序列。
 *
 * 前置：Java 18080（project 7 / version 7 + version 8）与交付前端 5185 运行中
 *       （`npm run dev:java -- --port 5185 --strictPort`）。
 * 运行：node tools/verify-v2-p6.mjs
 * 产物：docs/v2-p6-redesign/p6-regression/（截图、exports PNG/provenance/manifest、p6-evidence.json）
 *
 * P6b 口径：统计默认 stat=mine / scope=RESOURCE（全量实测 182 孔 / 3268 段）；
 * 冻结快照 12 / 268 需显式切换。四视图互斥渲染，旧节点随 v-if 卸载。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6_CDP_PORT || 9376)
const BASE = process.env.P6_BASE || 'http://localhost:5185'
const JAVA = process.env.P6_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P6_PROJECT_ID || '7'
const VERSION_ID = process.env.P6_VERSION_ID || '7'
const OTHER_VERSION_ID = process.env.P6_OTHER_VERSION_ID || '8'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.P6_OUT_DIR || path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6-regression')
const EXPORT_DIR = path.join(OUT_DIR, 'exports')
const FRAME_DIR = path.join(OUT_DIR, 'frames')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
    return Boolean(ok)
}

rmSync(EXPORT_DIR, { recursive: true, force: true })
rmSync(FRAME_DIR, { recursive: true, force: true })
mkdirSync(EXPORT_DIR, { recursive: true })
mkdirSync(FRAME_DIR, { recursive: true })

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const network = { all: [], section: [], corridor: [], virtual: [], assetsFile: [] }
const downloadEvents = []

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) {
        throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 240)}`)
    }
    return result.result?.value
}
const evaluateJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
async function poll(expression, { timeout = 40000, interval = 180 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航/上下文切换中 */ }
        await sleep(interval)
    }
    return null
}
async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
}
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}
async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 30000 })
    await sleep(400)
}

// ==================== Java 独立复算 ====================
let token = ''
async function login() {
    const response = await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'Admin@12345' }),
    })
    const body = await response.json()
    token = body.data.accessToken
    return token
}
async function javaGet(pathname) {
    const response = await fetch(`${JAVA}${pathname}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`Java GET ${pathname} HTTP ${response.status}`)
    return (await response.json()).data
}
function independentStats(assets, boreholes) {
    const nonGeo = new Set(['roadway', 'roadways', 'workingFace', 'working_face', 'workingFaces', 'working_faces', 'auxiliary', 'settlement', 'settlementfield', 'settlement_field'])
    const strata = (assets ?? []).filter(asset => !nonGeo.has(String(asset.kind)))
    const layers = new Set(strata.map(asset => asset.layerCode || asset.name || asset.code || `unidentified:${asset.id}`)).size
    let segments = 0
    const thickness = []
    let thicknessMissing = 0
    let negative = 0
    let zero = 0
    for (const hole of boreholes ?? []) {
        for (const seg of hole.segments ?? []) {
            segments += 1
            const top = seg.topDepthM === null || seg.topDepthM === undefined || seg.topDepthM === '' ? NaN : Number(seg.topDepthM)
            const bottom = seg.bottomDepthM === null || seg.bottomDepthM === undefined || seg.bottomDepthM === '' ? NaN : Number(seg.bottomDepthM)
            if (Number.isFinite(top) && Number.isFinite(bottom)) {
                const diff = bottom - top
                if (diff < 0) negative += 1
                else {
                    thickness.push(diff)
                    if (diff === 0) zero += 1
                }
            } else thicknessMissing += 1
        }
    }
    const collar = []
    let collarMissing = 0
    for (const hole of boreholes ?? []) {
        const z = hole.collarZM === null || hole.collarZM === undefined || hole.collarZM === '' ? NaN : Number(hole.collarZM)
        if (Number.isFinite(z)) collar.push(z)
        else collarMissing += 1
    }
    return {
        strataObjects: strata.length,
        strataLayers: layers,
        boreholes: (boreholes ?? []).length,
        segments,
        thicknessValid: thickness.length,
        thicknessMissing,
        thicknessNegative: negative,
        thicknessZero: zero,
        thicknessMin: thickness.length ? Math.min(...thickness) : null,
        thicknessMax: thickness.length ? Math.max(...thickness) : null,
        collarValid: collar.length,
        collarMissing,
        collarMin: collar.length ? Math.min(...collar) : null,
        collarMax: collar.length ? Math.max(...collar) : null,
    }
}

// ==================== PNG 验证（Pillow 解码） ====================
function sha256File(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function inspectPng(file) {
    const script = `
import json, sys, hashlib
from PIL import Image
p = sys.argv[1]
im = Image.open(p)
im.load()
rgb = im.convert('RGB')
w, h = im.size
corners = [rgb.getpixel((0,0)), rgb.getpixel((w-1,0)), rgb.getpixel((0,h-1)), rgb.getpixel((w-1,h-1))]
small = rgb.resize((96, 54))
colors = len(small.getcolors(maxcolors=100000))
white = sum(1 for c in small.getdata() if c[0] > 250 and c[1] > 250 and c[2] > 250)
print(json.dumps({"width": w, "height": h, "mode": im.mode, "corners": corners, "colors": colors, "whiteRatio": white / (96*54), "sha256": hashlib.sha256(open(p,'rb').read()).hexdigest()}))
`
    const result = spawnSync('python', ['-c', script, file], { encoding: 'utf8' })
    if (result.status !== 0) return { error: result.stderr || result.stdout }
    return JSON.parse(result.stdout.trim())
}

// ==================== 下载等待 ====================
async function waitDownload(test, { timeout = 60000, interval = 200, dir = EXPORT_DIR } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const files = readdirSync(dir)
        const found = files.filter(test)
        if (found.length) return found
        await sleep(interval)
    }
    return readdirSync(dir).filter(test)
}
function clearDir(dir) {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { force: true })
}

// ==================== 统计注入（CDP Fetch 拦截） ====================
let injectionMode = null
let injectionAssets = []
let slowResolve = null
const fetchHandled = []

async function fulfillJson(requestId, status, payload) {
    await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
    })
}
async function handleRequestPaused(params) {
    const { requestId, request } = params
    const url = new URL(request.url)
    const isAssets = url.pathname.endsWith(`/versions/${VERSION_ID}/assets`)
    const isBoreholes = url.pathname.endsWith(`/versions/${VERSION_ID}/boreholes`)
    fetchHandled.push({ url: request.url, mode: injectionMode })
    try {
        if (!injectionMode) {
            await send('Fetch.continueRequest', { requestId })
            return
        }
        const mode = injectionMode
        if (mode === 'auxiliaryAssets') {
            if (isAssets) {
                const aux = [
                    { ...injectionAssets[0], id: '9901', code: 'roadways', layerIndex: 101, name: '巷道（辅助资产）', kind: 'roadway' },
                    { ...injectionAssets[0], id: '9902', code: 'working_faces', layerIndex: 102, name: '工作面（辅助资产）', kind: 'workingFace' },
                ]
                await fulfillJson(requestId, 200, { data: [...injectionAssets, ...aux] })
                return
            }
        }
        if (mode === 'emptyArrays') {
            if (isAssets) { await fulfillJson(requestId, 200, { data: [] }); return }
            if (isBoreholes) { await fulfillJson(requestId, 200, { data: [] }); return }
        }
        if (mode === 'zeroMissing') {
            if (isBoreholes && !url.search.includes('scope=RESOURCE')) {
                const mock = [
                    {
                        id: 'm1', modelVersionId: VERSION_ID, code: 'M1', name: 'M1', xM: 0, yM: 0,
                        collarZM: 0, totalDepthM: 20, sourceRef: 'inject',
                        segments: [
                            { id: 'ms1', boreholeId: 'm1', sequenceNo: 1, layerName: '层A', topDepthM: 10, bottomDepthM: 10, thicknessM: 0, topElevationM: 0, bottomElevationM: 0, colorHex: '#888888', sourceRef: 'inject' },
                            { id: 'ms2', boreholeId: 'm1', sequenceNo: 2, layerName: '层B', topDepthM: 5, bottomDepthM: 15, thicknessM: 10, topElevationM: 0, bottomElevationM: 0, colorHex: '#888888', sourceRef: 'inject' },
                        ],
                    },
                    {
                        id: 'm2', modelVersionId: VERSION_ID, code: 'M2', name: 'M2', xM: 1, yM: 1,
                        collarZM: null, totalDepthM: 2, sourceRef: 'inject',
                        segments: [
                            { id: 'ms3', boreholeId: 'm2', sequenceNo: 1, layerName: '层C', topDepthM: 2, bottomDepthM: null, thicknessM: 0, topElevationM: 0, bottomElevationM: 0, colorHex: '#888888', sourceRef: 'inject' },
                        ],
                    },
                ]
                await fulfillJson(requestId, 200, { data: mock })
                return
            }
        }
        if (mode === 'assets5xx') {
            if (isAssets) {
                await fulfillJson(requestId, 500, { code: 'INJECTED_500', message: '注入资产 500', traceId: 'inject-assets-500' })
                return
            }
        }
        if (mode === 'boreholes5xx') {
            if (isBoreholes) {
                await fulfillJson(requestId, 500, { code: 'INJECTED_500', message: '注入钻孔 500', traceId: 'inject-holes-500' })
                return
            }
        }
        if (mode === 'slowSnapshot' || mode === 'slowAll') {
            if (isBoreholes && (mode === 'slowAll' || !url.search.includes('scope=RESOURCE'))) {
                await sleep(1600)
                if (mode === 'slowSnapshot') {
                    const mock = [{
                        id: 'slow1', modelVersionId: VERSION_ID, code: 'SLOW', name: 'SLOW', xM: 0, yM: 0,
                        collarZM: 100, totalDepthM: 10, sourceRef: 'inject',
                        segments: [{ id: 'ss1', boreholeId: 'slow1', sequenceNo: 1, layerName: '层X', topDepthM: 0, bottomDepthM: 10, thicknessM: 10, topElevationM: 100, bottomElevationM: 90, colorHex: '#888888', sourceRef: 'inject' }],
                    }]
                    await fulfillJson(requestId, 200, { data: mock })
                    return
                }
            }
        }
        await send('Fetch.continueRequest', { requestId })
    } catch (error) {
        console.log('[fetch handler error]', error)
        try { await send('Fetch.continueRequest', { requestId }) } catch { /* ignore */ }
    }
}

// ==================== 统计 DOM 读取 ====================
const statsDomExpr = `(() => {
    const p = document.querySelector('[data-testid="statistics-panel"]')
    if (!p) return null
    return {
        view: p.dataset.view,
        title: document.querySelector('[data-testid="stat-view-title"]')?.textContent?.trim() || '',
        activeNav: [...document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]')].map(el => el.dataset.stat).join(','),
        source: p.dataset.source,
        unit: p.dataset.unit,
        binCount: Number(p.dataset.binCount),
        loading: p.dataset.loading,
        assets: p.dataset.assetsCount,
        layers: p.dataset.layersCount,
        holes: p.dataset.boreholesCount,
        segments: p.dataset.segmentsCount,
        thicknessValid: Number(p.dataset.thicknessValid),
        thicknessMissing: Number(p.dataset.thicknessMissing),
        thicknessBinTotal: Number(p.dataset.thicknessBinTotal),
        thicknessBins: JSON.parse(p.dataset.thicknessBins || '[]'),
        thicknessMin: p.dataset.thicknessMin === '' ? null : Number(p.dataset.thicknessMin),
        thicknessMax: p.dataset.thicknessMax === '' ? null : Number(p.dataset.thicknessMax),
        elevationValid: Number(p.dataset.elevationValid),
        elevationMissing: Number(p.dataset.elevationMissing),
        elevationBinTotal: Number(p.dataset.elevationBinTotal),
        elevationBins: JSON.parse(p.dataset.elevationBins || '[]'),
        elevationMin: p.dataset.elevationMin === '' ? null : Number(p.dataset.elevationMin),
        elevationMax: p.dataset.elevationMax === '' ? null : Number(p.dataset.elevationMax),
        canvases: p.querySelectorAll('canvas').length,
        assetsError: Boolean(p.querySelector('[data-testid="stat-assets-error"]')),
        boreholesError: Boolean(p.querySelector('[data-testid="stat-boreholes-error"]')),
        thicknessText: p.querySelector('[data-testid="stat-thickness-valid"]')?.textContent?.trim() || '',
        thicknessMissingText: p.querySelector('[data-testid="stat-thickness-missing"]')?.textContent?.trim() || '',
        elevationText: p.querySelector('[data-testid="stat-elevation-valid"]')?.textContent?.trim() || '',
        elevationMissingText: p.querySelector('[data-testid="stat-elevation-missing"]')?.textContent?.trim() || '',
        emptyThickness: Boolean(p.querySelector('[data-testid="stat-thickness-empty"]')),
        emptyElevation: Boolean(p.querySelector('[data-testid="stat-elevation-empty"]')),
        emptyTable: Boolean(p.querySelector('[data-testid="holes-table-empty"]')),
        navItems: document.querySelectorAll('[data-testid="statistics-nav"] [data-nav]').length,
        controlsPresent: Boolean(document.querySelector('[data-testid="statistics-controls"]')),
        controlsTitle: document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.trim() || '',
    }
})()`
async function statsDom() {
    return evaluateJson(statsDomExpr)
}
async function waitStats(condition, timeout = 30000) {
    return poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        if (!p) return 0
        const loading = p.dataset.loading === '1'
        return !loading && (${condition}) ? 1 : 0
    })()`, { timeout })
}

try {
    await login()
    const baseAssets = await javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets`)
    injectionAssets = baseAssets
    const snapshotHoles = await javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/boreholes`)
    const resourceHoles = await javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/boreholes?scope=RESOURCE`)
    const version = await javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}`)
    const expectedSnapshot = independentStats(baseAssets, snapshotHoles)
    const expectedResource = independentStats(baseAssets, resourceHoles)
    check('Java 独立复算正式样本 4 KPI = 8 / 8 / 12 / 268',
        expectedSnapshot.strataObjects === 8 && expectedSnapshot.strataLayers === 8
        && expectedSnapshot.boreholes === 12 && expectedSnapshot.segments === 268,
        JSON.stringify(expectedSnapshot))
    check('Java 全量实测口径独立复算 = 182 孔 / 3268 段（与快照分开）',
        expectedResource.boreholes === 182 && expectedResource.segments === 3268,
        JSON.stringify({ holes: expectedResource.boreholes, segments: expectedResource.segments }))

    await sleep(1600)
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
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'exception')
        }
        if (message.method === 'Network.requestWillBeSent') {
            const request = message.params.request
            network.all.push({ url: request.url, method: request.method })
            const url = request.url.split('?')[0]
            if (request.method === 'POST' && /\/analysis\/section-boreholes$/.test(url)) {
                network.corridor.push({ url: request.url, postData: request.postData })
            } else if (request.method === 'POST' && /\/analysis\/section$/.test(url)) {
                network.section.push({ url: request.url, postData: request.postData })
            } else if (request.method === 'POST' && /\/analysis\/virtual-borehole$/.test(url)) {
                network.virtual.push({ url: request.url, postData: request.postData })
            } else if (/\/versions\/[^/]+\/assets\/[^/]+\/file/.test(url)) {
                network.assetsFile.push(url)
            }
        }
        if (message.method === 'Browser.downloadWillBegin' || message.method === 'Browser.downloadProgress') {
            downloadEvents.push({ method: message.method, ...message.params })
        }
        if (message.method === 'Fetch.requestPaused') {
            void handleRequestPaused(message.params)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: EXPORT_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: EXPORT_DIR, eventsEnabled: true })

    // ==================== 1. 工作台统计（P6b 四视图）：真实数据 ====================
    await setViewport(1920, 1080)
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=statistics&remote=1`)
    const statsReady = await waitStats(`p.dataset.view === 'mine' && p.dataset.source === 'RESOURCE' && p.dataset.assetsCount === '8' && p.dataset.layersCount === '8' && p.dataset.boreholesCount === '182' && p.dataset.segmentsCount === '3268'`, 60000)
    check('统计模块默认进入 1920 矿区概况（全量实测 RESOURCE）', statsReady === 1,
        await evaluate('location.pathname + location.search'))
    const stats1920 = await statsDom()
    check('矿区概况 4 KPI = 8 / 8 / 182 / 3268（与 Java 全量独立复算一致）',
        stats1920 && stats1920.view === 'mine' && stats1920.title === '矿区概况'
        && stats1920.activeNav === 'mine' && stats1920.controlsTitle === '矿区与数据源'
        && stats1920.assets === String(expectedResource.strataObjects)
        && stats1920.layers === String(expectedResource.strataLayers)
        && stats1920.holes === String(expectedResource.boreholes)
        && stats1920.segments === String(expectedResource.segments),
        JSON.stringify(stats1920 && { view: stats1920.view, title: stats1920.title, a: stats1920.assets, l: stats1920.layers, h: stats1920.holes, s: stats1920.segments }))
    check('P6b 导航四项在左、来源/控制右栏、孔位散点渲染',
        stats1920 && stats1920.navItems === 4 && stats1920.controlsPresent === true
        && await evaluate(`Boolean(document.querySelector('[data-testid="mine-scatter-chart"] canvas'))`),
        JSON.stringify({ nav: stats1920?.navItems, controls: stats1920?.controlsPresent }))
    await screenshot('01-stats-mine-1920')

    // 进入「钻孔与层段」视图：两张直方图 + 孔表
    await evaluate(`document.querySelector('[data-testid="stat-nav-holes"]')?.click(); 1`)
    const holesReady = await waitStats(`p.dataset.view === 'holes' && p.dataset.source === 'RESOURCE' && p.dataset.boreholesCount === '182' && p.dataset.segmentsCount === '3268' && location.search.includes('stat=holes')`, 30000)
    await sleep(300)
    const statsResource = await statsDom()
    check('钻孔与层段视图（全量 RESOURCE）：182 孔 / 3268 段，分箱合计 = 有效样本',
        holesReady === 1 && statsResource
        && statsResource.view === 'holes' && statsResource.title === '钻孔与层段'
        && statsResource.activeNav === 'holes' && statsResource.controlsTitle === '钻孔筛选与单位'
        && statsResource.holes === String(expectedResource.boreholes)
        && statsResource.segments === String(expectedResource.segments)
        && statsResource.canvases >= 2
        && statsResource.thicknessValid === expectedResource.thicknessValid
        && statsResource.thicknessMissing === expectedResource.thicknessMissing
        && statsResource.thicknessBinTotal === statsResource.thicknessValid
        && statsResource.elevationValid === expectedResource.collarValid
        && statsResource.elevationMissing === expectedResource.collarMissing
        && statsResource.elevationBinTotal === statsResource.elevationValid,
        JSON.stringify({
            view: statsResource?.view, h: statsResource?.holes, s: statsResource?.segments,
            tv: statsResource?.thicknessValid, tbt: statsResource?.thicknessBinTotal,
            ev: statsResource?.elevationValid, ebt: statsResource?.elevationBinTotal,
            canvases: statsResource?.canvases,
        }))
    await screenshot('01b-stats-holes-1920')

    // 来源切到冻结快照：12 / 268 单独口径（不混用）
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('冻结快照'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    const snapshotReady = await waitStats(`p.dataset.source === 'SNAPSHOT' && p.dataset.view === 'holes' && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268' && location.search.includes('scope=SNAPSHOT')`, 30000)
    await sleep(250)
    const statsSnapshot = await statsDom()
    check('来源切换冻结快照：12 孔 / 268 段，分箱合计 = 有效样本，图/表同换源',
        snapshotReady === 1 && statsSnapshot && statsSnapshot.view === 'holes'
        && statsSnapshot.holes === String(expectedSnapshot.boreholes)
        && statsSnapshot.segments === String(expectedSnapshot.segments)
        && statsSnapshot.thicknessValid === expectedSnapshot.thicknessValid
        && statsSnapshot.thicknessBinTotal === statsSnapshot.thicknessValid
        && statsSnapshot.elevationValid === expectedSnapshot.collarValid
        && statsSnapshot.elevationBinTotal === statsSnapshot.elevationValid
        && statsSnapshot.canvases >= 2,
        JSON.stringify({ h: statsSnapshot?.holes, s: statsSnapshot?.segments, tv: statsSnapshot?.thicknessValid, tbt: statsSnapshot?.thicknessBinTotal }))

    // 切回全量，验证单位/分箱可调
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('全量实测'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await waitStats(`p.dataset.source === 'RESOURCE' && p.dataset.boreholesCount === '182' && location.search.includes('scope=RESOURCE')`, 30000)
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-unit-select"] .el-radio-button')]
            .find(el => el.textContent.includes('厘米'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await poll(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.unit === 'cm' ? 1 : 0`, { timeout: 5000 })
    for (let i = 0; i < 2; i += 1) {
        await evaluate(`(() => {
            const btn = document.querySelector('.stat-controls .el-input-number__increase')
            if (!btn) return false
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
            return true
        })()`)
        await sleep(180)
    }
    const adjusted = await statsDom()
    const cmBins = adjusted?.thicknessBins ?? []
    check('单位切 cm 且分箱 8→10；分箱重算合计仍等于有效样本',
        adjusted?.unit === 'cm' && adjusted?.binCount === 10 && adjusted?.view === 'holes'
        && cmBins.length === 10
        && adjusted?.thicknessBinTotal === adjusted?.thicknessValid
        && adjusted?.elevationBinTotal === adjusted?.elevationValid
        && Math.abs(adjusted.thicknessMax - expectedResource.thicknessMax * 100) < 0.01
        && Math.abs(adjusted.elevationMax - expectedResource.collarMax * 100) < 0.01,
        JSON.stringify({ unit: adjusted?.unit, bins: adjusted?.binCount, lengths: cmBins.length, total: adjusted?.thicknessBinTotal }))
    // 恢复 m / 8 箱 / 冻结快照（供注入测试）
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-unit-select"] .el-radio-button')]
            .find(el => el.textContent.includes('米 (m)'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    for (let i = 0; i < 2; i += 1) {
        await evaluate(`(() => {
            const btn = document.querySelector('.stat-controls .el-input-number__decrease')
            if (!btn) return false
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
            return true
        })()`)
        await sleep(160)
    }
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('冻结快照'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await waitStats(`p.dataset.source === 'SNAPSHOT' && p.dataset.boreholesCount === '12' && p.dataset.unit === 'm' && p.dataset.binCount === '8' && location.search.includes('scope=SNAPSHOT')`, 30000)

    // ==================== 2. 统计注入：0/缺失/空/局部 5xx/慢响应/辅助资产 ====================
    await send('Fetch.enable', {
        patterns: [
            { urlPattern: `*/versions/${VERSION_ID}/assets`, requestStage: 'Request' },
            { urlPattern: `*/versions/${VERSION_ID}/boreholes*`, requestStage: 'Request' },
        ],
    })

    // 2.1 真实 0 入箱 + 缺失计数
    injectionMode = 'zeroMissing'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loading !== '1' && p.dataset.boreholesCount === '2' ? 1 : 0
    })()`, { timeout: 20000 })
    const zeroDom = await statsDom()
    const zeroThicknessBins = zeroDom?.thicknessBins ?? []
    check('注入 0 与缺失：真实 0 入箱、缺失计数正确、分箱合计 = 有效样本',
        zeroDom?.holes === '2' && zeroDom?.segments === '3'
        && zeroDom?.thicknessValid === 2 && zeroDom?.thicknessMissing === 1
        && zeroDom?.thicknessBinTotal === 2 && zeroDom?.thicknessMin === 0
        && zeroThicknessBins.reduce((sum, bin) => sum + bin.count, 0) === 2
        && zeroDom?.elevationValid === 1 && zeroDom?.elevationMissing === 1
        && zeroDom?.elevationBinTotal === 1 && zeroDom?.elevationMin === 0 && zeroDom?.elevationMax === 0,
        JSON.stringify({
            holes: zeroDom?.holes, segments: zeroDom?.segments,
            t: [zeroDom?.thicknessValid, zeroDom?.thicknessMissing, zeroDom?.thicknessMin, zeroThicknessBins],
            e: [zeroDom?.elevationValid, zeroDom?.elevationMissing, zeroDom?.elevationMin, zeroDom?.elevationMax],
        }))

    // 2.2 空数组
    injectionMode = 'emptyArrays'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await poll(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p && p.dataset.loading !== '1' && p.dataset.boreholesCount === '0' && p.dataset.assetsCount === '0' ? 1 : 0 })()`, { timeout: 20000 })
    const emptyDom = await statsDom()
    check('注入空数组：4 KPI 归零、有效/缺失/分箱均为 0，空态显示且不崩溃',
        emptyDom?.assets === '0' && emptyDom?.layers === '0'
        && emptyDom?.holes === '0' && emptyDom?.segments === '0'
        && emptyDom?.thicknessValid === 0 && emptyDom?.thicknessMissing === 0 && emptyDom?.thicknessBinTotal === 0
        && emptyDom?.elevationValid === 0 && emptyDom?.elevationMissing === 0 && emptyDom?.elevationBinTotal === 0
        && emptyDom?.emptyThickness === true && emptyDom?.emptyElevation === true && emptyDom?.emptyTable === true,
        JSON.stringify(emptyDom && { a: emptyDom.assets, h: emptyDom.holes, t: [emptyDom.thicknessValid, emptyDom.thicknessBinTotal], emptyTable: emptyDom.emptyTable }))

    // 2.3 局部 5xx：资产 500 / 钻孔正常
    injectionMode = 'assets5xx'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await poll(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p && p.dataset.loading !== '1' && p.querySelector('[data-testid="stat-assets-error"]') && p.dataset.boreholesCount === '12' ? 1 : 0 })()`, { timeout: 20000 })
    const assets5xx = await statsDom()
    check('局部 5xx（资产失败）：地层 KPI 显示缺失，钻孔/图表仍按真实快照呈现',
        assets5xx?.assets === '' && assets5xx?.layers === ''
        && assets5xx?.holes === '12' && assets5xx?.segments === '268'
        && assets5xx?.assetsError === true && assets5xx?.boreholesError === false
        && assets5xx?.thicknessBinTotal === 268,
        JSON.stringify({ a: assets5xx?.assets, h: assets5xx?.holes, err: assets5xx?.assetsError }))

    // 2.4 局部 5xx：钻孔 500 / 资产正常
    injectionMode = 'boreholes5xx'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await poll(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p && p.dataset.loading !== '1' && p.querySelector('[data-testid="stat-boreholes-error"]') && p.dataset.assetsCount === '8' ? 1 : 0 })()`, { timeout: 20000 })
    const holes5xx = await statsDom()
    check('局部 5xx（钻孔失败）：孔/层段显示缺失，地层 KPI 仍为 8/8 且显示错误',
        holes5xx?.assets === '8' && holes5xx?.layers === '8'
        && holes5xx?.holes === '' && holes5xx?.segments === ''
        && holes5xx?.boreholesError === true && holes5xx?.assetsError === false
        && holes5xx?.thicknessValid === 0 && holes5xx?.elevationValid === 0,
        JSON.stringify({ a: holes5xx?.assets, h: holes5xx?.holes, err: holes5xx?.boreholesError }))

    // 2.5 慢响应：加载态可见，迟到旧响应不回填新来源
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('冻结快照'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await sleep(300)
    injectionMode = 'slowSnapshot'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await sleep(250)
    const slowLoading = await evaluate(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.loading`)
    // 慢响应在途时切到全量实测：RESOURCE 快速真实返回，旧 SNAPSHOT 迟到（1 孔）不得回填
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('全量实测'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await waitStats(`p.dataset.source === 'RESOURCE' && p.dataset.view === 'holes' && p.dataset.boreholesCount === '182' && location.search.includes('scope=RESOURCE')`, 30000)
    await sleep(2100)
    const staleDom = await statsDom()
    const slowInfo = await evaluateJson(`window.__geomine?.statistics?.info?.() ?? null`)
    check('慢响应加载态可见；切来源后迟到旧快照（1 孔）未回填',
        slowLoading === '1'
        && staleDom?.source === 'RESOURCE' && staleDom?.holes === '182' && staleDom?.segments === '3268'
        && slowInfo?.source === 'RESOURCE' && slowInfo?.kpis?.boreholes === 182,
        JSON.stringify({ slowLoading, source: staleDom?.source, holes: staleDom?.holes }))

    // 2.6 辅助资产不改变地质 KPI
    injectionMode = 'auxiliaryAssets'
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('冻结快照'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    await waitStats(`p.dataset.source === 'SNAPSHOT' && p.dataset.view === 'holes' && p.dataset.boreholesCount === '12' && location.search.includes('scope=SNAPSHOT')`, 30000)
    injectionMode = 'auxiliaryAssets'
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await poll(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p && p.dataset.loading !== '1' && p.dataset.assetsCount === '8' && p.dataset.layersCount === '8' ? 1 : 0 })()`, { timeout: 20000 })
    const auxDom = await statsDom()
    const auxInfo = await evaluateJson(`window.__geomine?.statistics?.info?.() ?? null`)
    check('辅助资产（巷道/工作面）不改变地层对象/地层数 KPI',
        auxDom?.assets === '8' && auxDom?.layers === '8'
        && auxInfo?.strataObjects?.length === 8
        && auxInfo.strataObjects.every(item => !['roadway', 'workingFace'].includes(item.kind)),
        JSON.stringify({ assets: auxDom?.assets, layers: auxDom?.layers, strataRows: auxInfo?.strataObjects?.length }))

    // 关闭拦截并恢复真实统计
    injectionMode = null
    await send('Fetch.disable')
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click()`)
    await waitStats(`p.dataset.assetsCount === '8' && p.dataset.layersCount === '8' && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268'`, 30000)
    const restoredStats = await statsDom()
    check('注入结束恢复真实 Java 统计（8 / 8 / 12 / 268）',
        restoredStats?.assets === '8' && restoredStats?.layers === '8'
        && restoredStats?.holes === '12' && restoredStats?.segments === '268'
        && !restoredStats?.assetsError && !restoredStats?.boreholesError)

    // 1280×800 统计布局（当前在 holes 视图）
    await setViewport(1280, 800)
    await sleep(700)
    const stats1280 = await evaluateJson(`(() => {
        const panel = document.querySelector('[data-testid="statistics-panel"]')
        const controls = document.querySelector('[data-testid="statistics-controls"]')
        const rect = controls?.getBoundingClientRect()
        const pr = panel?.getBoundingClientRect()
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            view: panel?.dataset.view,
            title: document.querySelector('[data-testid="stat-view-title"]')?.textContent?.trim() || '',
            activeNav: document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]').length,
            kpis: panel?.querySelectorAll('[data-testid="holes-kpi"] .kpi-card').length ?? 0,
            canvases: panel?.querySelectorAll('canvas').length ?? 0,
            holeRows: panel?.querySelectorAll('[data-testid="hole-row"]').length ?? 0,
            controlsRight: rect ? rect.right <= innerWidth + 1 && rect.width > 100 : false,
            controlsTitle: document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.trim() || '',
            panelHeight: pr?.height || 0,
            sceneHidden: getComputedStyle(document.querySelector('[data-testid="scene-stage"]')).display === 'none',
        }
    })()`)
    check('1280×800 统计无横向溢出、钻孔视图 5 KPI/2 图/孔表可见、右栏可用、场景隐藏',
        !stats1280.overflowX && stats1280.view === 'holes' && stats1280.title === '钻孔与层段'
        && stats1280.activeNav === 1 && stats1280.kpis === 5 && stats1280.canvases >= 2
        && stats1280.holeRows === 12 && stats1280.controlsRight
        && stats1280.controlsTitle === '钻孔筛选与单位'
        && stats1280.panelHeight > 500 && stats1280.sceneHidden,
        JSON.stringify(stats1280))
    await screenshot('02-stats-1280')
    await setViewport(1920, 1080)
    await sleep(400)

    // 工作台同一双请求快照（供 fig5-6 对比）
    network.section.length = 0
    network.corridor.length = 0
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=section&remote=1`)
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`document.querySelector('.section-profile canvas') ? 1 : 0`, { timeout: 60000 })
    await sleep(600)
    const workbenchSectionBody = network.section[0]?.postData || ''
    const workbenchCorridorBody = network.corridor[0]?.postData || ''
    check('工作台剖面与 fig5-6 同口径：工作台发两路 POST（section + section-boreholes）',
        Boolean(workbenchSectionBody && workbenchCorridorBody)
        && workbenchSectionBody === workbenchCorridorBody,
        `${network.section.length}/${network.corridor.length}`)

    // ==================== 3. 四个白底预设 + 导出 + provenance ====================
    const expectedPng = {
        'fig5-4': { width: 3840, height: 2160, minColors: 20 },
        'fig5-5': { width: 3840, height: 2160, minColors: 20 },
        'fig5-6': { width: 3840, height: 2160, minColors: 20 },
        'fig5-7': { width: 3840, height: 2160, minColors: 20 },
    }
    const figureProvenance = {}
    for (const figureId of ['fig5-4', 'fig5-5', 'fig5-6', 'fig5-7']) {
        network.section.length = 0
        network.corridor.length = 0
        network.virtual.length = 0
        network.assetsFile.length = 0
        await navigate(`${BASE}/thesis/${PROJECT_ID}/${figureId}?version=${VERSION_ID}`)
        const ready = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, { timeout: 180000 })
        check(`${figureId} 白底舞台数据就绪`, ready === 1)
        await sleep(800)
        const stageInfo = await evaluateJson(`(() => {
            const page = document.querySelector('[data-testid="thesis-page"]')
            const canvas = document.querySelector('.paper-canvas')
            const controls = document.querySelector('.capture-bar')
            return {
                figureId: page?.dataset.figureId,
                clean: page?.dataset.clean,
                background: canvas ? getComputedStyle(canvas).backgroundColor : null,
                pageBackground: page ? getComputedStyle(page).backgroundColor : null,
                canvasRect: canvas ? { w: canvas.getBoundingClientRect().width, h: canvas.getBoundingClientRect().height } : null,
                hasBar: Boolean(controls),
                overlay: document.querySelector('.measure-overlay')?.textContent?.trim() || '',
                virtualInset: document.querySelector('[data-testid="virtual-inset"]')?.innerText || '',
                legendCount: document.querySelectorAll('.paper-legend .legend-item').length,
                chartCanvas: Boolean(document.querySelector('[data-testid="paper-section-chart"] canvas')),
                stageCanvas: Boolean(document.querySelector('.model-stage canvas')),
                measureText: document.body.innerText.includes('8242.045'),
            }
        })()`)
        const figChecks = []
        figChecks.push(check(`${figureId} 画布纯白且图元正确（${figureId === 'fig5-6' ? '2D 环+走廊孔' : figureId === 'fig5-5' ? 'P1/P2+距离' : figureId === 'fig5-7' ? '虚拟孔+层柱' : '3D 剖切填充'}）`,
            stageInfo.figureId === figureId
            && stageInfo.background === 'rgb(255, 255, 255)'
            && stageInfo.hasBar === true
            && stageInfo.legendCount === 8
            && (figureId === 'fig5-6' ? stageInfo.chartCanvas : stageInfo.stageCanvas)
            && (figureId !== 'fig5-5' || (stageInfo.overlay.includes('D =') && stageInfo.overlay.includes('8242.045 m')))
            && (figureId !== 'fig5-7' || stageInfo.virtualInset.includes('煤3-1')),
            JSON.stringify({ bg: stageInfo.background, legend: stageInfo.legendCount, overlay: stageInfo.overlay.slice(0, 80) })))
        await screenshot(`03-${figureId}-1920`)

        if (figureId === 'fig5-6') {
            const secBody = network.section[0]?.postData || ''
            const corBody = network.corridor[0]?.postData || ''
            check('fig5-6 复用 P1 两 API 且与工作台同一冻结快照请求体',
                network.section.length === 1 && network.corridor.length === 1
                && secBody === corBody && secBody === workbenchSectionBody
                && secBody.includes('useResourceBoreholes":true'),
                `${network.section.length}/${network.corridor.length} equal=${secBody === corBody && secBody === workbenchSectionBody}`)
        }
        if (figureId === 'fig5-7') {
            const v = await evaluateJson(`({ req: ${JSON.stringify(network.virtual)}, inset: document.querySelector('[data-testid="virtual-inset"]')?.innerText || '' })`)
            check('fig5-7 虚拟孔请求带当前版本且层柱来自 Java 同版本响应',
                network.virtual.length === 1 && String(network.virtual[0].postData || '').includes(`"modelVersionId":"${VERSION_ID}"`)
                && v.inset.includes('版本 7'),
                String(network.virtual[0]?.postData || '').slice(0, 120))
        }

        // 导出 PNG + provenance
        await evaluate(`document.querySelector('[data-testid="thesis-export"]')?.click()`)
        const pngFiles = await waitDownload(name => name.startsWith(`${figureId}_`) && name.endsWith('.png'), { timeout: 90000 })
        const provFiles = await waitDownload(name => name.startsWith(`${figureId}_`) && name.endsWith('.provenance.json'), { timeout: 90000 })
        const pngFile = pngFiles[0]
        const provFile = provFiles[0]
        check(`${figureId} 导出 PNG + provenance 文件`, Boolean(pngFile && provFile), `${pngFile || ''} | ${provFile || ''}`)
        if (!pngFile || !provFile) continue
        const pngPath = path.join(EXPORT_DIR, pngFile)
        const provPath = path.join(EXPORT_DIR, provFile)
        const prov = JSON.parse(readFileSync(provPath, 'utf8'))
        figureProvenance[figureId] = prov
        const info = inspectPng(pngPath)
        const fileHash = sha256File(pngPath)
        const expected = expectedPng[figureId]
        check(`${figureId} PNG 可解码、输出 3840×2160、四角纯白且非空`,
            !info.error && info.width === expected.width && info.height === expected.height
            && info.corners.every(pixel => pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255)
            && info.colors >= expected.minColors && info.whiteRatio < 0.999,
            JSON.stringify({ error: info.error, w: info.width, h: info.height, colors: info.colors, corners: info.corners }))
        check(`${figureId} 文件 SHA-256 与 provenance.output.sha256 对应`,
            prov.output?.sha256 === fileHash && info.sha256 === fileHash
            && prov.output?.width === 3840 && prov.output?.height === 2160
            && prov.output?.previewWidth === 1920 && prov.output?.previewHeight === 1080
            && prov.output?.dpr === 2 && prov.output?.supersample === 2
            && prov.output?.background === '#FFFFFF' && prov.output?.format === 'PNG',
            `${fileHash.slice(0, 16)} vs ${String(prov.output?.sha256 || '').slice(0, 16)}`)
        check(`${figureId} provenance 关键字段齐全（图号/项目版本/机位/倍率/对象/来源/提交/时间/快照）`,
            prov.figureId === figureId && prov.projectId === PROJECT_ID && prov.versionId === VERSION_ID
            && prov.source === 'java' && prov.displayZScale === 20
            && typeof prov.appCommit === 'string' && prov.appCommit.length >= 7
            && Number.isFinite(Date.parse(prov.exportedAt))
            && Array.isArray(prov.visibleLayers) && prov.visibleLayers.length === 8
            && Array.isArray(prov.visibleObjects) && prov.visibleObjects.length === 8
            && Array.isArray(prov.dataSources) && prov.dataSources.every(item => item.includes('/api/v1/'))
            && prov.package?.catalogSha256 === version.catalogSha256
            && prov.package?.packageManifestSha256 === version.packageManifestSha256
            && prov.package?.boreholeSnapshotSha256 === version.boreholeSnapshotSha256,
            JSON.stringify({
                fig: prov.figureId, cam: prov.camera, layers: prov.visibleLayers?.length,
                pkg: prov.package?.boreholeSnapshotSha256 === version.boreholeSnapshotSha256,
            }))
        if (figureId === 'fig5-4' || figureId === 'fig5-5' || figureId === 'fig5-7') {
            check(`${figureId} provenance 记录具体 3D 机位`,
                prov.camera && prov.camera.type === 'perspective'
                && Array.isArray(prov.camera.position) && prov.camera.position.length === 3
                && Array.isArray(prov.camera.target) && prov.camera.target.length === 3
                && prov.camera.fov === 45 && prov.camera.near === 1 && prov.camera.far === 500000,
                JSON.stringify(prov.camera))
        }
        if (figureId === 'fig5-5') {
            const p1 = prov.measure?.p1
            const p2 = prov.measure?.p2
            const recomputed = Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z)
            check('fig5-5 使用 measurement.ts 固定取证点复算工程距离 ≈ 8242.045 m',
                Math.abs(recomputed - 8242.045322599455) < 1e-6
                && Math.abs(prov.measure.distanceM - recomputed) < 1e-6
                && prov.measure.distanceText === '8242.045 m'
                && Math.abs(prov.measure.displayDistanceM - 8247.70216215908) < 1e-6,
                JSON.stringify({ recomputed, prov: prov.measure }))
        }
        if (figureId === 'fig5-6') {
            check('fig5-6 provenance 记录双请求、A/B、8/27 环与走廊 16/305 孔段',
                prov.camera === null
                && prov.section?.dualRequest === true
                && prov.section?.a?.x === 37421672.485 && prov.section?.b?.x === 37434472.485
                && prov.section?.corridorHalfWidthM === 300
                && prov.section?.useResourceBoreholes === true
                && prov.section?.objects === 8 && prov.section?.rings === 27
                && prov.section?.corridor?.holeCount === 16 && prov.section?.corridor?.segmentCount === 305
                && prov.chart?.boreholeSource === 'section-boreholes'
                && prov.chart?.boreholes === 16 && prov.chart?.segments === 305,
                JSON.stringify({ section: prov.section, chart: prov.chart }))
        }
        if (figureId === 'fig5-7') {
            check('fig5-7 provenance 记录同版本虚拟孔输入与层柱读数',
                prov.virtualBorehole?.modelVersionId === VERSION_ID
                && Math.abs(prov.virtualBorehole?.point?.x - 37428072.485) < 1e-6
                && Math.abs(prov.virtualBorehole?.point?.y - 4300144.085) < 1e-6
                && prov.virtualBorehole?.layerCount >= 1
                && prov.virtualBorehole?.coal31
                && prov.virtualBorehole?.source === 'POST /analysis/virtual-borehole',
                JSON.stringify({ v: prov.virtualBorehole && { v: prov.virtualBorehole.modelVersionId, n: prov.virtualBorehole.layerCount, coal: prov.virtualBorehole.coal31 } }))
        }
    }

    // 干净模式与 Esc 返回原项目版本/分析视图
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    await evaluate(`(() => { const btn = [...document.querySelectorAll('.module-rail button')].find(el => el.textContent.includes('分析')); btn?.click(); return true })()`)
    await sleep(300)
    await evaluate(`(() => { const item = [...document.querySelectorAll('.task-item')].find(el => el.textContent.includes('实时三轴剖切')); item?.click(); return true })()`)
    const clipTaskReady = await poll(`document.querySelector('.clip-panel') && location.search.includes('mode=clip') ? 1 : 0`, { timeout: 20000 })
    check('工作台分析视图（剖切）可作为白底返回目标', clipTaskReady === 1, await evaluate('location.pathname + location.search'))
    // 从顶栏打开白底 fig5-5
    await evaluate(`document.querySelector('.tb-btn.white')?.click()`)
    await sleep(300)
    const clickedFig = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.el-dropdown-menu__item')].find(el => el.textContent.includes('图5-5'))
        if (!item) return false
        item.click(); return true
    })()`)
    const thesisOpened = await poll(`location.pathname === '/thesis/${PROJECT_ID}/fig5-5' && location.search.includes('version=${VERSION_ID}') ? 1 : 0`, { timeout: 20000 })
    check('顶栏白底入口带项目/版本/分析视图进入 fig5-5', clickedFig === true && thesisOpened === 1,
        await evaluate('location.pathname + location.search'))
    await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, { timeout: 120000 })
    // 干净模式
    await evaluate(`document.querySelector('[data-testid="thesis-clean-toggle"]')?.click()`)
    const cleanState = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.clean === '1' ? 1 : 0`, { timeout: 8000 })
    const cleanDom = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('.paper-canvas')
        return {
            clean: page?.dataset.clean,
            hasBar: Boolean(document.querySelector('.capture-bar')),
            hasCaption: Boolean(document.querySelector('.capture-caption')),
            pageBg: page ? getComputedStyle(page).backgroundColor : null,
            canvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
            overflowX: document.documentElement.scrollWidth > innerWidth,
        }
    })()`)
    check('干净模式纯白背景且无控制栏/图注',
        cleanState === 1 && cleanDom.clean === '1' && !cleanDom.hasBar && !cleanDom.hasCaption
        && cleanDom.pageBg === 'rgb(255, 255, 255)' && cleanDom.canvasBg === 'rgb(255, 255, 255)',
        JSON.stringify(cleanDom))
    await sleep(500)
    await screenshot('07-thesis-clean-1920')
    // Esc 返回
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    const backUrl = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=clip') ? 1 : 0`, { timeout: 20000 })
    const backState = await poll(`document.querySelector('.workspace-grid') && document.querySelector('.clip-panel') ? 1 : 0`, { timeout: 20000 })
    check('Esc 恢复同项目版本与分析视图（/workspace/7?version=7&mode=clip + 剖切面板）',
        backUrl === 1 && backState === 1,
        await evaluate('location.pathname + location.search'))
    await screenshot('08-back-workspace-1920')

    // fig5-8 旧链接 → 同版本沉陷；非法图号 → 工作台提示
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-8?version=${VERSION_ID}`)
    const fig58 = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=settlement') ? 1 : 0`, { timeout: 20000 })
    check('旧 fig5-8 链接跳转同项目版本工作台沉陷模块', fig58 === 1, await evaluate('location.pathname + location.search'))
    await send('Page.navigate', { url: `${BASE}/thesis/${PROJECT_ID}/fig5-9?version=${VERSION_ID}` })
    const invalidNotice = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('invalidFigure=fig5-9') && document.body.innerText.includes('无效的图号') ? 1 : 0`, { timeout: 30000 })
    check('非法图号提示并回工作台', invalidNotice === 1, await evaluate('location.pathname + location.search'))

    // 1280×800 白底页布局
    await setViewport(1280, 800)
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-4?version=${VERSION_ID}`)
    await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, { timeout: 180000 })
    await sleep(500)
    const thesis1280 = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('.paper-canvas')?.getBoundingClientRect()
        const exp = document.querySelector('[data-testid="thesis-export"]')?.getBoundingClientRect()
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            canvasInside: canvas ? canvas.left >= -1 && canvas.right <= innerWidth + 1 && canvas.bottom <= innerHeight + 1 : false,
            exportVisible: exp ? exp.width > 10 && exp.right <= innerWidth + 1 : false,
            barVisible: Boolean(document.querySelector('.capture-bar')),
        }
    })()`)
    check('1280×800 白底页无横向溢出、预览与导出按钮可见',
        !thesis1280.overflowX && thesis1280.canvasInside && thesis1280.exportVisible && thesis1280.barVisible,
        JSON.stringify(thesis1280))
    await screenshot('09-thesis-1280')
    await setViewport(1920, 1080)
    await sleep(400)

    // ==================== 4. 帧序列导出（扫掠 + 沉陷阶段） ====================
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    await sleep(300)
    // 4.1 三轴剖切扫掠帧序列（下载到独立 frames/，保留四图导出证据）
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: FRAME_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: FRAME_DIR, eventsEnabled: true })
    clearDir(FRAME_DIR)
    await evaluate(`__geomine.handles.analysisToolStore.enable('clip')`)
    await poll(`(() => { const s = __geomine.animation.sweep(); return s.target === 'clip' && s.step > 0 ? 1 : 0 })()`, { timeout: 20000 })
    const sweepResult = await evaluateJson(`(async () => {
        const s = __geomine.animation.sweep()
        const start = s.start
        const end = s.start + (s.end - s.start) * 0.12
        __geomine.animation.setSweep({ start, end, step: Math.abs(end - start) / 3 })
        const result = await __geomine.animation.exportFrames({ mode: 'sweep', maxFrames: 4, download: true, prefix: 'p6-sweep' })
        return { result, frame: __geomine.animation.captureFrame() }
    })()`)
    check('扫掠帧序列导出返回 4 帧 + manifest 元数据',
        sweepResult.result?.supported === true && sweepResult.result?.mode === 'sweep'
        && sweepResult.result?.frameCount === 4 && sweepResult.result?.manifest?.frames?.length === 4
        && typeof sweepResult.frame === 'string' && sweepResult.frame.startsWith('data:image/png'),
        JSON.stringify(sweepResult.result && { mode: sweepResult.result.mode, n: sweepResult.result.frameCount }))
    await sleep(1500)
    const sweepPngs = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6-sweep') && name.endsWith('.png')).sort()
    const sweepManifestPath = path.join(FRAME_DIR, 'p6-sweep_manifest.json')
    const sweepManifest = existsSync(sweepManifestPath) ? JSON.parse(readFileSync(sweepManifestPath, 'utf8')) : null
    let sweepFramesOk = sweepPngs.length === 4 && Boolean(sweepManifest) && sweepManifest.frameCount === 4
    const sweepFrameHashes = []
    if (sweepFramesOk) {
        for (const record of sweepManifest.frames) {
            const file = path.join(FRAME_DIR, record.file)
            if (!existsSync(file)) { sweepFramesOk = false; break }
            const info = inspectPng(file)
            const hash = sha256File(file)
            sweepFrameHashes.push(hash)
            if (info.error || info.width < 100 || info.height < 100 || hash !== record.sha256
                || typeof record.frameIndex !== 'number' || typeof record.time !== 'number'
                || !record.params || record.params.target !== 'clip') {
                sweepFramesOk = false
                break
            }
        }
        if (sweepManifest.frames.map(f => f.frameIndex).join(',') !== '0,1,2,3') sweepFramesOk = false
        if (new Set(sweepFrameHashes).size < 2) sweepFramesOk = false
    }
    check('扫掠帧序列：4 帧 PNG 可解码、哈希对应 manifest（帧号/时间/参数）且画面有差异',
        sweepFramesOk,
        JSON.stringify({ pngs: sweepPngs, manifest: sweepManifest && { n: sweepManifest.frameCount, hashes: new Set(sweepFrameHashes).size } }))
    await screenshot('10-frames-clip-1920')
    // 4.2 沉陷阶段 0/3/6/12 月帧序列
    await evaluate(`__geomine.disableClip()`)
    await sleep(400)
    clearDir(FRAME_DIR)
    await evaluate(`__geomine.settlement.enable(true)`)
    const settleOn = await poll(`(() => { const i = __geomine.settlement.info(); return i.enabled && i.boundLayers === 8 ? 1 : 0 })()`, { timeout: 120000 })
    check('沉陷对比启用并绑定 8 层（阶段帧序列前置）', settleOn === 1)
    const settleResult = await evaluateJson(`(async () => {
        const result = await __geomine.animation.exportFrames({ mode: 'settlement', download: true, prefix: 'p6-settle' })
        return result
    })()`)
    await sleep(1800)
    const settlePngs = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6-settle') && name.endsWith('.png')).sort()
    const settleManifestPath = path.join(FRAME_DIR, 'p6-settle_manifest.json')
    const settleManifest = existsSync(settleManifestPath) ? JSON.parse(readFileSync(settleManifestPath, 'utf8')) : null
    let settleOk = settleResult?.supported === true && settleResult?.mode === 'settlement'
        && settleResult?.frameCount === 4 && settlePngs.length === 4 && Boolean(settleManifest)
        && settleManifest.frameCount === 4
        && settleManifest.frames.map(f => f.time).join(',') === '0,3,6,12'
    const settleHashes = []
    if (settleOk) {
        for (const record of settleManifest.frames) {
            const file = path.join(FRAME_DIR, record.file)
            if (!existsSync(file)) { settleOk = false; break }
            const info = inspectPng(file)
            const hash = sha256File(file)
            settleHashes.push(hash)
            if (info.error || hash !== record.sha256 || record.timeUnit !== 'months'
                || typeof record.params?.stageIndex !== 'number'
                || typeof record.params?.months !== 'number') {
                settleOk = false
                break
            }
        }
        if (new Set(settleHashes).size < 2) settleOk = false
    }
    check('沉陷阶段帧序列：0/3/6/12 月 4 帧 PNG、哈希与 manifest 对应且画面有差异',
        settleOk,
        JSON.stringify({ pngs: settlePngs, manifest: settleManifest && settleManifest.frames.map(f => [f.time, f.params.stageIndex]), hashes: new Set(settleHashes).size }))
    await screenshot('10-frames-settlement-1920')
    await evaluate(`__geomine.settlement.enable(false)`)
    await sleep(300)

    // ==================== 5. Java 唯一业务来源（统计/白底页面无 Python 业务请求） ====================
    const businessPaths = ['/api/', '/static/', '/data/']
    const pyRequests = network.all.filter(item => {
        try {
            const url = new URL(item.url)
            return businessPaths.some(prefix => url.pathname.startsWith(prefix))
                && !url.pathname.startsWith('/java-api/')
        } catch { return false }
    })
    check('统计与白底流程只请求 Java /java-api，无 Python 业务代理/静态模型请求',
        pyRequests.length === 0,
        pyRequests.slice(0, 6).map(item => item.url).join(' | '))
    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '))

    // ==================== 汇总 ====================
    const passed = checks.filter(item => item.ok).length
    const summary = {
        generatedAt: new Date().toISOString(),
        base: BASE,
        java: JAVA,
        projectId: PROJECT_ID,
        versionId: VERSION_ID,
        viewport: '1920x1080 / 1280x800',
        passed,
        total: checks.length,
        failed: checks.filter(item => !item.ok).map(item => item.name),
        checks,
        independentStats: { snapshot: expectedSnapshot, resource: expectedResource },
        provenance: Object.fromEntries(Object.entries(figureProvenance).map(([id, prov]) => [id, {
            figureId: prov.figureId,
            output: prov.output,
            camera: prov.camera,
            displayZScale: prov.displayZScale,
            visibleLayers: prov.visibleLayers,
            section: prov.section,
            measure: prov.measure,
            virtualBorehole: prov.virtualBorehole,
            appCommit: prov.appCommit,
            exportedAt: prov.exportedAt,
        }])),
        frames: {
            sweep: sweepManifest,
            settlement: settleManifest,
        },
        exportedFiles: { figures: readdirSync(EXPORT_DIR), frames: readdirSync(FRAME_DIR) },
        network: {
            sectionRequests: network.section.length,
            corridorRequests: network.corridor.length,
            virtualRequests: network.virtual.length,
            pythonBusinessRequests: pyRequests.length,
        },
    }
    writeFileSync(path.join(OUT_DIR, 'p6-evidence.json'), JSON.stringify(summary, null, 2))
    console.log(`\nP6: ${passed}/${checks.length} checks passed`)
    process.exitCode = passed === checks.length ? 0 : 1
} catch (error) {
    console.error('[FATAL]', error)
    writeFileSync(path.join(OUT_DIR, 'p6-evidence.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), error: String(error?.stack || error), checks,
    }, null, 2))
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
