/**
 * Java 交付线资产与 P5-2 浏览器回归。前置 5185/18080，项目 7，正式版本 7 和备用版本 8。
 * 使用真实 Java 快照对照浏览器场景。令牌只用于请求，不写入证据。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9375
const BASE = process.env.W6_BASE || 'http://localhost:5185'

const JAVA_BASE = process.env.W6_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.W6_PROJECT_ID || '7'
const VERSION_ID = process.env.W6_VERSION_ID || '7'
const ADMIN_USER = process.env.W6_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.W6_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.P5B_OUT_DIR || path.join(ROOT, 'docs', 'v2-p5b-logs')

const EXPECTED = {
    assetCount: 8,
    codes: ['L01', 'L02', 'U04F1', 'U04F2', 'U04F3', 'C22', 'L06', 'L07'],
    layerIndexes: [1, 2, 3, 4, 5, 6, 7, 8],
    objectCount: 8,
    ringCount: 27,
    displayZScale: 20,
    origin: { x: 37428072.48500001, y: 4300144.084999999, z: 1149.6585127075148 },
    localHalfExtent: 6400,
}

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok, detail })
}

let auth
/** 直接读 Java 接口得到期望资产清单（与浏览器面板逐项比对） */
async function fetchExpectedAssets() {
    const login = await fetch(`${JAVA_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    }).then(r => r.json())
    const token = login?.data?.accessToken
    if (!token) throw new Error('Java 登录失败，无法读取期望资产清单')
    auth = { Authorization: `Bearer ${token}` }
    const response = await fetch(`${JAVA_BASE}/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets`, {
        headers: { Authorization: `Bearer ${token}` },
    })
    if (!response.ok) throw new Error(`读取 Java 资产清单失败: HTTP ${response.status}`)
    const body = await response.json()
    return (body.data || []).slice().sort((a, b) => a.layerIndex - b.layerIndex)
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1920,1080', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { assetList: [], assetFiles: [], traffic: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error('CDP 求值失败')
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 120)}`)
    return result.result?.value
}

const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 30000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const value = await evaluate(expr)
        if (value) return value
        await sleep(interval)
    }
    return null
}

async function saveCanvasCapture(name) {
    const dataUrl = await evaluate(`__geomine.capture({ background: '#0b0f0c', pixelRatio: 1.5 })`)
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
        check(`截图 ${name}`, false, 'capture 未返回 PNG dataURL')
        return
    }
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'))
    check(`截图 ${name}`, true, `${path.relative(ROOT, OUT_DIR).split(path.sep).join("/")}/${name}.png`)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `${path.relative(ROOT, OUT_DIR).split(path.sep).join("/")}/${name}.png`)
}

try {
    const expectedAssets = await fetchExpectedAssets()
    check('Java 接口返回 8 个资产', expectedAssets.length === EXPECTED.assetCount,
        `count=${expectedAssets.length}`)
    check('资产编码与层序 = 12-04 包 8 对象',
        expectedAssets.map(a => a.code).join(',') === EXPECTED.codes.join(',') &&
        expectedAssets.map(a => a.layerIndex).join(',') === EXPECTED.layerIndexes.join(','),
        expectedAssets.map(a => `${a.code}#${a.layerIndex}`).join(' '))

    mkdirSync(OUT_DIR, { recursive: true })
    await sleep(1800)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const tab = tabs.find(t => t.type === 'page')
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
            const { url, headers } = message.params.request
            if (/versions\/\d+\/(assets|boreholes|auxiliary-models)|\/static\/models/.test(url)) {
                network.traffic.push({ url, bearer: /^Bearer /.test(headers.Authorization || headers.authorization || '') })
            }
        }
        if (message.method === 'Runtime.exceptionThrown') console.warn(message.params.exceptionDetails.exception?.description)
        if (message.method === 'Network.responseReceived') {
            const { response } = message.params
            if (new RegExp(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets$`).test(response.url)) {
                network.assetList.push({ url: response.url, status: response.status, type: response.headers['content-type'] })
            }
            if (/\/assets\/\d+\/file\?variant=render$/.test(response.url)) {
                network.assetFiles.push({ url: response.url, status: response.status, type: response.headers['content-type'] })
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Emulation.setDeviceMetricsOverride', { width:1920, height:1080, deviceScaleFactor:1, mobile:false })
    await send('Page.navigate' , { url: PAGE })
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`)
    check('远程控制桥就绪', bridgeReady === 1)

    // ---------- 1. 资产面板：8 个 Java 资产 ----------
    const ready = await poll(`document.querySelectorAll('.resource-row.is-loaded').length === 8`)
    check('首屏八个地层自动加载', ready)

    if (!ready) throw Error('missing initial models')
    await evaluate(`(async()=>{
        window.h=__geomine.handles
        window.tree=(await import('/src/stores/resourceStore.ts')).useResourceStore()
        window.pref=(await import('/src/stores/visualPreferencesStore.ts')).useVisualPreferencesStore()
        window.frames=async()=>{const times=[]
            for(let i=0;i<26;i++) times.push(await new Promise(resolve=>requestAnimationFrame(resolve)))
            return +(25000/(times.at(-1)-times[0])).toFixed(2)}
    })()`)
    const stats = {page:PAGE, viewport:[1920,1080], strataFPS:await evaluate('frames()')}
    stats.loadMs=await evaluate(`(async()=>{
        const t=performance.now()
        document.querySelector('[data-kind=borehole] header [data-load]').click()
        while(h.modelManager.getModelsByType('borehole').length!==182){
            await new Promise(r=>requestAnimationFrame(r))
            if(performance.now()-t>60000)throw Error('load timeout')
        }
        await new Promise(r=>requestAnimationFrame(r))
        return Math.round(performance.now()-t)
    })()`)
    stats.allFPS=await evaluate('frames()')
    stats.count=await evaluate('h.modelManager.getAllModels().length')
    stats.layers=await evaluate('tree.rows.borehole.reduce((n,r)=>n+r.hole.layerCount,0)')
    console.log(stats)
    const label = process.argv.includes('--baseline')?'before':'after'
    writeFileSync(path.join(OUT_DIR,label+'.json'),JSON.stringify(stats,null,2))
} finally {
    ws?.close()
    chrome.kill()
}
