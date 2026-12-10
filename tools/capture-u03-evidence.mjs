/**
 * U03 真实 Java 环境证据截图（CDP）。
 *
 * 前置：
 *   1) Java 全栈就绪（默认 http://127.0.0.1:18080，project 1 / version 1）；
 *   2) dev server 以 java 模式启动（默认 http://localhost:5178）：
 *        VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=1 VITE_JAVA_VERSION_ID=1 \
 *        VITE_JAVA_USERNAME=admin VITE_JAVA_PASSWORD=Admin@12345 \
 *        npm run dev -- --port 5178 --strictPort
 *   3) 运行：node tools/capture-u03-evidence.mjs
 *
 * 产物（docs/u03-captures/）：
 *   u03-real-overview.png / u03-real-workspace-section.png
 *   u03-real-thesis-fig5-4.png / fig5-5 / fig5-6 / fig5-6-clean / fig5-7
 *   exports-real/ 下导出的 PNG 与 provenance.json
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U03_REAL_CDP_PORT || 9347)
const BASE = process.env.U03_REAL_BASE || 'http://localhost:5178'
const PROJECT = process.env.U03_REAL_PROJECT || '1'
const VERSION = process.env.U03_REAL_VERSION || '1'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'u03-captures')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'exports-real')

rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const results = []
function note(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    results.push({ name, ok, detail })
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1920,1080', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 30000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航中忽略 */ }
        await sleep(interval)
    }
    return null
}

async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 30000 })
    await sleep(600)
}

async function shot(name) {
    const result = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(result.data, 'base64'))
    console.log(`  截图 ${OUT_DIR}/${name}.png`)
}

async function waitDownloads(expectedPng, timeout = 90000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const files = readdirSync(DOWNLOAD_DIR)
        if (files.includes(expectedPng) && files.some(name => name.startsWith(expectedPng.replace(/\.png$/, '')) && name.endsWith('.provenance.json'))) {
            return files
        }
        await sleep(300)
    }
    return readdirSync(DOWNLOAD_DIR)
}

