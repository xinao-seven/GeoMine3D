/**
 * 第五章 V2 · P2 工作台主线验收（移植 verify-u02-context 的上下文/路由断言到 Java V2）。
 *
 * 覆盖：
 * 1. `/` 自动落演示项目 7 + 活动正式版本 7，默认加载 8 地层且只加载一次；
 * 2. 模型/分析/统计三模块切换时 SceneCanvas 实例与相机保持，已加载对象不重载；
 * 3. 1920×1080 与 1280×800 两档可用三模块、五工具、顶栏项目/版本与白底入口，无横向溢出；
 * 4. 旧大屏/建模/工具箱深链按拆解 §4 跳转，不再渲染旧页面；
 * 5. 慢版本响应不回填：切换版本后旧上下文/旧剖面结果必须清空。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-workbench.mjs
 * 证据：docs/v2-p2/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.V2_CDP_PORT || 9361)
const BASE = process.env.V2_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.V2_PROJECT_ID || '7'
const VERSION_ID = process.env.V2_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p2')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
    return Boolean(ok)
}
function near(a, b, tol = 1e-6) { return Number.isFinite(a) && Math.abs(a - b) <= tol }

mkdirSync(OUT_DIR, { recursive: true })

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { assetFiles: [], section: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
async function poll(expression, { timeout = 40000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航中 */ }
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
const text = value => String(Array.isArray(value) ? value[0] : value ?? '').trim()

