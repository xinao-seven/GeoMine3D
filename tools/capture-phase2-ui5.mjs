/**
 * 二期.5 UI 收整：前后对比截图（CDP，无第三方依赖）。
 *
 * 用法：
 *   node tools/capture-phase2-ui5.mjs <输出目录> [BASE]
 * 例：
 *   node tools/capture-phase2-ui5.mjs docs/phase2-ui5-captures/before http://localhost:5185
 *
 * 同一组 URL 在改动前后各跑一次，即可得到可并排比较的截图。
 * 依赖本机 Chrome（与其它 verify-*.mjs 相同）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.CAPTURE_CDP_PORT || 9365)
const OUT_DIR = path.resolve(process.argv[2] || 'docs/phase2-ui5-captures/after')
const BASE = process.env.CAPTURE_BASE || process.argv[3] || 'http://localhost:5185'

/** 页面清单：同一路径在前后两轮都截，名称保持稳定。 */
const PAGES = [
    { name: '01-project-center', url: `${BASE}/projects`, waitMs: 3500 },
    { name: '02-overview-active', url: `${BASE}/overview/7`, waitMs: 9000 },
    { name: '03-workspace-active', url: `${BASE}/workspace/7`, waitMs: 12000 },
    { name: '04-modeling-direct', url: `${BASE}/projects/7/modeling`, waitMs: 3500 },
    { name: '05-settlement-tool', url: `${BASE}/workspace/7?toolbox=settlement`, waitMs: 12000 },
]

mkdirSync(OUT_DIR, { recursive: true })

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1680,1050', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise(resolve => pending.set(id, { resolve }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return result?.result?.value
}
async function navigate(url) {
    await send('Page.navigate', { url })
    for (let i = 0; i < 100; i += 1) {
        if (await evaluate(`document.readyState === 'complete' ? 1 : 0`)) break
        await sleep(150)
    }
    await sleep(500)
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
    }
    await send('Page.enable')
    await send('Runtime.enable')

    for (const page of PAGES) {
        await navigate(page.url)
        await sleep(page.waitMs)
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        writeFileSync(path.join(OUT_DIR, `${page.name}.png`), Buffer.from(shot.data, 'base64'))
        // 同步做一次“测试痕迹”文本审计：正常界面不应出现数据源徽标/调试入口。
        const audit = await evaluate(`(() => {
            const text = document.body.innerText || ''
            const hits = ['JAVA', 'PYTHON', 'FIXTURE', '调试', '本地演示', '__geomine']
                .filter(word => text.includes(word))
            return { path: location.pathname + location.search, hits, bridge: typeof window.__geomine }
        })()`)
        console.log(`[SHOT] ${page.name} ← ${audit.path} · hits=${JSON.stringify(audit.hits)} · __geomine=${audit.bridge}`)
    }
} catch (error) {
    console.error('[capture] 失败：', error)
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* 忽略 */ }
    chrome.kill()
}
