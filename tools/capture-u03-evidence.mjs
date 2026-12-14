/**
 * U03 → P6 真实 Java 环境证据截图（CDP）。
 *
 * 前置：Java 18080（project 7 / version 7）与交付前端 5185 运行中。
 * 运行：node tools/capture-u03-evidence.mjs
 * 产物：docs/v2-p6/u03-captures/
 *   u03-real-stats.png
 *   u03-real-thesis-fig5-4 / fig5-5 / fig5-6 / fig5-6-clean / fig5-7.png
 *   exports-real/ 下四份 3840×2160 PNG 与 provenance.json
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
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6', 'u03-captures')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'exports-real')

rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const results = []
function note(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    results.push({ name, ok: Boolean(ok), detail })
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
    console.log(`  截图 ${OUT_DIR}/${name}.png`)
}
function sha256(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function pngSize(file) {
    const bytes = readFileSync(file)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}
async function waitForExport(figureId, timeout = 90000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const files = readdirSync(DOWNLOAD_DIR)
        const png = files.find(name => name.startsWith(`${figureId}_`) && name.endsWith('.png'))
        const prov = files.find(name => name.startsWith(`${figureId}_`) && name.endsWith('.provenance.json'))
        if (png && prov) return { png, prov }
        await sleep(300)
    }
    return {}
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
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true })

    // 1. 统计模块（原总览有效场景）
    await navigate(`${BASE}/workspace/${PROJECT}?version=${VERSION}&mode=statistics`)
    const statsReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loading !== '1' && p.dataset.assetsCount === '8' && p.dataset.boreholesCount === '12' ? 1 : 0
    })()`, 60000)
    const kpis = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return { assets: p?.dataset.assetsCount, layers: p?.dataset.layersCount, holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount }
    })()`)
    note('统计模块就绪且 4 KPI = 8 / 8 / 12 / 268',
        statsReady === 1 && kpis.assets === '8' && kpis.layers === '8' && kpis.holes === '12' && kpis.segments === '268',
        JSON.stringify(kpis))
    await sleep(800)
    await shot('u03-real-stats')

    // 2. 四个白底预设截图 + 导出
    for (const figure of ['fig5-4', 'fig5-5', 'fig5-6', 'fig5-7']) {
        await navigate(`${BASE}/thesis/${PROJECT}/${figure}?version=${VERSION}`)
        const ready = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 180000)
        note(`${figure} 白底舞台就绪`, ready === 1)
        await sleep(900)
        await shot(`u03-real-thesis-${figure}`)
        const canExport = await evaluate(`document.querySelector('[data-testid="thesis-export"]') && !document.querySelector('[data-testid="thesis-export"]').disabled`)
        note(`${figure} 导出按钮可用`, canExport === true)
        if (canExport) {
            await evaluate(`document.querySelector('[data-testid="thesis-export"]').click()`)
            const { png, prov } = await waitForExport(figure)
            note(`${figure} 导出 PNG + provenance`, Boolean(png && prov), `${png || ''} ${prov || ''}`)
            if (png && prov) {
                const pngPath = path.join(DOWNLOAD_DIR, png)
                const provenance = JSON.parse(readFileSync(path.join(DOWNLOAD_DIR, prov), 'utf8'))
                const size = pngSize(pngPath)
                const hash = sha256(pngPath)
                note(`${figure} 输出 3840×2160 且 SHA-256 对应`,
                    size.width === 3840 && size.height === 2160 && provenance.output?.sha256 === hash,
                    JSON.stringify({ size, hash: hash.slice(0, 12) }))
            }
        }
    }

    // 3. 干净模式截图
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?version=${VERSION}&clean=1`)
    await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, 180000)
    await sleep(900)
    await shot('u03-real-thesis-fig5-6-clean')
    note('干净模式截图完成', true)
    note('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
} catch (error) {
    note('证据脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}

const failed = results.filter(item => !item.ok)
console.log(`\n===== U03(P6) 真实证据：${failed.length ? `${failed.length} FAIL` : '全部 PASS'} (${results.length - failed.length}/${results.length}) =====`)
writeFileSync(path.join(OUT_DIR, 'u03-real-evidence.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    base: BASE, projectId: PROJECT, versionId: VERSION, results, pageErrors,
    exports: readdirSync(DOWNLOAD_DIR),
}, null, 2))
if (failed.length) process.exitCode = 1
