/**
 * U03 自动化冒烟（CDP 风格）：总览大屏 / 工作台外壳 / 论文截图。
 *
 * 前置：
 *   1) `node tools/u03-mock-java.mjs`（默认 18082）；
 *   2) 指向 mock 的 dev server：
 *        VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 VITE_JAVA_VERSION_ID= \
 *        VITE_JAVA_TOKEN=u03-mock-token VITE_JAVA_BACKEND_URL=http://127.0.0.1:18082 \
 *        npm run dev -- --port 5179
 *   3) 运行：U03_BASE=http://localhost:5179 node tools/verify-u03-overview-thesis.mjs
 *
 * 断言重点：
 * - 总览 KPI / 资产 / 图表来自当前版本（v7=8/8/12/268，v8=3/3/2/5）；
 * - 切版本后旧响应（v7 故意延迟 1200ms）不回填；
 * - 论文图 5-6 导出 1920×1080 PNG + provenance.json，字段可回查；
 * - 干净模式无控制条/图注、画布纯白；
 * - 工作台三栏 + 可拖高底部区域存在，虚拟孔默认高度 ≥360。
 *
 * 产物：docs/u03-captures/ 下截图与 exports/ 下的导出文件。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U03_CDP_PORT || 9346)
const BASE = process.env.U03_BASE || 'http://localhost:5179'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'u03-captures')
const DOWNLOAD_DIR = path.join(OUT_DIR, 'exports')

const failures = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
    return ok
}

rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
mkdirSync(DOWNLOAD_DIR, { recursive: true })

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1600,1000', 'about:blank'],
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
    if (!result) throw new Error(`eval 无返回（页面可能正在导航）: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 25000, interval = 150 } = {}) {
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
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 20000 })
    await sleep(500)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    console.log(`  截图 ${OUT_DIR}/${name}.png`)
}

async function spaSetQuery(query) {
    await evaluate(`(() => {
        const url = new URL(location.href)
        url.search = ${JSON.stringify(query)}
        history.pushState({}, '', url.pathname + url.search)
        window.dispatchEvent(new PopStateEvent('popstate'))
        return true
    })()`)
}

const kpiExpr = `[...document.querySelectorAll('.kpi-card')].map(el => el.querySelector('b')?.textContent?.trim() || '')`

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
    await send('Browser.setDownloadBehavior', {
        behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true,
    })

    // ==================== A. 总览 v7 ====================
    await navigate(`${BASE}/overview/7?source=java&version=7`)
    const overviewReady = await poll(`document.querySelector('[data-testid="overview-page"]') ? 1 : 0`)
    check('总览页面可直达', overviewReady === 1)
    const kpi7 = await poll(`(() => {
        const values = ${kpiExpr}
        return values[0] === '8个' && values[2] === '12孔' && values[3] === '268段' ? values : null
    })()`, { timeout: 30000 })
    check('总览 v7 指标 = 8 对象 / 12 孔 / 268 段', Boolean(kpi7), JSON.stringify(kpi7 || await evaluateJson(kpiExpr)))
    const assetCount7 = await evaluate(`document.querySelectorAll('.asset-row').length`)
    check('总览 v7 资产清单 = 8 行', assetCount7 === 8, String(assetCount7))
    const chartCount = await evaluate(`document.querySelectorAll('.chart-box canvas').length`)
    check('右栏两张 ECharts 图表已渲染', chartCount === 2, String(chartCount))
    const activity = await evaluate(`document.querySelectorAll('.feed-item').length`)
    check('底部版本动态有内容', activity >= 1, String(activity))
    const versionText = await evaluate(`document.querySelector('.v-head b')?.textContent?.trim() || ''`)
    check('版本卡显示 v7', versionText === 'v7', versionText)
    await savePageShot('u03-overview-java-v7')

    // ==================== B. 版本切换（旧响应不回填） ====================
    await navigate(`${BASE}/overview/7?source=java&version=7`)
    await poll(`document.querySelector('[data-testid="overview-page"]') ? 1 : 0`)
    // v7 资产/钻孔被 mock 延迟 1200ms；300ms 后切到 v8，旧响应不得回填
    await sleep(300)
    await spaSetQuery('?source=java&version=8')
    const kpi8 = await poll(`(() => {
        const values = ${kpiExpr}
        return values[0] === '3个' && values[2] === '2孔' && values[3] === '5段' ? values : null
    })()`, { timeout: 30000 })
    check('切到 v8 后指标 = 3 对象 / 2 孔 / 5 段', Boolean(kpi8), JSON.stringify(kpi8 || await evaluateJson(kpiExpr)))
    await sleep(1600)
    const staleKpi = await evaluateJson(kpiExpr)
    const staleAssets = await evaluate(`document.querySelectorAll('.asset-row').length`)
    check('v7 迟到响应未回填 v8', staleKpi[0] === '3个' && staleKpi[2] === '2孔' && staleAssets === 3,
        `${JSON.stringify(staleKpi)} assets=${staleAssets}`)
    const urlVersion = await evaluate(`new URL(location.href).searchParams.get('version')`)
    check('版本切换回写 URL ?version=8', urlVersion === '8', String(urlVersion))
    await savePageShot('u03-overview-java-v8')

    // ==================== C. 工作台外壳 ====================
    await navigate(`${BASE}/workspace/7?source=java&version=8`)
    const workspaceReady = await poll(`document.querySelector('.workspace-grid') ? 1 : 0`, { timeout: 30000 })
    check('工作台三栏骨架挂载', workspaceReady === 1)
    const shell = await evaluateJson(`(() => {
        const grid = document.querySelector('.workspace-grid')
        const mode = document.querySelectorAll('.mode-seg button')
        const resizer = document.querySelector('.dock-resizer')
        return {
            columns: grid ? getComputedStyle(grid).gridTemplateColumns : '',
            rows: grid ? getComputedStyle(grid).gridTemplateRows : '',
            modes: [...mode].map(button => button.textContent.trim()),
            hasResizer: Boolean(resizer),
            hasLeft: Boolean(document.querySelector('.left-dock')),
            hasRight: Boolean(document.querySelector('.right-dock')),
            hasBottom: Boolean(document.querySelector('.bottom-dock')),
        }
    })()`)
    check('工作台 = 左资源 / 中画布 / 右属性 / 底分析', shell.hasLeft && shell.hasRight && shell.hasBottom,
        JSON.stringify(shell))
    check('工作模式段控件含 浏览/剖面/虚拟孔/测量',
        ['浏览', '剖面', '虚拟孔', '测量'].every(label => shell.modes.includes(label)), shell.modes.join(','))
    check('底部分析区有拖高手柄', shell.hasResizer === true)
    // 切到虚拟孔模式：底部高度应 ≥360px（图 5-7 页面断言）
    const virtualButton = await evaluate(`(() => {
        const button = [...document.querySelectorAll('.mode-seg button')].find(b => b.textContent.trim() === '虚拟孔')
        if (!button) return false
        button.click()
        return true
    })()`)
    check('可切换到虚拟孔模式', virtualButton === true)
    const dockRow = await poll(`(() => {
        const rows = getComputedStyle(document.querySelector('.workspace-grid')).gridTemplateRows
        return parseFloat(rows.split(' ').pop()) >= 360 ? rows : null
    })()`, { timeout: 8000 })
    check('虚拟孔模式底部高度 ≥360px', Boolean(dockRow), String(dockRow))
    await savePageShot('u03-workspace-shell')

    // ==================== D. 论文图 5-6（真实导出） ====================
    await navigate(`${BASE}/thesis/7/fig5-6?source=java&version=8`)
    const chartReady = await poll(`(() => {
        const button = document.querySelector('.bar-export')
        return button && !button.disabled ? 1 : 0
    })()`, { timeout: 30000 })
    check('图 5-6 数据就绪且导出按钮可用', chartReady === 1)
    const paperBg = await evaluate(`getComputedStyle(document.querySelector('.paper-canvas')).backgroundColor`)
    check('论文画布为纯白', paperBg === 'rgb(255, 255, 255)', paperBg)
    await evaluate(`document.querySelector('.bar-export').click()`)
    let files = []
    for (let i = 0; i < 120; i += 1) {
        files = readdirSync(DOWNLOAD_DIR)
        if (files.some(name => name.endsWith('.png')) && files.some(name => name.endsWith('.provenance.json'))) break
        await sleep(250)
    }
    const pngFile = files.find(name => name.endsWith('.png'))
    const provenanceFile = files.find(name => name.endsWith('.provenance.json'))
    check('导出 PNG 文件', Boolean(pngFile), pngFile || files.join(','))
    check('导出 provenance 伴随文件', Boolean(provenanceFile), provenanceFile || '')
    if (pngFile) {
        const bytes = readFileSync(path.join(DOWNLOAD_DIR, pngFile))
        check('PNG 文件非空（>10KB）', bytes.length > 10 * 1024, `${bytes.length} bytes`)
        check('文件名含图号/版本/日期', /^fig5-6_BB_section_v8_\d{8}\.png$/.test(pngFile), pngFile)
    }
    if (provenanceFile) {
        const provenance = JSON.parse(readFileSync(path.join(DOWNLOAD_DIR, provenanceFile), 'utf8'))
        check('provenance 字段齐全',
            provenance.figureId === 'fig5-6' && provenance.projectId === '7' &&
            provenance.versionId === '8' && provenance.source === 'java' &&
            provenance.output?.width === 1920 && provenance.output?.height === 1080 &&
            provenance.output?.dpr === 2 && provenance.output?.background === '#FFFFFF' &&
            /^[0-9a-f]{64}$/.test(provenance.output?.sha256 || ''),
            JSON.stringify(provenance.output || {}))
        check('provenance 记录剖面与图表口径',
            provenance.section?.objects === 8 && provenance.chart?.series === 8,
            JSON.stringify(provenance.chart || {}))
    }
    await savePageShot('u03-thesis-fig5-6')

    // 干净模式：只有白画布
    await navigate(`${BASE}/thesis/7/fig5-6?source=java&version=8&clean=1`)
    await poll(`document.querySelector('[data-testid="thesis-page"]') ? 1 : 0`)
    const cleanState = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('.paper-canvas')
        return {
            clean: page?.dataset.clean,
            hasBar: Boolean(document.querySelector('.capture-bar')),
            hasCaption: Boolean(document.querySelector('.capture-caption')),
            background: canvas ? getComputedStyle(canvas).backgroundColor : null,
        }
    })()`)
    check('干净模式隐藏控制条与图注', cleanState.clean === '1' && !cleanState.hasBar && !cleanState.hasCaption,
        JSON.stringify(cleanState))
    check('干净模式画布纯白', cleanState.background === 'rgb(255, 255, 255)', String(cleanState.background))
    await savePageShot('u03-thesis-fig5-6-clean')

    // ==================== E. 三维图号的失败降级 ====================
    await navigate(`${BASE}/thesis/7/fig5-4?source=java&version=8`)
    const degraded = await poll(`document.body.innerText.includes('三维模型暂不可用') ? 1 : 0`, { timeout: 30000 })
    check('资产 GLB 不可用时给出白底说明而非空白', degraded === 1)
    const exportDisabled = await evaluate(`document.querySelector('.bar-export')?.disabled`)
    check('三维数据不完整时导出按钮禁用', exportDisabled === true, String(exportDisabled))

    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '))
} catch (error) {
    check('冒烟脚本执行完成', false, error?.stack || String(error))
} finally {
    try { ws?.close() } catch { /* 忽略 */ }
    chrome.kill()
}

console.log(`\n===== U03 冒烟结果：${failures.length ? `${failures.length} FAIL` : '全部 PASS'} =====`)
if (failures.length) {
    console.log('失败项:', failures.join(' | '))
    process.exitCode = 1
}
