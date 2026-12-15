/**
 * P6f 真实 Java 环境证据截图（CDP）。
 *
 * 前置：Java 18080（project 7 / version 7）与交付前端 5185 运行中。
 * 运行：node tools/capture-u03-evidence.mjs
 * 产物：docs/v2-p6-redesign/p6f/u03-captures/
 *   u03-real-stats.png
 *   u03-real-thesis-fig5-4 / fig5-5 / fig5-6 / fig5-7 / fig5-6-clean0.png
 *   exports-real/ 下四份 3840×2160 PNG 与同名 provenance.json（由 window.geomineCapture 返回的 Blob 保存）
 *   u03-real-evidence.json
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.U03_REAL_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U03_REAL_CDP_PORT || 9347)
const BASE = process.env.U03_REAL_BASE || 'http://localhost:5185'
const PROJECT = process.env.U03_REAL_PROJECT || '7'
const VERSION = process.env.U03_REAL_VERSION || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.U03_REAL_OUT_DIR || path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6f', 'u03-captures')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'exports-real')

rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const results = []
function note(name, ok, detail = '') {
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
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
async function poll(expr, timeout = 40000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航中 */ }
        await sleep(220)
    }
    return null
}
async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, 30000)
    await sleep(500)
}
async function shot(name) {
    const result = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(result.data, 'base64'))
    console.log(`  截图 ${path.join(OUT_DIR, `${name}.png`)}`)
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
    }
    await send('Page.enable')
    await send('Runtime.enable')

    // 1. 统计模块（工作台默认全量实测）
    await navigate(`${BASE}/workspace/${PROJECT}?version=${VERSION}&mode=statistics`)
    const statsReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loading !== '1' && p.dataset.assetsCount === '8' && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, 60000)
    const kpis = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return { view: p?.dataset.view, source: p?.dataset.source, assets: p?.dataset.assetsCount, layers: p?.dataset.layersCount, holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount }
    })()`)
    note('统计模块就绪且默认全量实测 8 / 8 / 182 / 3268',
        statsReady === 1 && kpis.view === 'mine' && kpis.source === 'RESOURCE'
        && kpis.assets === '8' && kpis.layers === '8' && kpis.holes === '182' && kpis.segments === '3268',
        JSON.stringify(kpis))
    await sleep(600)
    await shot('u03-real-stats')

    // 2. 四个白底预设：规范 URL 直开 + 脚本 API 导出（无按钮）
    for (const figure of ['fig5-4', 'fig5-5', 'fig5-6', 'fig5-7']) {
        await navigate(`${BASE}/thesis/${PROJECT}/${figure}?version=${VERSION}&clean=1&mode=section`)
        const apiReady = await waitForCaptureApi(30000)
        note(`${figure} 白底规范地址直开且 geomineCapture 就绪`, apiReady === 1)
        await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 120000)
        const dom = await evaluateJson(`(() => ({
            clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
            fig: document.querySelector('[data-testid="thesis-page"]')?.dataset.figureId,
            controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, .capture-bar, .bar-chips, .capture-caption').length,
            debugBridge: typeof window.__geomine,
        }))()`)
        note(`${figure} clean=1 无控件且不挂调试桥`,
            dom.clean === '1' && dom.fig === figure && dom.controls === 0 && dom.debugBridge === 'undefined',
            JSON.stringify(dom))
        await sleep(600)
        await shot(`u03-real-thesis-${figure}`)
        const payload = await exportViaApi()
        if (payload.ok) {
            const pngPath = path.join(DOWNLOAD_DIR, payload.file)
            const provPath = path.join(DOWNLOAD_DIR, payload.provenanceFile)
            writeFileSync(pngPath, Buffer.from(payload.base64, 'base64'))
            writeFileSync(provPath, JSON.stringify(payload.provenance, null, 2))
            const size = pngSize(pngPath)
            const hash = sha256(pngPath)
            note(`${figure} exportPng 返回 Blob/provenance，输出 3840×2160 且 SHA-256 对应`,
                payload.blobType === 'image/png' && size.width === 3840 && size.height === 2160
                && hash === payload.sha256 && payload.provenance?.output?.sha256 === hash
                && payload.provenanceFile === payload.file.replace(/\.png$/, '.provenance.json'),
                JSON.stringify({ file: payload.file, size, hash: hash.slice(0, 12) }))
        } else {
            note(`${figure} exportPng 返回 Blob/provenance`, false, `${payload.code}: ${payload.message}`)
        }
    }

    // 3. clean=0 只读图注/状态截图
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=0&mode=section`)
    await waitForCaptureApi(30000)
    await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 120000)
    await sleep(700)
    await shot('u03-real-thesis-fig5-6-clean0')
    const clean0 = await evaluateJson(`(() => ({
        clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        caption: Boolean(document.querySelector('[data-testid="thesis-caption"]')),
        controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a').length,
    }))()`)
    note('clean=0 只读图注截图完成且无控件',
        clean0.clean === '0' && clean0.caption && clean0.controls === 0, JSON.stringify(clean0))
    note('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
} catch (error) {
    note('证据脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}

const failed = results.filter(item => !item.ok)
console.log(`\n===== P6f 真实证据：${failed.length ? `${failed.length} FAIL` : '全部 PASS'} (${results.length - failed.length}/${results.length}) =====`)
writeFileSync(path.join(OUT_DIR, 'u03-real-evidence.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    base: BASE, projectId: PROJECT, versionId: VERSION, results, pageErrors,
    exports: readdirSync(DOWNLOAD_DIR),
}, null, 2))
if (failed.length) process.exitCode = 1