try {
    await sleep(1800)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const tab = tabs.find(item => item.type === 'page')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
        }
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params?.exceptionDetails?.text || 'exception')
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR })
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true })

    // ==================== 1. 总览（真实 8 对象） ====================
    await navigate(`${BASE}/overview/${PROJECT}?source=java&version=${VERSION}`)
    const overviewReady = await poll(`document.querySelector('[data-ready="1"]') ? 1 : 0`, { timeout: 180000 })
    note('总览三维舞台加载完成', overviewReady === 1)
    const kpis = await evaluateJson(`[...document.querySelectorAll('.kpi-card')].map(el => el.querySelector('b')?.textContent?.trim() || '')`)
    note('总览指标 8 对象 / 12 孔 / 268 段',
        kpis[0] === '8个' && kpis[2] === '12孔' && kpis[3] === '268段', JSON.stringify(kpis))
    const assetRows = await evaluate(`document.querySelectorAll('.asset-row').length`)
    note('总览资产清单 8 行', assetRows === 8, String(assetRows))
    await sleep(800)
    await shot('u03-real-overview')

    // ==================== 2. 工作台（真实剖面填充） ====================
    await navigate(`${BASE}/workspace/${PROJECT}?source=java&version=${VERSION}&mode=section`)
    await poll(`document.querySelector('.resource-row') ? 1 : 0`, { timeout: 30000 })
    // 依次点击 8 个资产的“加载”
    for (let i = 0; i < 8; i += 1) {
        const clicked = await evaluate(`(() => {
            const row = [...document.querySelectorAll('.resource-row')]
                .find(r => (r.querySelector('.load-state')?.textContent || '').trim() === '加载')
            if (!row) return false
            row.querySelector('.resource-main')?.click()
            return true
        })()`)
        if (!clicked) break
        await poll(`__geomine && __geomine.info().models.length >= ${i + 1} ? 1 : 0`, { timeout: 120000 })
    }
    const models = await evaluate(`__geomine ? __geomine.info().models.length : 0`)
    note('工作台加载 8 个 Java 资产', models === 8, String(models))
    await poll(`__geomine && __geomine.section.info().built ? 1 : 0`, { timeout: 60000 })
    const sectionInfo = await evaluateJson(`__geomine.section.info()`)
    note('剖面填充面构建成功', Boolean(sectionInfo.built),
        `objects=${sectionInfo.objectCount} rings=${sectionInfo.ringCount} keys=${Object.keys(sectionInfo).join(',')}`)
    await evaluate(`__geomine.setView({ azimuth: 55, elevation: 30, distanceFactor: 1.0 })`)
    await sleep(1200)
    await shot('u03-real-workspace-section')

    // ==================== 3. 论文图 5-4 / 5-5 / 5-7 ====================
    const figures = [
        { id: 'fig5-4', wait: 'data-ready' },
        { id: 'fig5-5', wait: 'data-ready' },
        { id: 'fig5-7', wait: 'data-ready' },
    ]
    for (const figure of figures) {
        await navigate(`${BASE}/thesis/${PROJECT}/${figure.id}?source=java&version=${VERSION}`)
        const ready = await poll(`document.querySelector('[data-ready="1"]') ? 1 : 0`, { timeout: 180000 })
        note(`${figure.id} 三维出图就绪`, ready === 1)
        await sleep(1000)
        await shot(`u03-real-thesis-${figure.id}`)
        const canExport = await evaluate(`document.querySelector('.bar-export') && !document.querySelector('.bar-export').disabled`)
        note(`${figure.id} 导出按钮可用`, canExport === true)
        if (canExport) {
            await evaluate(`document.querySelector('.bar-export').click()`)
            const files = await waitDownloads(`${figure.id}_`, 90000)
            const png = files.find(name => name.startsWith(figure.id) && name.endsWith('.png'))
            const provenance = files.find(name => name.startsWith(figure.id) && name.endsWith('.provenance.json'))
            note(`${figure.id} 导出 PNG + provenance`, Boolean(png && provenance), `${png || ''} ${provenance || ''}`)
            if (provenance) {
                const data = JSON.parse(readFileSync(path.join(DOWNLOAD_DIR, provenance), 'utf8'))
                note(`${figure.id} provenance 版本/哈希齐全`,
                    data.projectId === PROJECT && data.versionId === VERSION &&
                    /^[0-9a-f]{64}$/.test(data.output?.sha256 || '') &&
                    data.output?.width === 1920 && data.output?.height === 1080,
                    JSON.stringify(data.output || {}))
            }
        }
    }

    // ==================== 4. 论文图 5-6（二维） ====================
    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?source=java&version=${VERSION}`)
    await poll(`document.querySelector('.bar-export') && !document.querySelector('.bar-export').disabled ? 1 : 0`, { timeout: 60000 })
    const bg = await evaluate(`getComputedStyle(document.querySelector('.paper-canvas')).backgroundColor`)
    note('图 5-6 画布纯白', bg === 'rgb(255, 255, 255)', bg)
    await evaluate(`document.querySelector('.bar-export').click()`)
    const files56 = await waitDownloads('fig5-6_', 90000)
    note('图 5-6 导出 PNG + provenance',
        files56.some(name => name.startsWith('fig5-6') && name.endsWith('.png')) &&
        files56.some(name => name.startsWith('fig5-6') && name.endsWith('.provenance.json')),
        files56.join(', '))
    await sleep(400)
    await shot('u03-real-thesis-fig5-6')

    await navigate(`${BASE}/thesis/${PROJECT}/fig5-6?source=java&version=${VERSION}&clean=1`)
    await sleep(1200)
    await shot('u03-real-thesis-fig5-6-clean')

    note('页面无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '))
} catch (error) {
    note('证据脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* 忽略 */ }
    chrome.kill()
}

const failed = results.filter(item => !item.ok)
console.log(`\n===== U03 真实证据：${failed.length ? `${failed.length} FAIL` : '全部 PASS'} =====`)
writeFileSync(path.join(OUT_DIR, 'u03-real-evidence.json'), JSON.stringify({
    base: BASE, projectId: PROJECT, versionId: VERSION, results, pageErrors,
}, null, 2))
if (failed.length) process.exitCode = 1
