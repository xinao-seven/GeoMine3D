/**
 * 第五章 V2 · P6 验收（P6f 返工版）：P6b 四视图统计 + 白底访问契约 + 脚本 API + 帧导出同步。
 *
 * 前置：Java 18080（project 7 / version 7 + version 8）与交付前端 5185 运行中
 *       （`npm run dev:java -- --port 5185 --strictPort`）。
 * 运行：node tools/verify-v2-p6.mjs
 * 产物：docs/v2-p6-redesign/p6f/（截图、exports PNG/provenance、frames PNG/manifest、p6-evidence.json）
 *
 * P6b 口径：统计默认 stat=mine / scope=RESOURCE（全量实测 182 孔 / 3268 段）；
 * 冻结快照 12 / 268 需显式切换。四视图互斥渲染，旧节点随 v-if 卸载。
 * P6f 口径：白底只由规范 URL / window.geomineCapture 访问，工作台无任何入口；
 * 四图 3840×2160 PNG + provenance 由脚本 API 返回 Blob 后按返回文件名保存。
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
const OUT_DIR = process.env.P6_OUT_DIR || path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6f')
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
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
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
alpha_min = 255
if 'A' in im.getbands():
    alpha_min = im.getchannel('A').getextrema()[0]
small = rgb.resize((96, 54))
colors = len(small.getcolors(maxcolors=100000))
white = sum(1 for c in small.getdata() if c[0] > 250 and c[1] > 250 and c[2] > 250)
print(json.dumps({"width": w, "height": h, "mode": im.mode, "corners": corners, "alphaMin": alpha_min, "colors": colors, "whiteRatio": white / (96*54), "sha256": hashlib.sha256(open(p,'rb').read()).hexdigest()}))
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
    const isProjectRoot = /\/projects\/[^/]+$/.test(url.pathname)
    const isVersionEndpoint = /\/projects\/[^/]+\/versions(?:\/[^/]+)?$/.test(url.pathname)
    const isSectionPost = /\/analysis\/section$/.test(url.pathname)
    const isCorridorPost = /\/analysis\/section-boreholes$/.test(url.pathname)
    fetchHandled.push({ url: request.url, mode: injectionMode })
    try {
        if (!injectionMode) {
            await send('Fetch.continueRequest', { requestId })
            return
        }
        const mode = injectionMode
        if (mode === 'auth401' || mode === 'auth403' || mode === 'auth404') {
            if (isProjectRoot || isVersionEndpoint) {
                const status = Number(mode.slice(4))
                const prefix = mode === 'auth401' ? 'UNAUTHORIZED' : mode === 'auth403' ? 'FORBIDDEN' : 'NOT_FOUND'
                await fulfillJson(requestId, status, {
                    code: `INJECTED_${prefix}`, message: `注入 ${status}`, traceId: `inject-${status}`,
                })
                return
            }
        }
        if (mode === 'business') {
            if (isAssets) {
                await fulfillJson(requestId, 409, {
                    code: 'INJECTED_BUSINESS', message: '注入业务错误（资产读取被拒绝）', traceId: 'inject-business',
                })
                return
            }
        }
        if (mode === 'sectionSlow' || mode === 'sectionSlowLong') {
            if (isSectionPost || isCorridorPost || (/\/analysis\/virtual-borehole$/.test(url.pathname))) {
                await sleep(mode === 'sectionSlow' ? 650 : 1400)
                await send('Fetch.continueRequest', { requestId })
                return
            }
        }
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

    // ==================== 3. P6f 入口清理与白底访问契约 ====================

    const p6f = { exports: {}, frames: {}, errors: {}, redirects: {}, auth: {} }
    const figureProvenance = {}
    let sweepManifest = null
    let settleManifest = null
    const CLEAN0_DIR = path.join(OUT_DIR, 'clean0')
    mkdirSync(CLEAN0_DIR, { recursive: true })

    async function waitForCaptureApi(timeout = 30000) {
        return poll(`typeof window.geomineCapture === 'object' && window.geomineCapture ? 1 : 0`, { timeout })
    }

    async function waitForThesisSettled(timeout = 90000) {
        return poll(`(() => {
            const p = document.querySelector('[data-testid="thesis-page"]')
            return p && (p.dataset.ready === '1' || p.dataset.errorCode) ? 1 : 0
        })()`, { timeout })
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
                    ok: true,
                    info,
                    file: out.file,
                    provenanceFile: out.provenanceFile,
                    sha256: out.sha256,
                    revision: out.revision,
                    blobType: out.blob.type,
                    blobSize: out.blob.size,
                    keys: Object.keys(out),
                    base64: btoa(binary),
                    provenance: out.provenance,
                })
            } catch (e) {
                return JSON.stringify({ ok: false, code: e.code || e.name || 'ERROR', message: e.message || String(e) })
            }
        })()`)
        return JSON.parse(raw)
    }

    function saveExportPayload(payload, dir = EXPORT_DIR) {
        if (!payload.ok) return { ok: false }
        const pngPath = path.join(dir, payload.file)
        const provPath = path.join(dir, payload.provenanceFile)
        writeFileSync(pngPath, Buffer.from(payload.base64, 'base64'))
        writeFileSync(provPath, JSON.stringify(payload.provenance, null, 2))
        return {
            ok: true,
            pngPath,
            provPath,
            info: inspectPng(pngPath),
            hash: sha256File(pngPath),
            size: statSync(pngPath).size,
        }
    }

    // 3.1 工作台全站无白底入口/链接/预加载（含菜单、设置、右键、空态、隐藏 DOM）
    await setViewport(1920, 1080)
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    await sleep(300)
    const entryAudit = await evaluateJson(`(async () => {
        const pattern = /白底|论文截图|论文出图|fig5-[0-9]|thesis/i
        const scan = () => {
            const matches = []
            const nodes = [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"], .el-dropdown-menu__item, label, option')]
            for (const el of nodes) {
                const text = [el.textContent, el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('href')]
                    .filter(Boolean).join(' ').trim()
                if (pattern.test(text)) matches.push(text.slice(0, 100))
            }
            const links = [...document.querySelectorAll('a[href*="/thesis"], [data-testid*="thesis"], .capture-bar, .bar-chips, .capture-caption')].length
            const hidden = [...document.querySelectorAll('[aria-hidden="true"] *')]
                .filter(el => pattern.test(el.textContent || '')).length
            const bodyMatch = pattern.test(document.body.innerText || '')
            return { matches, links, hidden, bodyMatch }
        }
        const before = scan()
        const resources = performance.getEntriesByType('resource').map(item => item.name)
        const preloaded = resources.filter(name => /ThesisCaptureView|PaperSectionChart|ModelStage/.test(name))
        const gear = document.querySelector('.tb-icon[title="设置"]')
        gear?.click()
        await new Promise(resolve => setTimeout(resolve, 350))
        const settings = scan()
        const dialogOpen = Boolean(document.querySelector('.el-dialog'))
        const close = document.querySelector('.el-dialog__headerbtn')
        close?.click()
        await new Promise(resolve => setTimeout(resolve, 200))
        const scene = document.querySelector('.scene')
        scene?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))
        await new Promise(resolve => setTimeout(resolve, 120))
        const contextMenu = scan()
        const hiddenModes = [...document.querySelectorAll('.mode-seg button')].map(item => item.textContent.trim())
        return {
            before, settings, contextMenu, dialogOpen, preloaded, hiddenModes,
            overflowX: document.documentElement.scrollWidth > innerWidth,
            captureApiOnWorkspace: typeof window.geomineCapture,
        }
    })()`)
    check('工作台全站无白底入口/链接/预加载（含设置、右键、隐藏 DOM 与移动布局）',
        entryAudit.before.matches.length === 0 && entryAudit.before.links === 0 && entryAudit.before.hidden === 0
        && entryAudit.before.bodyMatch === false
        && entryAudit.settings.matches.length === 0 && entryAudit.dialogOpen === true
        && entryAudit.contextMenu.matches.length === 0
        && entryAudit.preloaded.length === 0
        && entryAudit.hiddenModes.length === 4
        && entryAudit.captureApiOnWorkspace === 'undefined'
        && entryAudit.overflowX === false,
        JSON.stringify(entryAudit))

    // 3.2 普通分析出图/帧导出仍在原工具，不跳白底
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=section&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`document.querySelector('.section-profile canvas') ? 1 : 0`, { timeout: 60000 })
    await sleep(500)
    const ordinaryExport = await evaluateJson(`(() => {
        const btn = [...document.querySelectorAll('.section-profile button')].find(el => el.textContent.includes('导出 PNG'))
        const before = location.pathname + location.search
        btn?.click()
        return {
            found: Boolean(btn),
            before,
            after: location.pathname + location.search,
            captureApi: typeof window.geomineCapture,
            frameHook: typeof __geomine.animation.captureFrame() === 'string',
        }
    })()`)
    await sleep(500)
    const ordinaryAfter = await evaluate('location.pathname + location.search')
    // 普通分析 PNG 自动下载到同一证据目录时清掉临时文件，避免与四图导出证据混淆
    for (const name of readdirSync(EXPORT_DIR)) {
        if (name.startsWith('section-BB-')) rmSync(path.join(EXPORT_DIR, name), { force: true })
    }
    check('普通分析 PNG/帧导出仍在原工具且不跳白底',
        ordinaryExport.found && ordinaryExport.frameHook
        && ordinaryExport.before === ordinaryExport.after && ordinaryAfter === ordinaryExport.before
        && !ordinaryAfter.includes('/thesis') && ordinaryExport.captureApi === 'undefined',
        JSON.stringify({ ...ordinaryExport, ordinaryAfter }))

    // 3.3 四图规范 URL 直开 + 脚本 API ready/exportPng + 3840×2160 PNG/provenance
    const figureSpecs = [
        { id: 'fig5-4', overlay: 'section3d', kind: '3d' },
        { id: 'fig5-5', overlay: 'measure', kind: '3d' },
        { id: 'fig5-6', overlay: 'profile2d', kind: '2d' },
        { id: 'fig5-7', overlay: 'virtual', kind: '3d' },
    ]
    const figureIds = figureSpecs.map(item => item.id)
    for (const figure of figureSpecs) {
        network.section.length = 0
        network.corridor.length = 0
        network.virtual.length = 0
        network.assetsFile.length = 0
        const canonical = `${BASE}/thesis/${PROJECT_ID}/${figure.id}?version=${VERSION_ID}&clean=1&mode=section`
        await navigate(canonical)
        const apiReady = await waitForCaptureApi(30000)
        const ready = apiReady === 1
            ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(value => ({ ok: true, value })).catch(error => ({ ok: false, code: error.code || error.name, message: error.message }))`)
            : { ok: false, code: 'NO_API' }
        check(`${figure.id} 规范 URL 直开：ready() 返回锁定 project/version/figure/revision`,
            apiReady === 1 && ready.ok && ready.value.projectId === PROJECT_ID
            && ready.value.versionId === VERSION_ID && ready.value.figureId === figure.id
            && typeof ready.value.revision === 'number' && ready.value.revision >= 1,
            JSON.stringify({ ready, url: await evaluate('location.pathname + location.search') }))
        await sleep(350)
        const dom = await evaluateJson(`(() => {
            const page = document.querySelector('[data-testid="thesis-page"]')
            const canvas = document.querySelector('[data-testid="paper-canvas"]')
            const controls = document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] input, [data-testid="thesis-page"] select, [data-testid="thesis-page"] [role="button"], .capture-bar, .bar-chips, .capture-caption').length
            return {
                url: location.pathname + location.search,
                clean: page?.dataset.clean,
                figureId: page?.dataset.figureId,
                ready: page?.dataset.ready,
                previewSize: page?.dataset.previewSize,
                canvasW: canvas?.offsetWidth,
                canvasH: canvas?.offsetHeight,
                canvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
                pageBg: page ? getComputedStyle(page).backgroundColor : null,
                controls,
                debugBridge: typeof window.__geomine,
                captureApi: typeof window.geomineCapture,
                chartCanvas: Boolean(document.querySelector('[data-testid="paper-section-chart"] canvas')),
                stageCanvas: Boolean(document.querySelector('.model-stage canvas')),
                overlayText: document.querySelector('.measure-overlay')?.textContent?.trim() || '',
                virtualInset: document.querySelector('[data-testid="virtual-inset"]')?.innerText || '',
                legendCount: document.querySelectorAll('.paper-legend .legend-item').length,
                overflowX: document.documentElement.scrollWidth > innerWidth,
            }
        })()`)
        const domSpecific = figure.id === 'fig5-5'
            ? dom.overlayText.includes('D =') && dom.overlayText.includes('8242.045 m')
            : figure.id === 'fig5-7'
                ? dom.virtualInset.includes('煤3-1') && dom.virtualInset.includes('版本 7')
                : true
        check(`${figure.id} clean=1 纯白固定构图无控件、预览 1920×1080 且不挂调试桥`,
            dom.url === `/thesis/${PROJECT_ID}/${figure.id}?version=${VERSION_ID}&clean=1&mode=section`
            && dom.clean === '1' && dom.figureId === figure.id && dom.ready === '1'
            && dom.previewSize === '1920x1080' && dom.canvasW === 1920 && dom.canvasH === 1080
            && dom.canvasBg === 'rgb(255, 255, 255)' && dom.pageBg === 'rgb(255, 255, 255)'
            && dom.controls === 0 && dom.debugBridge === 'undefined' && dom.captureApi === 'object'
            && (figure.kind === '2d' ? dom.chartCanvas : dom.stageCanvas)
            && dom.legendCount === 8 && domSpecific && dom.overflowX === false,
            JSON.stringify(dom))
        await screenshot(`p6f-${figure.id}-clean-1920`)
        const payload = await exportViaApi()
        const saved = saveExportPayload(payload)
        if (payload.ok) p6f.exports[figure.id] = { file: payload.file, provenanceFile: payload.provenanceFile, sha256: payload.sha256 }
        const prov = payload.ok ? payload.provenance : {}
        const output = prov.output || {}
        const fileHash = saved.ok ? saved.hash : ''
        p6f.exports[figure.id] = {
            ...(p6f.exports[figure.id] || {}),
            sha256: fileHash,
            provenanceShaMatch: output.sha256 === fileHash,
            file: payload.file,
        }
        if (payload.ok) figureProvenance[figure.id] = prov
        check(`${figure.id} exportPng 返回 Blob/provenance，PNG 3840×2160 四角纯白不透明且哈希对应`,
            payload.ok && saved.ok
            && payload.blobType === 'image/png'
            && payload.blobSize === saved.size
            && payload.sha256 === fileHash
            && payload.provenanceFile === payload.file.replace(/\.png$/, '.provenance.json')
            && payload.revision === ready.value.revision
            && payload.keys.includes('blob') && payload.keys.includes('provenance')
            && !saved.info.error && saved.info.width === 3840 && saved.info.height === 2160
            && saved.info.corners.every(pixel => pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255)
            && saved.info.alphaMin === 255
            && saved.info.colors >= 20 && saved.info.whiteRatio < 0.999
            && saved.info.sha256 === fileHash
            && output.sha256 === fileHash && output.width === 3840 && output.height === 2160
            && output.previewWidth === 1920 && output.previewHeight === 1080
            && output.dpr === 2 && output.supersample === 2
            && output.background === '#FFFFFF' && output.format === 'PNG'
            && output.byteLength === saved.size,
            JSON.stringify({
                ok: payload.ok, error: payload.message, sha: fileHash.slice(0, 16),
                provSha: String(output.sha256 || '').slice(0, 16),
                info: saved.ok ? { ...saved.info, corners: saved.info.corners } : saved,
                size: saved.ok ? saved.size : null, provSize: output.byteLength,
            }))
        const requests = Array.isArray(prov.requests) ? prov.requests : []
        const provText = JSON.stringify(prov)
        const origin = prov.origin || {}
        const versionOrigin = version.originM || {}
        const requestSection = prov.analysis?.section || {}
        const requestCorridor = prov.analysis?.corridor || null
        const requestVirtual = prov.analysis?.virtualBorehole || null
        const boreholeInput = prov.boreholeInput || {}
        const coreProvOk = prov.figureId === figure.id && prov.projectId === PROJECT_ID
            && prov.versionId === VERSION_ID && prov.source === 'java' && prov.displayZScale === 20
            && typeof prov.appCommit === 'string' && prov.appCommit.length >= 7
            && prov.buildCommit === prov.appCommit && Number.isFinite(Date.parse(prov.exportedAt))
            && Array.isArray(prov.visibleLayers) && prov.visibleLayers.length === 8
            && Array.isArray(prov.visibleObjects) && prov.visibleObjects.length === 8
            && Math.abs(Number(origin.x) - Number(versionOrigin.x)) < 1e-6
            && Math.abs(Number(origin.y) - Number(versionOrigin.y)) < 1e-6
            && Math.abs(Number(origin.z) - Number(versionOrigin.z)) < 1e-6
            && origin.displayZScale === 20 && origin.source === 'version.originM'
            && prov.package?.catalogSha256 === version.catalogSha256
            && prov.package?.packageManifestSha256 === version.packageManifestSha256
            && prov.package?.boreholeSnapshotSha256 === version.boreholeSnapshotSha256
            && boreholeInput.scope === 'RESOURCE' && boreholeInput.useResourceBoreholes === true
            && boreholeInput.requestedVersionId === VERSION_ID
            && typeof boreholeInput.sourceVersionId === 'string' && boreholeInput.sourceVersionId.length > 0
            && boreholeInput.frozenBoreholeSnapshotSha256 === version.boreholeSnapshotSha256
            && requests.length >= 6
            && requests.every(item => typeof item.method === 'string' && String(item.path).startsWith('/api/v1/'))
            && requests.some(item => item.method === 'GET' && item.path === `/api/v1/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets`)
            && requests.some(item => item.method === 'POST' && item.path === `/api/v1/projects/${PROJECT_ID}/analysis/section`)
            && requests.some(item => item.path === '/api/v1/auth/login' && item.params?.redacted === true)
            && !provText.includes('Bearer ') && (!process.env.DEMO_ADMIN_PASSWORD || !provText.includes(process.env.DEMO_ADMIN_PASSWORD))
            && !provText.includes('accessToken') && !/authorization"\s*:\s*"Bearer/i.test(provText)
            && typeof requestSection.algorithmVersion === 'string' && /^[0-9a-f]{64}$/.test(String(requestSection.responseSha256 || ''))
            && requestSection.resultSummary?.objectCount === 8 && requestSection.resultSummary?.ringCount === 27
            && boreholeInput.responses?.sectionSha256 === requestSection.responseSha256
        const figureProvOk = figure.id === 'fig5-6'
            ? prov.camera === null && prov.projection?.type === '2d'
                && requestCorridor?.resultSummary?.holeCount === 16
                && requestCorridor?.resultSummary?.segmentCount === 305
                && typeof requestCorridor?.algorithmVersion === 'string'
                && /^[0-9a-f]{64}$/.test(String(requestCorridor?.responseSha256 || ''))
                && requestCorridor?.sourceRefs?.count > 0
                && /^[0-9a-f]{64}$/.test(String(requestCorridor?.sourceRefs?.sha256 || ''))
                && boreholeInput.responses?.corridorSha256 === requestCorridor?.responseSha256
                && prov.section?.dualRequest === true
                && prov.section?.objects === 8 && prov.section?.rings === 27
                && prov.section?.corridor?.holeCount === 16 && prov.section?.corridor?.segmentCount === 305
                && prov.chart?.boreholeSource === 'section-boreholes'
                && prov.chart?.boreholes === 16 && prov.chart?.segments === 305
                && network.section.length === 1 && network.corridor.length === 1
                && network.section[0]?.postData === network.corridor[0]?.postData
            : figure.id === 'fig5-7'
                ? prov.camera?.type === 'perspective' && prov.camera?.fov === 45
                    && prov.camera?.near === 1 && prov.camera?.far === 500000
                    && prov.projection?.type === 'perspective'
                    && requestVirtual?.resultSummary?.layerCount >= 1
                    && requestVirtual?.resultSummary?.usedNeighbors >= 1
                    && /^[0-9a-f]{64}$/.test(String(requestVirtual?.responseSha256 || ''))
                    && requestVirtual?.sourceRefs?.count > 0
                    && boreholeInput.responses?.virtualBoreholeSha256 === requestVirtual?.responseSha256
                    && prov.virtualBorehole?.modelVersionId === VERSION_ID
                    && Math.abs(prov.virtualBorehole?.point?.x - 37428072.485) < 1e-6
                    && Math.abs(prov.virtualBorehole?.point?.y - 4300144.085) < 1e-6
                    && prov.virtualBorehole?.coal31
                : figure.id === 'fig5-5'
                    ? prov.camera?.type === 'perspective' && prov.camera?.fov === 45
                        && prov.camera?.near === 1 && prov.camera?.far === 500000
                        && prov.projection?.type === 'perspective'
                        && Math.abs((prov.measure?.distanceM ?? 0) - 8242.045322599455) < 1e-6
                        && prov.measure?.distanceText === '8242.045 m'
                        && Math.abs((prov.measure?.p1?.x ?? 0) - 37422090.05) < 1e-6
                        && Math.abs((prov.measure?.p2?.y ?? 0) - 4300395.08) < 1e-6
                    : prov.camera?.type === 'perspective' && prov.camera?.fov === 45
                        && prov.camera?.near === 1 && prov.camera?.far === 500000
                        && prov.projection?.type === 'perspective'
                        && requestCorridor === null && requestVirtual === null
                        && prov.section?.objects === 8 && prov.section?.rings === 27
                        && prov.section?.a?.x === 37421672.485 && prov.section?.b?.x === 37434472.485
        check(`${figure.id} provenance 完整（机位/投影/原点/请求脱敏/分析摘要/包哈希/全量孔来源）与图号口径`,
            coreProvOk && figureProvOk,
            JSON.stringify({
                core: {
                    fig: prov.figureId, origin, requests: requests.length,
                    section: requestSection.resultSummary, borehole: {
                        scope: boreholeInput.scope, sourceVersionId: boreholeInput.sourceVersionId,
                    },
                },
                figure: {
                    camera: prov.camera, projection: prov.projection,
                    corridor: requestCorridor?.resultSummary, virtual: requestVirtual?.resultSummary,
                    measure: prov.measure?.distanceText,
                },
                figureProvOk,
                network: { section: network.section.length, corridor: network.corridor.length },
            }))
    }

    // 3.4 clean=0 只读图注与状态（导出仍去页面图注）
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=0&mode=section`)
    await waitForCaptureApi(30000)
    await waitForThesisSettled(90000)
    await sleep(300)
    const clean0Dom = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('[data-testid="paper-canvas"]')
        const caption = document.querySelector('[data-testid="thesis-caption"]')
        const status = document.querySelector('[data-testid="thesis-status"]')
        return {
            clean: page?.dataset.clean,
            ready: page?.dataset.ready,
            canvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
            hasCaption: Boolean(caption),
            captionText: caption?.innerText || '',
            statusText: status?.innerText || '',
            controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] input, [data-testid="thesis-page"] select, [data-testid="thesis-page"] [role="button"]').length,
            captionInsideCanvas: Boolean(canvas?.querySelector('[data-testid="thesis-caption"]')),
            overflowX: document.documentElement.scrollWidth > innerWidth,
        }
    })()`)
    check('clean=0 仅显示只读图注与状态、无控件，图注不在导出画布内',
        clean0Dom.clean === '0' && clean0Dom.ready === '1'
        && clean0Dom.canvasBg === 'rgb(255, 255, 255)'
        && clean0Dom.hasCaption && clean0Dom.captionText.includes('图注')
        && clean0Dom.statusText.includes('就绪')
        && clean0Dom.controls === 0 && clean0Dom.captionInsideCanvas === false
        && clean0Dom.overflowX === false,
        JSON.stringify(clean0Dom))
    await screenshot('p6f-fig5-6-clean0-1920')
    const clean0Payload = await exportViaApi()
    const clean0Saved = saveExportPayload(clean0Payload, CLEAN0_DIR)
    const clean1Sha = p6f.exports['fig5-6']?.sha256 || ''
    check('clean=0 导出仍得到无图注的 3840×2160 白底 PNG（与 clean=1 同构图同哈希）',
        clean0Payload.ok && clean0Saved.ok && !clean0Saved.info.error
        && clean0Saved.info.width === 3840 && clean0Saved.info.height === 2160
        && clean0Saved.info.corners.every(pixel => pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255)
        && clean0Saved.info.alphaMin === 255
        && clean0Saved.hash === clean0Payload.sha256
        && clean0Payload.provenance?.output?.sha256 === clean0Saved.hash
        && clean0Saved.hash === clean1Sha,
        JSON.stringify({
            hash: clean0Saved.ok ? clean0Saved.hash.slice(0, 16) : '',
            clean1: clean1Sha.slice(0, 16),
            error: clean0Payload.message,
        }))

    // 3.5 旧 URL 规范化跳转与旧 fig5-8 / 非法图号 / 缺版本 / 非法参数
    await navigate(`${BASE}/thesis/${PROJECT_ID}?fig=fig5-6&version=${VERSION_ID}`)
    const legacyThesisUrl = await poll(`location.pathname === '/thesis/${PROJECT_ID}/fig5-6' && location.search.includes('version=${VERSION_ID}') && location.search.includes('clean=1') ? 1 : 0`, { timeout: 20000 })
    const legacyThesisReady = await waitForCaptureApi(30000)
        ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => ({ ok: true, value: v })).catch(e => ({ ok: false, code: e.code || e.name }))`)
        : { ok: false }
    check('旧 /thesis/7?fig=fig5-6&version=7 规范化跳转到规范地址并可导出',
        legacyThesisUrl === 1 && legacyThesisReady.ok && legacyThesisReady.value.figureId === 'fig5-6'
        && legacyThesisReady.value.versionId === VERSION_ID,
        JSON.stringify({ url: await evaluate('location.pathname + location.search'), ready: legacyThesisReady }))

    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&capture=fig5-6`)
    const captureCompatUrl = await poll(`location.pathname === '/thesis/${PROJECT_ID}/fig5-6' && location.search.includes('version=${VERSION_ID}') && location.search.includes('clean=1') ? 1 : 0`, { timeout: 20000 })
    const captureCompatReady = await waitForCaptureApi(30000)
        ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => ({ ok: true, value: v })).catch(e => ({ ok: false, code: e.code || e.name }))`)
        : { ok: false }
    check('旧 /workspace/7?version=7&capture=fig5-6 规范化跳转到规范地址并可导出',
        captureCompatUrl === 1 && captureCompatReady.ok && captureCompatReady.value.figureId === 'fig5-6',
        JSON.stringify({ url: await evaluate('location.pathname + location.search'), ready: captureCompatReady }))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-8?version=${VERSION_ID}`)
    const fig58Target = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=settlement') ? 1 : 0`, { timeout: 20000 })
    const fig58State = await evaluateJson(`({ capture: typeof window.geomineCapture, text: document.body.innerText.includes('沉陷') })`)
    check('旧 fig5-8 回同版本沉陷工具且不创建导出对象',
        fig58Target === 1 && fig58State.capture === 'undefined' && await poll(`document.querySelector('.workspace-grid') ? 1 : 0`, { timeout: 20000 }) === 1,
        JSON.stringify({ url: await evaluate('location.pathname + location.search'), ...fig58State }))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-9?version=${VERSION_ID}`)
    const invalidFig = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('invalidFigure=fig5-9') && document.body.innerText.includes('无效的图号') ? 1 : 0`, { timeout: 30000 })
    const invalidFigState = await evaluateJson(`({ capture: typeof window.geomineCapture, thesisPage: Boolean(document.querySelector('[data-testid="thesis-page"]')) })`)
    check('非法图号回工作台明确提示且不创建导出对象',
        invalidFig === 1 && invalidFigState.capture === 'undefined' && invalidFigState.thesisPage === false,
        JSON.stringify({ url: await evaluate('location.pathname + location.search'), ...invalidFigState }))

    const networkBeforeMissing = network.all.length
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6`)
    const missingVersion = await poll(`(() => {
        const p = document.querySelector('[data-testid="thesis-page"]')
        return p && p.dataset.errorCode === 'MISSING_VERSION' && document.querySelector('[data-testid="thesis-error"]') ? 1 : 0
    })()`, { timeout: 30000 })
    const missingVersionState = await evaluateJson(`(() => {
        const error = document.querySelector('[data-testid="thesis-error"]')
        return {
            text: error?.innerText || '',
            capture: typeof window.geomineCapture,
            url: location.pathname + location.search,
        }
    })()`)
    const missingJavaRequests = network.all.slice(networkBeforeMissing).filter(item => {
        try { return new URL(item.url).pathname.includes('/java-api/v1/') } catch { return false }
    })
    check('缺版本明确报错且不静默取活动版本（无 Java 请求、无导出对象）',
        missingVersion === 1 && missingVersionState.text.includes('缺少版本参数')
        && missingVersionState.text.includes('version')
        && missingVersionState.capture === 'undefined'
        && missingJavaRequests.length === 0,
        JSON.stringify({ ...missingVersionState, javaRequests: missingJavaRequests.map(item => item.url) }))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=2`)
    const invalidClean = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode === 'INVALID_PARAM' && document.querySelector('[data-testid="thesis-error"]') ? 1 : 0`, { timeout: 20000 })
    const invalidCleanState = await evaluateJson(`({ text: document.querySelector('[data-testid="thesis-error"]')?.innerText || '', capture: typeof window.geomineCapture })`)
    check('非法参数 clean=2 明确报错且不创建导出对象',
        invalidClean === 1 && invalidCleanState.text.includes('clean') && invalidCleanState.capture === 'undefined',
        JSON.stringify(invalidCleanState))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&mode=evil`)
    const invalidMode = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode === 'INVALID_PARAM' && document.querySelector('[data-testid="thesis-error"]') ? 1 : 0`, { timeout: 20000 })
    const invalidModeState = await evaluateJson(`({ text: document.querySelector('[data-testid="thesis-error"]')?.innerText || '', capture: typeof window.geomineCapture })`)
    check('非法参数 mode=evil 明确报错（mode 只决定 Esc 返回白名单，不作任意跳转）',
        invalidMode === 1 && invalidModeState.text.includes('mode') && invalidModeState.capture === 'undefined',
        JSON.stringify(invalidModeState))

    // 3.6 401/403/404/业务错误阻止出图并明确原因（CDP Fetch 注入）
    await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/java-api/v1/projects*', requestStage: 'Request' }],
    })
    for (const auth of [
        { mode: 'auth401', code: 'AUTH_401', expect: '登录已失效（401）' },
        { mode: 'auth403', code: 'FORBIDDEN_403', expect: '无权限（403）' },
        { mode: 'auth404', code: 'NOT_FOUND_404', expect: '未找到（404）' },
        { mode: 'business', code: 'BUSINESS_ERROR', expect: '注入业务错误' },
    ]) {
        injectionMode = auth.mode
        await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section`)
        const settled = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode && document.querySelector('[data-testid="thesis-error"]') ? 1 : 0`, { timeout: 30000 })
        const state = await evaluateJson(`(async () => {
            const page = document.querySelector('[data-testid="thesis-page"]')
            const errorEl = document.querySelector('[data-testid="thesis-error"]')
            let ready, exported
            try { ready = { ok: true, value: await window.geomineCapture.ready({ timeoutMs: 20000 }) } }
            catch (e) { ready = { ok: false, code: e.code || e.name, message: e.message } }
            try { exported = { ok: true, value: await window.geomineCapture.exportPng({ revision: 1 }) } }
            catch (e) { exported = { ok: false, code: e.code || e.name, message: e.message } }
            return {
                errorCode: page?.dataset.errorCode || '',
                text: errorEl?.innerText || '',
                capture: typeof window.geomineCapture,
                ready, exported,
            }
        })()`)
        injectionMode = null
        p6f.auth[auth.mode] = { errorCode: state.errorCode, readyCode: state.ready.code, expect: auth.expect }
        check(`${auth.code} 阻止出图并明确原因（页面 + ready/exportPng 均拒绝）`,
            settled === 1 && state.errorCode === auth.code
            && state.text.includes(auth.expect.replace('（401）', '').replace('（403）', '').replace('（404）', ''))
            && state.capture === 'object'
            && state.ready.ok === false && state.ready.code === auth.code
            && state.exported.ok === false && state.exported.code === auth.code
            && !state.exported.value,
            JSON.stringify({ auth: auth.mode, state }))
    }
    await send('Fetch.disable')

    // 3.7 revision：并发拒绝、切路由取消旧导出并使旧 revision 失效、离开注销
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-4?version=${VERSION_ID}&clean=1&mode=section`)
    await waitForCaptureApi(30000)
    const concurrency = await evaluateJson(`(async () => {
        const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
        const first = window.geomineCapture.exportPng({ revision: info.revision })
            .then(result => ({ ok: true, file: result.file }))
            .catch(error => ({ ok: false, code: error.code || error.name, message: error.message }))
        let second
        try {
            await window.geomineCapture.exportPng({ revision: info.revision })
            second = { ok: true }
        } catch (error) {
            second = { ok: false, code: error.code || error.name, message: error.message }
        }
        const firstResult = await first
        return { info, firstResult, second }
    })()`)
    check('并发导出被拒绝（CONCURRENT_EXPORT），原导出正常结束',
        concurrency.second.ok === false && concurrency.second.code === 'CONCURRENT_EXPORT'
        && concurrency.firstResult.ok === true,
        JSON.stringify(concurrency))

    const cancelScenario = await evaluateJson(`(async () => {
        const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
        const pending = window.geomineCapture.exportPng({ revision: info.revision })
            .then(result => ({ ok: true, file: result.file, sha256: result.sha256 }))
            .catch(error => ({ ok: false, code: error.code || error.name, message: error.message }))
        await new Promise(resolve => setTimeout(resolve, 15))
        history.pushState({}, '', '/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section')
        window.dispatchEvent(new PopStateEvent('popstate'))
        const oldExport = await pending
        return { info, oldExport, url: location.pathname + location.search }
    })()`)
    await waitForThesisSettled(90000)
    const newRevisionInfo = await evaluateJson(`(async () => {
        const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
        let stale
        try {
            await window.geomineCapture.exportPng({ revision: ${Number(cancelScenario.info.revision)} })
            stale = { ok: true }
        } catch (error) {
            stale = { ok: false, code: error.code || error.name, message: error.message }
        }
        return { info, stale, url: location.pathname + location.search }
    })()`)
    check('切路由取消旧导出，路由变化后旧 revision 失效（STALE_REVISION）',
        cancelScenario.oldExport.ok === false
        && ['CANCELLED', 'STALE_REVISION'].includes(cancelScenario.oldExport.code)
        && cancelScenario.url === `/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section`
        && newRevisionInfo.url === cancelScenario.url
        && newRevisionInfo.info.figureId === 'fig5-6'
        && newRevisionInfo.info.revision > cancelScenario.info.revision
        && newRevisionInfo.stale.ok === false && newRevisionInfo.stale.code === 'STALE_REVISION',
        JSON.stringify({ cancelScenario, newRevisionInfo }))

    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}`)
    await poll(`document.querySelector('[data-testid="workspace-page"]') ? 1 : 0`, { timeout: 20000 })
    const leftThesis = await evaluateJson(`({ capture: typeof window.geomineCapture, debug: typeof window.__geomine, path: location.pathname })`)
    check('离开白底路由注销 window.geomineCapture（不残留导出对象）',
        leftThesis.capture === 'undefined' && leftThesis.path === `/workspace/${PROJECT_ID}`,
        JSON.stringify(leftThesis))

    // 3.8 Esc 回到同项目同版本白名单 mode；缺省回默认模型
    async function pressEscape() {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    }

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-4?version=${VERSION_ID}&clean=1&mode=clip`)
    await waitForCaptureApi(30000)
    await waitForThesisSettled(90000)
    await pressEscape()
    const escClipUrl = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=clip') ? 1 : 0`, { timeout: 20000 })
    const escClipPanel = await poll(`document.querySelector('.clip-panel') ? 1 : 0`, { timeout: 20000 })
    check('Esc 返回同项目同版本白名单 mode=clip（恢复剖切工具）',
        escClipUrl === 1 && escClipPanel === 1,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-4?version=${VERSION_ID}&clean=1`)
    await waitForCaptureApi(30000)
    await waitForThesisSettled(90000)
    await pressEscape()
    const escDefaultUrl = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && !location.search.includes('mode=') ? 1 : 0`, { timeout: 20000 })
    const escDefaultModel = await poll(`document.querySelector('.resource-explorer') ? 1 : 0`, { timeout: 20000 })
    check('Esc 无 mode 时回同项目同版本默认模型视图',
        escDefaultUrl === 1 && escDefaultModel === 1,
        await evaluate('location.pathname + location.search'))

    // 3.9 1280×800 白底布局（clean=1 / clean=0）
    await setViewport(1280, 800)
    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=statistics`)
    await waitForCaptureApi(30000)
    await waitForThesisSettled(90000)
    await sleep(300)
    const thesis1280Clean = await evaluateJson(`(() => {
        const fit = document.querySelector('.preview-fit')?.getBoundingClientRect()
        const canvas = document.querySelector('[data-testid="paper-canvas"]')
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            fitInside: fit ? fit.left >= -1 && fit.top >= -1 && fit.right <= innerWidth + 1 && fit.bottom <= innerHeight + 1 : false,
            canvasLogical: canvas ? canvas.offsetWidth + 'x' + canvas.offsetHeight : '',
            controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, .capture-caption').length,
            clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        }
    })()`)
    await screenshot('p6f-fig5-6-clean-1280')
    check('1280×800 白底 clean=1 无横向溢出、1920×1080 逻辑预览适配视口且无控件',
        !thesis1280Clean.overflowX && thesis1280Clean.fitInside
        && thesis1280Clean.canvasLogical === '1920x1080'
        && thesis1280Clean.controls === 0 && thesis1280Clean.clean === '1',
        JSON.stringify(thesis1280Clean))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=0&mode=statistics`)
    await waitForCaptureApi(30000)
    await waitForThesisSettled(90000)
    await sleep(300)
    const thesis1280Clean0 = await evaluateJson(`(() => {
        const fit = document.querySelector('.preview-fit')?.getBoundingClientRect()
        const caption = document.querySelector('[data-testid="thesis-caption"]')?.getBoundingClientRect()
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            fitInside: fit ? fit.left >= -1 && fit.top >= -1 && fit.right <= innerWidth + 1 && fit.bottom <= innerHeight + 1 : false,
            captionInView: caption ? caption.bottom <= innerHeight + 1 && caption.width > 100 : false,
            controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a').length,
        }
    })()`)
    await screenshot('p6f-fig5-6-clean0-1280')
    check('1280×800 白底 clean=0 图注在视口内且无横向溢出',
        !thesis1280Clean0.overflowX && thesis1280Clean0.fitInside && thesis1280Clean0.captionInView
        && thesis1280Clean0.controls === 0,
        JSON.stringify(thesis1280Clean0))
    await setViewport(1920, 1080)
    await sleep(300)

    // ==================== 4. 帧导出同步（P6f）：同场景、暂停时钟、慢帧等待/超时/恢复 ====================
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: FRAME_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: FRAME_DIR, eventsEnabled: true })

    // 4.1 三轴剖切扫掠：逐帧等待封口构建与渲染完成，manifest 记录实际参数/快照键/哈希，恢复位置与游标
    clearDir(FRAME_DIR)
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    await evaluate(`__geomine.handles.analysisToolStore.enable('clip')`)
    await poll(`(() => { const s = __geomine.animation.sweep(); return s.target === 'clip' && s.step > 0 ? 1 : 0 })()`, { timeout: 20000 })
    const clipExport = await evaluateJson(`(async () => {
        const s = __geomine.animation.sweep()
        const start = s.start
        const end = s.start + (s.end - s.start) * 0.12
        __geomine.animation.setSweep({ start, end, step: Math.abs(end - start) / 3 })
        __geomine.link.seek(3200, 'remote')
        const before = {
            sweep: __geomine.animation.sweep(),
            cursorS: __geomine.link.state().cursorS,
        }
        const result = await __geomine.animation.exportFrames({ mode: 'sweep', maxFrames: 4, download: true, prefix: 'p6f-clip' })
        const after = {
            sweep: __geomine.animation.sweep(),
            cursorS: __geomine.link.state().cursorS,
            path: location.pathname + location.search,
            captureApi: typeof window.geomineCapture,
        }
        return { before, result, after }
    })()`)
    await sleep(1600)
    const clipPngs = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6f-clip') && name.endsWith('.png')).sort()
    const clipManifestPath = path.join(FRAME_DIR, 'p6f-clip_manifest.json')
    const clipManifest = existsSync(clipManifestPath) ? JSON.parse(readFileSync(clipManifestPath, 'utf8')) : null
    sweepManifest = clipManifest
    let clipFramesOk = clipExport.result?.supported === true && clipExport.result?.status === 'ok'
        && clipExport.result?.frameCount === 4 && clipPngs.length === 4
        && Boolean(clipManifest) && clipManifest.frames?.length === 4
        && clipManifest.frames.map(frame => frame.frameIndex).join(',') === '0,1,2,3'
        && new Set(clipManifest.frames.map(frame => frame.sha256)).size >= 2
    const clipSnapshotKeys = []
    if (clipFramesOk) {
        for (const frame of clipManifest.frames) {
            const file = path.join(FRAME_DIR, frame.file)
            if (!existsSync(file)) { clipFramesOk = false; break }
            const info = inspectPng(file)
            const hash = sha256File(file)
            clipSnapshotKeys.push(frame.snapshotKey)
            if (info.error || hash !== frame.sha256 || frame.status !== 'ok'
                || typeof frame.time !== 'number' || !frame.snapshotKey
                || !String(frame.snapshotKey).startsWith('clip|')
                || frame.params?.target !== 'clip' || !['x', 'y', 'z'].includes(frame.params?.axis)
                || typeof frame.params?.buildId !== 'number'
                || typeof frame.params?.capBuildId !== 'number'
                || frame.params?.capEnabled !== true
                || typeof frame.params?.worldPosition !== 'number'
                || typeof frame.params?.snapshotKey !== 'string'
                || frame.params.snapshotKey !== frame.snapshotKey) {
                clipFramesOk = false
                break
            }
        }
    }
    const clipRestoreOk = clipExport.result?.restored?.applied === true
        && Math.abs(clipExport.after.sweep.current - clipExport.before.sweep.current) < 1e-6
        && clipExport.after.sweep.playing === clipExport.before.sweep.playing
        && clipExport.after.cursorS === clipExport.before.cursorS
        && clipExport.after.path === `/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`
        && clipExport.after.captureApi === 'undefined'
    check('剖切扫掠帧导出：4 帧同步捕获、manifest 实际参数/快照键/哈希且恢复位置游标播放状态',
        clipFramesOk && clipRestoreOk && new Set(clipSnapshotKeys).size === 4,
        JSON.stringify({
            result: clipExport.result && { supported: clipExport.result.supported, status: clipExport.result.status, n: clipExport.result.frameCount },
            pngs: clipPngs, restored: clipExport.result?.restored,
            before: clipExport.before, after: clipExport.after,
            manifest: clipManifest && clipManifest.frames.map(frame => ({ i: frame.frameIndex, key: frame.snapshotKey, cap: frame.params?.capBuildId })),
        }))

    // 4.2 沉陷阶段：暂停时钟，逐阶段等待 GPU 绑定与渲染完成，恢复阶段/播放状态
    await evaluate(`__geomine.disableClip()`)
    await sleep(400)
    await evaluate(`__geomine.settlement.enable(true)`)
    const settleOn = await poll(`(() => { const i = __geomine.settlement.info(); return i.enabled && i.boundLayers === 8 ? 1 : 0 })()`, { timeout: 120000 })
    const settleExport = await evaluateJson(`(async () => {
        __geomine.settlement.play(true)
        await new Promise(resolve => setTimeout(resolve, 80))
        const before = {
            info: __geomine.settlement.info(),
            sweep: __geomine.animation.sweep(),
            cursorS: __geomine.link.state().cursorS,
        }
        const result = await __geomine.animation.exportFrames({ mode: 'settlement', download: true, prefix: 'p6f-settle' })
        const after = {
            info: __geomine.settlement.info(),
            sweep: __geomine.animation.sweep(),
            cursorS: __geomine.link.state().cursorS,
        }
        __geomine.settlement.play(false)
        return { before, result, after }
    })()`)
    await sleep(1800)
    const settlePngs = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6f-settle') && name.endsWith('.png')).sort()
    const settleManifestPath = path.join(FRAME_DIR, 'p6f-settle_manifest.json')
    const settleManifestData = existsSync(settleManifestPath) ? JSON.parse(readFileSync(settleManifestPath, 'utf8')) : null
    settleManifest = settleManifestData
    let settleFramesOk = settleOn === 1 && settleExport.result?.supported === true
        && settleExport.result?.frameCount === 4 && settlePngs.length === 4
        && Boolean(settleManifestData) && settleManifestData.frames?.length === 4
        && settleManifestData.frames.map(frame => frame.time).join(',') === '0,3,6,12'
        && new Set(settleManifestData.frames.map(frame => frame.sha256)).size >= 2
    if (settleFramesOk) {
        for (const frame of settleManifestData.frames) {
            const file = path.join(FRAME_DIR, frame.file)
            if (!existsSync(file)) { settleFramesOk = false; break }
            const info = inspectPng(file)
            const hash = sha256File(file)
            if (info.error || hash !== frame.sha256 || frame.status !== 'ok'
                || frame.timeUnit !== 'months' || typeof frame.time !== 'number'
                || !frame.snapshotKey || !String(frame.snapshotKey).startsWith('settlement|')
                || typeof frame.params?.stageIndex !== 'number'
                || typeof frame.params?.months !== 'number'
                || frame.params?.appliedStageIndex !== frame.params?.stageIndex
                || frame.params?.boundLayers !== 8
                || frame.params?.snapshotKey !== frame.snapshotKey) {
                settleFramesOk = false
                break
            }
        }
    }
    const settleRestoreOk = settleExport.result?.restored?.applied === true
        && settleExport.after.info.stageIndex === settleExport.before.info.stageIndex
        && settleExport.after.info.playing === true
        && settleExport.after.info.baselineCompare === settleExport.before.info.baselineCompare
        && settleExport.after.cursorS === settleExport.before.cursorS
    check('沉陷阶段帧导出：4 阶段同步捕获、manifest 实际参数/快照键/哈希且恢复阶段与播放状态',
        settleFramesOk && settleRestoreOk,
        JSON.stringify({
            settleOn, pngs: settlePngs,
            result: settleExport.result && { supported: settleExport.result.supported, status: settleExport.result.status, n: settleExport.result.frameCount },
            restored: settleExport.result?.restored,
            before: { stage: settleExport.before.info.stageIndex, playing: settleExport.before.info.playing },
            after: { stage: settleExport.after.info.stageIndex, playing: settleExport.after.info.playing },
            manifest: settleManifestData && settleManifestData.frames.map(frame => ({ time: frame.time, key: frame.snapshotKey, stage: frame.params?.stageIndex })),
        }))
    await evaluate(`__geomine.settlement.enable(false)`)
    await sleep(400)

    // 4.3 剖面扫掠慢帧：延迟响应下等待目标剖面与填充完成后再捕获，并恢复位置/游标
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=section&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`(() => { const i = __geomine.section.info(); const s = __geomine.animation.sweep(); return i.built && s.target === 'section' && s.step > 0 ? 1 : 0 })()`, { timeout: 90000 })
    await evaluate(`__geomine.link.seek(6400, 'remote')`)
    await poll(`__geomine.link.state().cursorS === 6400 ? 1 : 0`, { timeout: 10000 })
    await evaluate(`(() => { __geomine.animation.setSweep({ start: 0, end: 60, step: 30 }); return true })()`)
    await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/java-api/v1/projects/*/analysis/section*', requestStage: 'Request' }],
    })
    injectionMode = 'sectionSlow'
    const slowExport = await evaluateJson(`(async () => {
        const before = { sweep: __geomine.animation.sweep(), cursorS: __geomine.link.state().cursorS }
        const result = await __geomine.animation.exportFrames({ mode: 'sweep', maxFrames: 3, download: true, prefix: 'p6f-slow', frameTimeoutMs: 8000 })
        const after = { sweep: __geomine.animation.sweep(), cursorS: __geomine.link.state().cursorS }
        return { before, result, after }
    })()`)
    await sleep(1600)
    const slowPngs = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6f-slow') && name.endsWith('.png')).sort()
    const slowManifestPath = path.join(FRAME_DIR, 'p6f-slow_manifest.json')
    const slowManifest = existsSync(slowManifestPath) ? JSON.parse(readFileSync(slowManifestPath, 'utf8')) : null
    let slowFramesOk = slowExport.result?.supported === true && slowExport.result?.status === 'ok'
        && slowExport.result?.frameCount === 3 && slowPngs.length === 3
        && Boolean(slowManifest) && slowManifest.frames?.length === 3
        && new Set(slowManifest.frames.map(frame => frame.sha256)).size >= 2
    if (slowFramesOk) {
        for (const frame of slowManifest.frames) {
            const file = path.join(FRAME_DIR, frame.file)
            if (!existsSync(file)) { slowFramesOk = false; break }
            const info = inspectPng(file)
            const hash = sha256File(file)
            const line = frame.params?.line
            const resultLine = frame.params?.resultLine
            const lineMatches = Boolean(line && resultLine)
                && Math.abs(line.a.x - resultLine.a.x) <= 1e-3 && Math.abs(line.a.y - resultLine.a.y) <= 1e-3
                && Math.abs(line.b.x - resultLine.b.x) <= 1e-3 && Math.abs(line.b.y - resultLine.b.y) <= 1e-3
            if (info.error || hash !== frame.sha256 || frame.status !== 'ok'
                || !frame.snapshotKey || !frame.params?.ringSnapshotKey
                || frame.params?.sectionStale !== false || frame.params?.fillBuilt !== true
                || frame.params?.appliedSeq === null || typeof frame.params?.appliedSeq !== 'number'
                || !lineMatches) {
                slowFramesOk = false
                break
            }
        }
    }
    const slowRestoreOk = slowExport.result?.restored?.applied === true
        && Math.abs(slowExport.after.sweep.current - slowExport.before.sweep.current) < 1e-6
        && slowExport.after.cursorS === slowExport.before.cursorS
        && slowManifest?.restored?.applied === true
    check('慢帧剖面扫掠：延迟响应下按目标剖面快照/填充完成捕获并恢复位置与游标',
        slowFramesOk && slowRestoreOk,
        JSON.stringify({
            pngs: slowPngs,
            result: slowExport.result && { supported: slowExport.result.supported, status: slowExport.result.status, n: slowExport.result.frameCount },
            restored: slowExport.result?.restored,
            manifest: slowManifest && slowManifest.frames.map(frame => ({ i: frame.frameIndex, key: frame.snapshotKey, applied: frame.params?.appliedSeq })),
        }))
    injectionMode = null
    await send('Fetch.disable')
    await sleep(300)

    // 4.4 慢帧超时：标失败、不补旧帧，并在同会话恢复导出前状态
    // 使用未命中环缓存的新偏移（400/460 m），确保首帧必须等待被延迟的分析响应。
    await evaluate(`(() => { __geomine.animation.setSweep({ start: 400, end: 460, step: 30 }); return true })()`)
    await sleep(200)
    await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/java-api/v1/projects/*/analysis/section*', requestStage: 'Request' }],
    })
    injectionMode = 'sectionSlowLong'
    const timeoutExport = await evaluateJson(`(async () => {
        const before = { sweep: __geomine.animation.sweep(), cursorS: __geomine.link.state().cursorS }
        const result = await __geomine.animation.exportFrames({ mode: 'sweep', maxFrames: 2, download: false, prefix: 'p6f-timeout', frameTimeoutMs: 300 })
        const after = { sweep: __geomine.animation.sweep(), cursorS: __geomine.link.state().cursorS }
        return { before, result, after }
    })()`)
    injectionMode = null
    await send('Fetch.disable')
    await sleep(1500)
    const timeoutManifest = timeoutExport.result?.manifest || null
    const timeoutFiles = readdirSync(FRAME_DIR).filter(name => name.startsWith('p6f-timeout'))
    check('帧超时标失败且不补旧帧：无哈希/文件、manifest 记录失败帧，恢复位置与游标',
        timeoutExport.result?.supported === false && timeoutExport.result?.status === 'failed'
        && timeoutExport.result?.failedFrameIndex === 0
        && timeoutManifest?.status === 'failed' && timeoutManifest?.failedFrameIndex === 0
        && timeoutManifest?.frames?.length === 1
        && timeoutManifest.frames[0].status === 'failed'
        && timeoutManifest.frames[0].file === '' && timeoutManifest.frames[0].sha256 === ''
        && typeof timeoutManifest.frames[0].error === 'string' && timeoutManifest.frames[0].error.includes('超时')
        && timeoutFiles.length === 0
        && timeoutExport.result?.restored?.applied === true
        && Math.abs(timeoutExport.after.sweep.current - timeoutExport.before.sweep.current) < 1e-6
        && timeoutExport.after.cursorS === timeoutExport.before.cursorS,
        JSON.stringify({
            result: timeoutExport.result && {
                supported: timeoutExport.result.supported, status: timeoutExport.result.status,
                failedFrameIndex: timeoutExport.result.failedFrameIndex,
                error: timeoutExport.result.error, restored: timeoutExport.result.restored,
            },
            frames: timeoutManifest?.frames,
            files: timeoutFiles,
            before: timeoutExport.before, after: timeoutExport.after,
        }))

    // 4.5 切版本丢弃恢复动作（导出中的旧会话被取消，不把状态写回新版本）
    await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/java-api/v1/projects/*/analysis/section*', requestStage: 'Request' }],
    })
    injectionMode = 'sectionSlowLong'
    const switchExport = await evaluateJson(`(async () => {
        const before = { sweep: __geomine.animation.sweep(), context: __geomine.context() }
        const pending = __geomine.animation.exportFrames({ mode: 'sweep', maxFrames: 2, download: false, prefix: 'p6f-switch', frameTimeoutMs: 6000 })
        await new Promise(resolve => setTimeout(resolve, 120))
        const switched = await __geomine.setVersion('${OTHER_VERSION_ID}')
        const exported = await pending
        return { before, switched, exported }
    })()`)
    injectionMode = null
    await send('Fetch.disable')
    check('切版本取消帧导出并丢弃恢复动作（不把旧会话状态写回新版本）',
        switchExport.exported?.supported === false
        && switchExport.exported?.cancelled === true
        && switchExport.exported?.restored?.applied === false
        && switchExport.exported?.restored?.discarded === true
        && switchExport.switched?.versionId === OTHER_VERSION_ID,
        JSON.stringify({
            before: { version: switchExport.before.context?.versionId, sweep: switchExport.before.sweep?.current },
            switched: switchExport.switched && { versionId: switchExport.switched.versionId, error: switchExport.switched.error },
            exported: switchExport.exported && {
                supported: switchExport.exported.supported,
                cancelled: switchExport.exported.cancelled,
                error: switchExport.exported.error,
                restored: switchExport.exported.restored,
            },
        }))

    p6f.frames = {
        clip: clipManifest,
        settlement: settleManifestData,
        slow: slowManifest,
        timeout: timeoutManifest,
        switchCancelled: switchExport.exported && {
            supported: switchExport.exported.supported,
            cancelled: switchExport.exported.cancelled,
            restored: switchExport.exported.restored,
        },
    }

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

    // 供汇总 JSON 记录 P6f 证据
    const p6fCaptureAudit = p6f
    void p6fCaptureAudit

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
        p6f,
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