try {
    await sleep(1500)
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
        if (message.method === 'Network.requestWillBeSent') {
            const url = message.params.request.url
            if (/\/assets\/[^/]+\/file/.test(url)) network.assetFiles.push(url)
            if (/\/analysis\/section/.test(url)) network.section.push(url)
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            // 只记录，不直接失败；错误会体现在具体断言
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    // ==================== 1. 首页默认入口 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/` })
    const landed = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') ? 1 : 0`, { timeout: 30000 })
    check('/ 自动落到演示项目/正式版本', landed === 1, await evaluate('location.pathname + location.search'))
    const workspaceReady = await poll(`document.querySelector('[data-testid="workspace-page"]') && !document.querySelector('.context-gate') ? 1 : 0`, { timeout: 30000 })
    check('V2 工作台渲染且无上下文错误闸门', workspaceReady === 1)

    // 无 ?remote=1 时交付桥不暴露；首屏 8 地层通过资源树与网络请求断言。
    const eightRows = await poll(`document.querySelectorAll('.resource-row').length === 8 ? 1 : 0`, { timeout: 30000 })
    check('资源树显示 8 个正式对象', eightRows === 1,
        `rows=${await evaluate('document.querySelectorAll(".resource-row").length')}`)
    const eightLoadedDom = await poll(`document.querySelectorAll('.resource-row.is-loaded').length === 8 ? 1 : 0`, { timeout: 120000 })
    check('首屏自动加载 8 个地层对象', eightLoadedDom === 1,
        `loaded=${await evaluate('document.querySelectorAll(".resource-row.is-loaded").length')}`)
    const initialAssetRequests = network.assetFiles.length
    check('首屏地层 GLB 请求数为 8', initialAssetRequests === 8, `requests=${initialAssetRequests}`)
    await screenshot('01-workspace-1920-model')

    // ==================== 2. 三模块切换保活（开启验收桥） ====================
    network.assetFiles.length = 0
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    const eightStrata = await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    check('远程桥场景内 8 个地层对象', eightStrata === 1,
        `models=${await evaluate('__geomine.info().models.length')}`)
    await sleep(500)
    // 先固定一个确定机位，排除首屏模型加载取景动画对“模块切换保活”的干扰。
    await evaluate(`__geomine.setView({ azimuth: 45, elevation: 35, distanceFactor: 1.1 })`)
    await sleep(900)
    const initialCamera = await evaluateJson('__geomine.info().camera')
    const initialModels = await evaluateJson('__geomine.info().models.map(m => m.id)')
    const bridgeAssetRequests = network.assetFiles.length
    check('重进工作台仍只发 8 个地层 GLB 请求', bridgeAssetRequests === 8, `requests=${bridgeAssetRequests}`)

    async function clickModule(label) {
        return evaluate(`(() => {
            const btn = [...document.querySelectorAll('.module-rail button')]
                .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
            if (!btn) return false
            btn.click()
            return true
        })()`)
    }
    for (const label of ['分析', '统计', '模型']) {
        const clicked = await clickModule(label)
        await sleep(500)
        check(`模块「${label}」可切换`, clicked === true)
    }
    // 在分析模块切到各任务，再回模型
    await clickModule('分析')
    await sleep(300)
    const taskCount = await evaluate(`document.querySelectorAll('.task-item').length`)
    check('分析左列显示 5 项任务', taskCount === 5, `tasks=${taskCount}`)
    for (const label of ['勘探线剖面', '虚拟钻孔', '实时三轴剖切', '测距', '沉陷对比']) {
        const clicked = await evaluate(`(() => {
            const btn = [...document.querySelectorAll('.task-item')]
                .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
            if (!btn) return false
            btn.click()
            return true
        })()`)
        check(`分析任务「${label}」可点击`, clicked === true)
        await sleep(250)
    }
    await clickModule('模型')
    await sleep(600)

    const afterAssetRequests = network.assetFiles.length
    check('模块/任务切换不重复下载地层 GLB', afterAssetRequests === bridgeAssetRequests,
        `${bridgeAssetRequests} → ${afterAssetRequests}`)
    const afterModels = await evaluateJson('__geomine.info().models.map(m => m.id)')
    check('模块切换后场景仍是同一 8 个模型', afterModels.length === 8 && initialModels.every(id => afterModels.includes(id)),
        `models=${afterModels.length}`)
    const afterCamera = await evaluateJson('__geomine.info().camera')
    const cameraDelta = Math.max(
        ...initialCamera.position.map((value, index) => Math.abs(value - afterCamera.position[index])),
        ...initialCamera.target.map((value, index) => Math.abs(value - afterCamera.target[index])),
    )
    check('模块切换保持相机机位', cameraDelta < 0.5, `Δ=${cameraDelta.toExponential(2)}`)

    const layout1920 = await evaluateJson(`(() => {
        const version = document.querySelector('.vs-trigger')?.textContent?.trim() || ''
        const white = [...document.querySelectorAll('.tb-btn')].find(el => el.textContent.includes('白底出图'))
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            rail: document.querySelectorAll('.module-rail button').length,
            white: Boolean(white),
            version,
            project: document.querySelector('.project-identity, .project-btn')?.innerText || '',
        }
    })()`)
    check('1920 无横向溢出', !layout1920.overflowX)
    check('顶栏项目/版本/白底入口可见', Boolean(layout1920.white && layout1920.version && layout1920.project.includes('ACTIVE PROJECT')),
        `version=${layout1920.version}`)
    check('三模块导航完整', layout1920.rail === 3, `rail=${layout1920.rail}`)

    // ==================== 3. 1280×800 ====================
    await setViewport(1280, 800)
    await sleep(400)
    await clickModule('分析')
    await sleep(500)
    const layout1280 = await evaluateJson(`(() => {
        const visible = el => {
            if (!el) return false
            const r = el.getBoundingClientRect()
            if (r.width < 1 || r.height < 1) return false
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            return Boolean(hit && (hit === el || el.contains(hit)))
        }
        const rails = [...document.querySelectorAll('.module-rail button')]
        const tasks = [...document.querySelectorAll('.task-item')]
        const white = [...document.querySelectorAll('.tb-btn')].find(el => el.textContent.includes('白底出图'))
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            rails: rails.length,
            railsClickable: rails.every(visible),
            tasks: tasks.length,
            tasksClickable: tasks.every(visible),
            whiteClickable: visible(white),
        }
    })()`)
    check('1280 无横向溢出', !layout1280.overflowX)
    check('1280 三模块可点击', layout1280.rails === 3 && layout1280.railsClickable)
    check('1280 五个分析任务可点击', layout1280.tasks === 5 && layout1280.tasksClickable, `tasks=${layout1280.tasks}`)
    check('1280 白底入口可点击', layout1280.whiteClickable)
    await screenshot('02-workspace-1280-model')
    await setViewport(1920, 1080)
    await sleep(300)

    // ==================== 4. 旧深链兼容 ====================
    await send('Page.navigate', { url: `${BASE}/overview/${PROJECT_ID}?version=${VERSION_ID}` })
    const overviewRedirect = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('mode=statistics') ? 1 : 0`, { timeout: 20000 })
    check('旧大屏深链转入工作台统计模块', overviewRedirect === 1, await evaluate('location.pathname + location.search'))
    const statsReady = await poll(`(() => {
        const panel = document.querySelector('[data-testid="statistics-panel"]')
        return panel && panel.dataset.loading === '0' && panel.dataset.assetsCount === '8'
            && panel.dataset.boreholesCount === '12' && panel.dataset.segmentsCount === '268'
            && document.querySelectorAll('[data-testid="statistics-panel"] canvas').length >= 2 ? 1 : 0
    })()`, { timeout: 30000 })
    check('统计模块显示真实版本 KPI 与直方图（P6）', statsReady === 1,
        await evaluate(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p ? JSON.stringify({ a: p.dataset.assetsCount, h: p.dataset.boreholesCount, s: p.dataset.segmentsCount }) : 'no panel' })()`))
    await screenshot('03-statistics-capability')

    await send('Page.navigate', { url: `${BASE}/projects/${PROJECT_ID}/modeling` })
    const modelingRedirect = await poll(`location.pathname === '/workspace/${PROJECT_ID}' ? 1 : 0`, { timeout: 15000 })
    check('旧建模深链回工作台', modelingRedirect === 1, await evaluate('location.pathname + location.search'))
    check('交付构建不渲染旧建模页面', await evaluate(`!document.querySelector('[data-testid="modeling-page"]')`))

    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&toolbox=clip` })
    const toolboxRedirect = await poll(`location.search.includes('mode=clip') && !location.search.includes('toolbox') ? 1 : 0`, { timeout: 20000 })
    check('旧 ?toolbox=clip 转为 V2 剖切任务', toolboxRedirect === 1, await evaluate('location.search'))
    const clipPanel = await poll(`document.querySelector('.clip-panel') ? 1 : 0`, { timeout: 10000 })
    check('剖切任务右栏挂载', clipPanel === 1)
    await screenshot('04-clip-task')

    // 真实路由项目优先于部署默认：不存在的项目必须显式报错，不能回填演示项目 7。
    await send('Page.navigate', { url: `${BASE}/workspace/999999?version=${VERSION_ID}` })
    const routePriority = await poll(`(() => {
        const page = document.querySelector('[data-testid="workspace-page"]')
        const gate = document.querySelector('.context-gate')?.innerText || ''
        return page && page.dataset.contextKey.includes('999999') && gate ? 1 : 0
    })()`, { timeout: 20000 })
    check('真实路由项目优先于部署默认（不存在项目显式报错）', routePriority === 1,
        await evaluate('location.pathname + location.search'))

    // ==================== 5. 慢版本响应不回填 ====================
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.length >= 8 ? 1 : 0`, { timeout: 120000 })
    await evaluate(`(() => {
        window.__v2OldBridge = window.__geomine
        __geomine.section.setProvider(async (req, opts) => await new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve({ slow: true }), 6000)
            opts?.signal?.addEventListener('abort', () => {
                clearTimeout(timer)
                reject(new DOMException('Aborted', 'AbortError'))
            }, { once: true })
        }))
        __geomine.section.enable(true)
        return true
    })()`)
    await sleep(400)
    const switched = await evaluate(`(async () => {
        await __geomine.setVersion('8')
        return JSON.stringify({
            context: __geomine.context(),
            replaced: __geomine !== window.__v2OldBridge,
            section: __geomine.section.info(),
        })
    })()`)
    const switchState = JSON.parse(switched)
    check('切版本后上下文 = v8 且三维实例重挂',
        switchState.context.versionId === '8' && switchState.replaced === true,
        `version=${switchState.context.versionId}`)
    check('慢版本切换清空旧剖面会话（enabled=false / 无环数据）',
        switchState.section.enabled === false
        && switchState.section.modelVersionId === null
        && switchState.section.objectCount === 0,
        JSON.stringify({
            enabled: switchState.section.enabled,
            modelVersionId: switchState.section.modelVersionId,
            objectCount: switchState.section.objectCount,
        }))
    // 回到正式版，方便业主走查
    await evaluate(`__geomine.setVersion('${VERSION_ID}')`)
    await poll(`__geomine.context().versionId === '${VERSION_ID}' ? 1 : 0`, { timeout: 30000 })

    // ==================== 证据 ====================
    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        base: BASE,
        projectId: PROJECT_ID,
        versionId: VERSION_ID,
        viewport: ['1920x1080', '1280x800'],
        assetRequests: network.assetFiles,
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'workbench-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) console.error('失败项：', failures.map(item => item.name).join(' | '))
    process.exitCode = failures.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT_DIR, 'workbench-evidence.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
