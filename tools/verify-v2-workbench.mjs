/**
 * 第五章 V2 · P2 工作台主线验收（P6b 统计改版同步）。
 *
 * 覆盖：
 * 1. `/` 自动落演示项目 7 + 活动正式版本 7，默认加载 8 地层且只加载一次；
 * 2. 模型/分析/统计三模块切换时 SceneCanvas 实例与相机保持，已加载对象不重载；
 *    统计占满中央区时场景隐藏并暂停渲染/拾取，退出恢复；
 * 3. 1920×1080 与 1280×800 两档可用三模块、五工具、顶栏项目/版本（P6f：白底入口已清理），无横向溢出；
 * 4. 旧大屏深链 `/overview/7` 落在工作台统计「矿区概况」视图（全量实测默认 182/3268）；
 * 5. 旧建模/工具箱深链按拆解 §4 跳转，不再渲染旧页面；
 * 6. 慢版本响应不回填：切换版本后旧上下文/旧剖面结果必须清空。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-workbench.mjs
 * 证据：docs/v2-p6-redesign/workbench/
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
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign', 'workbench')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
    return Boolean(ok)
}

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

/** 真实鼠标点击（用于 ECharts 画布柱/散点命中测试）。 */
async function clickAt(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}
async function clickStatNav(stat) {
    return evaluate(`(() => {
        const btn = document.querySelector('[data-testid="stat-nav-${stat}"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
async function clickStatSource(label) {
    return evaluate(`(() => {
        const item = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!item) return false
        ;(item.querySelector('.el-radio-button__inner') || item).click()
        return true
    })()`)
}
async function clickChartBar(selector, binIndex, binCount = 8) {
    await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' })
        return Boolean(el)
    })()`)
    await sleep(180)
    const geom = await evaluateJson(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return null
        const r = el.getBoundingClientRect()
        const left = 46, right = 14, top = 26, bottom = 44
        const plotW = r.width - left - right
        const x = r.left + left + plotW * ((${binIndex} + 0.5) / ${binCount})
        const y = r.top + r.height - bottom - Math.min(18, Math.max(6, (r.height - top - bottom) * 0.2))
        return { x, y, rect: { left: r.left, top: r.top, width: r.width, height: r.height }, plotW }
    })()`)
    if (!geom) return null
    await clickAt(geom.x, geom.y)
    await sleep(260)
    return geom
}
async function statViewSnapshot() {
    return evaluateJson(`(() => {
        const panel = document.querySelector('[data-testid="statistics-panel"]')
        if (!panel) return null
        const viewIds = ['mine', 'holes', 'strata', 'engineering']
        const nodes = {}
        for (const id of viewIds) nodes[id] = document.querySelectorAll('[data-testid="stat-view-' + id + '"]').length
        const controls = document.querySelector('[data-testid="statistics-controls"]')
        const active = [...document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]')]
            .map(el => el.dataset.stat)
        return {
            view: panel.dataset.view,
            source: panel.dataset.source,
            loading: panel.dataset.loading,
            loaded: panel.dataset.loaded,
            title: document.querySelector('[data-testid="stat-view-title"]')?.textContent?.trim() || '',
            leftTitle: document.querySelector('.left-panel .panel-head h2')?.textContent?.trim() || '',
            controlsTitle: document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.trim() || '',
            controlsView: controls?.dataset.view || '',
            controlsText: controls?.innerText || '',
            active,
            nodes,
            viewCount: Object.values(nodes).reduce((sum, n) => sum + n, 0),
            url: location.pathname + location.search,
            canvases: panel.querySelectorAll('canvas').length,
            scatterCanvas: Boolean(panel.querySelector('[data-testid="mine-scatter-chart"] canvas')),
            elevationCanvas: Boolean(panel.querySelector('[data-testid="stat-elevation-chart"] canvas')),
            thicknessCanvas: Boolean(panel.querySelector('[data-testid="stat-thickness-chart"] canvas')),
            settlementCanvas: Boolean(panel.querySelector('[data-testid="settlement-chart"] canvas')),
            holeRows: panel.querySelectorAll('[data-testid="hole-row"]').length,
            strataRows: panel.querySelectorAll('[data-testid="strata-row"]').length,
            auxRows: panel.querySelectorAll('[data-testid="aux-row"]').length,
            stageRows: panel.querySelectorAll('[data-testid="settlement-stage-row"]').length,
        }
    })()`)
}
const STAT_VIEW_EXPECT = {
    mine: { title: '矿区概况', controlsTitle: '矿区与数据源', controlsHas: '版本与数据源', content: 'mine-version-card' },
    holes: { title: '钻孔与层段', controlsTitle: '钻孔筛选与单位', controlsHas: '显示单位（两图共用）', content: 'holes-table-card' },
    strata: { title: '地层模型', controlsTitle: '地层类型与属性', controlsHas: '类型筛选（仅目录）', content: 'strata-catalog-card' },
    engineering: { title: '工程与沉陷', controlsTitle: '沉陷阶段与声明', controlsHas: '模拟数据，非实测', content: 'engineering-model-card' },
}
async function assertStatView(stat, label) {
    const expected = STAT_VIEW_EXPECT[stat]
    const snap = await statViewSnapshot()
    const otherNodes = Object.entries(snap?.nodes || {}).filter(([id]) => id !== stat)
    const ok = Boolean(snap)
        && snap.view === stat
        && snap.viewCount === 1 && snap.nodes[stat] === 1
        && otherNodes.every(([, count]) => count === 0)
        && snap.title === expected.title && snap.leftTitle === expected.title
        && snap.controlsView === stat && snap.controlsTitle === expected.controlsTitle
        && snap.controlsText.includes(expected.controlsHas)
    const hasContent = Boolean(await evaluate(`Boolean(document.querySelector('[data-testid="${expected.content}"]'))`))
    check(label, ok && hasContent, JSON.stringify({
        view: snap?.view, title: snap?.title, left: snap?.leftTitle,
        controls: snap?.controlsTitle, active: snap?.active, url: snap?.url,
        nodes: snap?.nodes, content: hasContent,
    }))
    return snap
}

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
    await evaluate(`__geomine.setView({ azimuth: 45, elevation: 35, distanceFactor: 1.1 })`)
    await sleep(900)
    const initialCamera = await evaluateJson('__geomine.info().camera')
    const initialModels = await evaluateJson('__geomine.info().models.map(m => m.id)')
    await evaluate(`window.__statSceneCanvas = document.querySelector('[data-testid="scene-stage"] canvas'); 1`)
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
        await sleep(600)
        check(`模块「${label}」可切换`, clicked === true)
    }
    // 统计占满中央区：隐藏并暂停场景，保留同一 Canvas/相机/图层
    await clickModule('统计')
    const statsMounted = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.view === 'mine' && p.dataset.source === 'RESOURCE' ? 1 : 0
    })()`, { timeout: 30000 })
    check('统计模块占据中央区并加载默认 mine/RESOURCE', statsMounted === 1)
    const statsState = await evaluateJson(`(() => {
        const info = __geomine.info()
        const scene = document.querySelector('[data-testid="scene-stage"]')
        return {
            rendering: info.rendering, picking: info.pickingEnabled,
            models: info.models.length, camera: info.camera,
            sceneDisplay: scene ? getComputedStyle(scene).display : null,
            sceneWidth: scene ? scene.getBoundingClientRect().width : null,
            results: Boolean(document.querySelector('.results')),
            panelCount: document.querySelectorAll('[data-testid="statistics-panel"]').length,
            centralHeight: document.querySelector('[data-testid="statistics-panel"]')?.getBoundingClientRect().height ?? 0,
            sameCanvas: document.querySelector('[data-testid="scene-stage"] canvas') === window.__statSceneCanvas,
        }
    })()`)
    const statsCameraDelta = Math.max(
        ...initialCamera.position.map((value, index) => Math.abs(value - statsState.camera.position[index])),
        ...initialCamera.target.map((value, index) => Math.abs(value - statsState.camera.target[index])),
    )
    check('统计打开时隐藏场景并暂停渲染/拾取，保留同一 Canvas/相机/图层',
        statsState.rendering === false && statsState.picking === false
        && statsState.models === 8 && statsState.sceneDisplay === 'none' && statsState.sceneWidth === 0
        && statsState.results === false && statsState.panelCount === 1 && statsState.centralHeight > 500
        && statsState.sameCanvas === true && statsCameraDelta < 0.5,
        JSON.stringify({ ...statsState, statsCameraDelta }))
    await clickModule('模型')
    await sleep(700)
    const restoredState = await evaluateJson(`(() => {
        const info = __geomine.info()
        const scene = document.querySelector('[data-testid="scene-stage"]')
        return {
            rendering: info.rendering, picking: info.pickingEnabled,
            models: info.models.length, camera: info.camera,
            sceneDisplay: scene ? getComputedStyle(scene).display : null,
            statsPanel: Boolean(document.querySelector('[data-testid="statistics-panel"]')),
            sameCanvas: document.querySelector('[data-testid="scene-stage"] canvas') === window.__statSceneCanvas,
        }
    })()`)
    const restoredCameraDelta = Math.max(
        ...initialCamera.position.map((value, index) => Math.abs(value - restoredState.camera.position[index])),
        ...initialCamera.target.map((value, index) => Math.abs(value - restoredState.camera.target[index])),
    )
    check('退出统计恢复场景渲染/拾取与可见状态，保留同一 Canvas/相机',
        restoredState.rendering === true && restoredState.picking === true
        && restoredState.models === 8 && restoredState.sceneDisplay !== 'none'
        && restoredState.statsPanel === false && restoredState.sameCanvas === true
        && restoredCameraDelta < 0.5,
        JSON.stringify({ rendering: restoredState.rendering, picking: restoredState.picking, display: restoredState.sceneDisplay, restoredCameraDelta }))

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

    // ==================== P6b：四个统计视图 / 交互 / 刷新回退 / 两尺寸 ====================
    const p6bEvidence = {}
    await clickModule('统计')
    const p6bReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.view === 'mine' && p.dataset.source === 'RESOURCE' ? 1 : 0
    })()`, { timeout: 30000 })
    await sleep(350)

    // 1) 1920×1080：逐项点击四个视图，唯一视图、旧节点卸载、标题/内容/右栏/地址同步
    const mineSnap = await assertStatView('mine', 'P6b 1920 视图「矿区概况」：唯一视图、旧节点卸载、标题/内容/右栏/地址同步')
    const mineContent = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        return {
            project: t('[data-testid="mine-project-name"]'),
            version: t('[data-testid="mine-version-id"]'),
            versionNo: t('[data-testid="mine-version-no"]'),
            origin: t('[data-testid="mine-origin"]'),
            zscale: t('[data-testid="mine-zscale"]'),
            strata: t('[data-testid="mine-count-strata"]'),
            layers: t('[data-testid="mine-count-layers"]'),
            boreholes: t('[data-testid="mine-count-boreholes"]'),
            segments: t('[data-testid="mine-count-segments"]'),
            roadways: t('[data-testid="mine-count-roadways"]'),
            workingFaces: t('[data-testid="mine-count-workingfaces"]'),
            settlement: t('[data-testid="mine-count-settlement"]'),
            range: t('[data-testid="mine-xy-range"]'),
            valid: t('[data-testid="mine-xy-valid"]'),
            sourceVersion: t('[data-testid="mine-source-version"]'),
            scatter: Boolean(document.querySelector('[data-testid="mine-scatter-chart"] canvas')),
            navItems: document.querySelectorAll('[data-testid="statistics-nav"] [data-nav]').length,
            active: [...document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]')].map(el => el.dataset.stat),
        }
    })()`)
    check('矿区概况内容：项目/版本/原点/20×、资源总数（8/8/182/3268/1/1/1）、孔位散点与来源版本 8',
        p6bReady === 1
        && mineContent.project === '锦界煤矿三维地质模型' && mineContent.version === '7' && mineContent.versionNo === '1'
        && mineContent.origin.includes('37428072.485') && mineContent.origin.includes('4300144.085') && mineContent.origin.includes('1149.659')
        && mineContent.zscale === '20×'
        && mineContent.strata.includes('8') && mineContent.layers.includes('8')
        && mineContent.boreholes.includes('182') && mineContent.segments.includes('3268')
        && mineContent.roadways.includes('1') && mineContent.workingFaces.includes('1') && mineContent.settlement.includes('1')
        && mineContent.range.includes('37421984.00') && mineContent.range.includes('4306319.93')
        && mineContent.valid.includes('有效 182') && mineContent.valid.includes('缺坐标 0')
        && mineContent.sourceVersion.includes('当前模型 7') && mineContent.sourceVersion.includes('全量实测来自版本 8')
        && mineContent.scatter && mineContent.navItems === 4 && mineContent.active.join(',') === 'mine',
        JSON.stringify(mineContent))
    await screenshot('05-stat-mine-1920')

    // 点散点 → 转「钻孔与层段」并定位同一来源的孔
    await evaluate(`(() => {
        const el = document.querySelector('[data-testid="mine-scatter-chart"]')
        if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' })
        return Boolean(el)
    })()`)
    await sleep(220)
    const scatterTarget = await evaluateJson(`(() => {
        const el = document.querySelector('[data-testid="mine-scatter-chart"]')
        const info = window.__geomine?.statistics?.info?.()
        const points = info?.holes?.xy?.points || []
        if (!el || !points.length) return null
        const rect = el.getBoundingClientRect()
        const xValues = points.map(point => point.xM)
        const yValues = points.map(point => point.yM)
        const rawXMin = Math.min(...xValues), rawXMax = Math.max(...xValues)
        const rawYMin = Math.min(...yValues), rawYMax = Math.max(...yValues)
        const xPad = rawXMax - rawXMin > 1e-9 ? (rawXMax - rawXMin) * 0.03 : 1
        const yPad = rawYMax - rawYMin > 1e-9 ? (rawYMax - rawYMin) * 0.03 : 1
        const xMin = rawXMin - xPad, xMax = rawXMax + xPad
        const yMin = rawYMin - yPad, yMax = rawYMax + yPad
        const width = Math.max(rect.width, 320), height = Math.max(rect.height, 220)
        const pad = { left: 64, right: 22, top: 18, bottom: 42 }
        const availW = Math.max(80, width - pad.left - pad.right)
        const availH = Math.max(80, height - pad.top - pad.bottom)
        const dataAspect = (xMax - xMin) / (yMax - yMin)
        let plotW = availW, plotH = availH
        if (availW / availH > dataAspect) plotW = availH * dataAspect
        else plotH = availW / dataAspect
        const grid = {
            left: Math.round(pad.left + (availW - plotW) / 2),
            top: Math.round(pad.top + (availH - plotH) / 2),
            width: Math.max(60, Math.round(plotW)),
            height: Math.max(60, Math.round(plotH)),
        }
        const sorted = [...points].sort((a, b) => a.xM - b.xM)
        const point = sorted[Math.floor(sorted.length / 2)]
        return {
            code: point.code,
            x: rect.left + grid.left + ((point.xM - xMin) / (xMax - xMin)) * grid.width,
            y: rect.top + grid.top + grid.height * (1 - (point.yM - yMin) / (yMax - yMin)),
            rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, grid,
        }
    })()`)
    if (scatterTarget) await clickAt(scatterTarget.x, scatterTarget.y)
    const scatterNavigation = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const info = window.__geomine?.statistics?.info?.()
        return p && p.dataset.view === 'holes' && info?.selectedHoleCode
            && location.search.includes('stat=holes')
            && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1 ? 1 : 0
    })()`, { timeout: 6000 })
    const scatterState = await evaluateJson(`(() => {
        const info = window.__geomine?.statistics?.info?.()
        const code = info?.selectedHoleCode || ''
        const row = document.querySelector('[data-testid="hole-row"][data-hole-code="' + code + '"]')
        return {
            view: document.querySelector('[data-testid="statistics-panel"]')?.dataset.view,
            selectedHoleCode: code,
            rowSelected: row?.dataset.selected || null,
            rightText: document.querySelector('[data-testid="stat-selected-hole"]')?.innerText || '',
            url: location.search,
        }
    })()`)
    check('点孔位散点转「钻孔与层段」并定位同一来源的孔（右栏与孔表选中同步）',
        Boolean(scatterTarget) && scatterNavigation === 1
        && scatterState.view === 'holes' && scatterState.selectedHoleCode.length > 0
        && scatterState.rowSelected === '1'
        && scatterState.rightText.includes(scatterState.selectedHoleCode)
        && scatterState.url.includes('stat=holes'),
        JSON.stringify({ target: scatterTarget?.code, state: scatterState }))

    await clickStatNav('holes')
    const holesReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'holes' && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.boreholesCount === '182' && location.search.includes('stat=holes')
            && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1 ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(350)
    const holesSnap = await assertStatView('holes', 'P6b 1920 视图「钻孔与层段」：唯一视图、旧节点卸载、标题/内容/右栏/地址同步')
    const holesContent = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            kpiHoles: t('[data-testid="holes-kpi-holes"]'),
            kpiSegments: t('[data-testid="holes-kpi-segments"]'),
            kpiDepth: t('[data-testid="holes-kpi-total-depth"]'),
            kpiMean: t('[data-testid="holes-kpi-depth-stats"]'),
            kpiIncomplete: t('[data-testid="holes-kpi-incomplete"]'),
            elevValid: t('[data-testid="stat-elevation-valid"]'),
            elevMissing: t('[data-testid="stat-elevation-missing"]'),
            thickValid: t('[data-testid="stat-thickness-valid"]'),
            thickMissing: t('[data-testid="stat-thickness-missing"]'),
            thickZero: t('[data-testid="stat-thickness-zero"]'),
            thickNegative: t('[data-testid="stat-thickness-negative"]'),
            elevCanvas: Boolean(document.querySelector('[data-testid="stat-elevation-chart"] canvas')),
            thickCanvas: Boolean(document.querySelector('[data-testid="stat-thickness-chart"] canvas')),
            rows: p.querySelectorAll('[data-testid="hole-row"]').length,
            firstCode: p.querySelector('[data-testid="hole-row"]')?.dataset.holeCode || '',
            sourceVersion: t('[data-testid="holes-source-version"]'),
            unitHint: t('.unit-hint'),
        }
    })()`)
    check('钻孔与层段内容：182 孔/3268 段/总进尺 25399.53 m/均值 139.558、两直方图与 182 行孔表',
        holesReady === 1
        && holesContent.kpiHoles.includes('182') && holesContent.kpiSegments.includes('3268')
        && holesContent.kpiDepth.includes('25399.53') && holesContent.kpiDepth.includes('有效孔深 182')
        && holesContent.kpiMean.includes('139.558')
        && holesContent.elevValid.includes('有效 182') && holesContent.elevMissing.includes('缺失 0')
        && holesContent.thickValid.includes('有效 3268') && holesContent.thickMissing.includes('缺失 0')
        && holesContent.thickZero.includes('零厚 4') && holesContent.thickNegative.includes('负厚异常 0')
        && holesContent.elevCanvas && holesContent.thickCanvas && holesContent.rows === 182
        && holesContent.sourceVersion.includes('当前模型 7') && holesContent.sourceVersion.includes('全量实测来自版本 8')
        && holesContent.unitHint.includes('固定 m'),
        JSON.stringify(holesContent))
    await screenshot('06-stat-holes-1920')

    // 展开/选中孔表行
    const firstCode = holesContent.firstCode
    const expandState = await evaluateJson(`(() => {
        const row = document.querySelector('[data-testid="hole-row"]')
        if (!row) return null
        const code = row.dataset.holeCode
        row.click()
        row.querySelector('.expand-btn')?.click()
        return { code }
    })()`)
    await sleep(220)
    const segmentsState = await evaluateJson(`(() => {
        const code = ${JSON.stringify(firstCode)}
        const segRow = document.querySelector('[data-testid="hole-segments-' + code + '"]')
        const row = document.querySelector('[data-testid="hole-row"][data-hole-code="' + code + '"]')
        return {
            expanded: Boolean(segRow),
            segmentRows: document.querySelectorAll('[data-testid="hole-segment"]').length,
            header: segRow?.querySelector('.seg-table thead')?.innerText || '',
            firstSegment: segRow?.querySelector('[data-testid="hole-segment"]')?.innerText || '',
            selected: row?.dataset.selected,
            rightCode: document.querySelector('[data-testid="stat-selected-hole"]')?.innerText || '',
        }
    })()`)
    check('孔表展开层段与选中详情：原始层名/顶底深/厚度固定 m，右栏同步所选孔',
        expandState?.code === firstCode && segmentsState.expanded && segmentsState.segmentRows > 0
        && segmentsState.header.includes('原始层名')
        && segmentsState.header.includes('顶深 / m') && segmentsState.header.includes('底深 / m') && segmentsState.header.includes('厚度 / m')
        && segmentsState.firstSegment.length > 0
        && segmentsState.selected === '1' && segmentsState.rightCode.includes(firstCode),
        JSON.stringify(segmentsState))
    await evaluate(`document.querySelector('[data-testid="hole-row"] .expand-btn')?.click(); 1`)
    await sleep(120)
    const collapsed = await evaluate(`document.querySelectorAll('[data-testid="hole-segments-${firstCode}"]').length === 0`)
    check('再次点击收起层段展开行', collapsed === true)

    // 点箱筛选（真实点击 ECharts 柱）：层厚首箱 → 命中孔表，不改全量卡片
    const thickGeom = await clickChartBar('[data-testid="stat-thickness-chart"]', 0, 8)
    const thickFiltered = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const info = window.__geomine?.statistics?.info?.()
        return p && p.dataset.filterActive === '1' && info?.selectedBinInfo?.kind === 'thickness'
            && info.selectedBinInfo.binIndex === 0 ? 1 : 0
    })()`, { timeout: 6000 })
    const filterState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        const info = window.__geomine?.statistics?.info?.() ?? null
        return {
            active: p.dataset.filterActive,
            hit: Number(p.dataset.filterHit), total: Number(p.dataset.filterTotal),
            rows: p.querySelectorAll('[data-testid="hole-row"]').length,
            boreholes: p.dataset.boreholesCount, segments: p.dataset.segmentsCount,
            thicknessValid: p.dataset.thicknessValid, thicknessBinTotal: p.dataset.thicknessBinTotal,
            filterLabel: t('[data-testid="stat-filter-label"]'), filterCount: t('[data-testid="stat-filter-count"]'),
            status: t('[data-testid="holes-filter-status"]'),
            clearVisible: Boolean(document.querySelector('[data-testid="holes-clear-filter"]')),
            bin: info?.selectedBinInfo ? {
                kind: info.selectedBinInfo.kind, index: info.selectedBinInfo.binIndex,
                label: info.selectedBinInfo.label,
                startM: info.selectedBinInfo.bin.startM, endM: info.selectedBinInfo.bin.endM,
            } : null,
        }
    })()`)
    check('选箱命中：点击层厚直方图首箱 → 孔表仅列命中孔，命中/总数与全量卡片不变',
        thickFiltered === 1 && thickGeom
        && filterState.active === '1' && filterState.bin?.kind === 'thickness' && filterState.bin.index === 0
        && filterState.hit > 0 && filterState.rows === filterState.hit && filterState.total === 182
        && filterState.boreholes === '182' && filterState.segments === '3268'
        && filterState.thicknessValid === '3268' && filterState.thicknessBinTotal === '3268'
        && filterState.filterCount.includes(String(filterState.hit)) && filterState.filterCount.includes('182')
        && filterState.status.includes('命中') && filterState.status.includes('182')
        && filterState.clearVisible,
        JSON.stringify({ ...filterState, geom: thickGeom }))
    // 命中层段只含落在该箱的厚度
    const hitRowClicked = await evaluate(`(() => {
        const row = document.querySelector('[data-testid="statistics-panel"] [data-testid="hole-row"]')
        if (!row) return false
        row.querySelector('.expand-btn')?.click()
        return true
    })()`)
    await sleep(220)
    const hitSegments = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const row = p.querySelector('[data-testid="hole-row"]')
        if (!row) return null
        const cells = [...p.querySelectorAll('[data-testid="hole-segment"] td:last-child')]
            .map(td => td.textContent.trim())
        return { countCell: row.querySelector('td:last-child')?.textContent?.replace(/\\s+/g, ' ').trim() || '', cells }
    })()`)
    const binRange = filterState.bin ? [filterState.bin.startM, filterState.bin.endM] : [0, 0]
    const segmentsInBin = hitRowClicked === true && Array.isArray(hitSegments?.cells) && hitSegments.cells.length > 0
        && hitSegments.cells.every(text => {
            const match = text.match(/-?\d+(?:\.\d+)?/)
            if (!match) return false
            const value = Number(match[0])
            return value >= binRange[0] - 0.01 && value <= binRange[1] + 0.01
        })
    check('厚度箱筛选展开行只列命中层段（厚度均落在所选箱范围）', segmentsInBin, JSON.stringify(hitSegments).slice(0, 300))
    await evaluate(`document.querySelector('[data-testid="holes-clear-filter"]')?.click(); 1`)
    const cleared = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const info = window.__geomine?.statistics?.info?.()
        return p && p.dataset.filterActive === '0' && p.querySelectorAll('[data-testid="hole-row"]').length === 182
            && !info?.selectedBin ? 1 : 0
    })()`, { timeout: 6000 })
    check('清除选箱恢复全部 182 孔与全量统计', cleared === 1)

    // 孔口高程首箱筛选：命中数 = 首箱计数
    await clickChartBar('[data-testid="stat-elevation-chart"]', 0, 8)
    const elevFiltered = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const info = window.__geomine?.statistics?.info?.()
        return p && p.dataset.filterActive === '1' && info?.selectedBinInfo?.kind === 'elevation'
            && info.selectedBinInfo.binIndex === 0 ? 1 : 0
    })()`, { timeout: 6000 })
    const elevFilterState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const bins = JSON.parse(p.dataset.elevationBins || '[]')
        return {
            hit: Number(p.dataset.filterHit), total: Number(p.dataset.filterTotal),
            rows: p.querySelectorAll('[data-testid="hole-row"]').length,
            binCount: bins[0]?.count,
            boreholes: p.dataset.boreholesCount, segments: p.dataset.segmentsCount,
        }
    })()`)
    check('孔口高程点箱命中：命中孔数 = 首箱样本数，总数仍 182，卡片不变',
        elevFiltered === 1 && elevFilterState.hit === elevFilterState.binCount
        && elevFilterState.rows === elevFilterState.hit && elevFilterState.total === 182
        && elevFilterState.boreholes === '182' && elevFilterState.segments === '3268',
        JSON.stringify(elevFilterState))
    await evaluate(`document.querySelector('[data-testid="holes-clear-filter"]')?.click(); 1`)
    await poll(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.filterActive === '0' ? 1 : 0`, { timeout: 4000 })

    // 来源切换（holes 页）：冻结快照 12/268，图/表/标题/右栏同步换源并清选孔/选箱
    const snapClicked = await clickStatSource('冻结快照')
    const snapReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'holes' && p.dataset.source === 'SNAPSHOT'
            && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268'
            && location.search.includes('scope=SNAPSHOT') ? 1 : 0
    })()`, { timeout: 20000 })
    const snapState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        const info = window.__geomine?.statistics?.info?.() ?? null
        return {
            source: p.dataset.source, holes: p.dataset.boreholesCount, segments: p.dataset.segmentsCount,
            rows: p.querySelectorAll('[data-testid="hole-row"]').length,
            elevCanvas: Boolean(document.querySelector('[data-testid="stat-elevation-chart"] canvas')),
            thickCanvas: Boolean(document.querySelector('[data-testid="stat-thickness-chart"] canvas')),
            sourceVersion: t('[data-testid="holes-source-version"]'),
            activeSource: t('[data-testid="stat-active-source"]'),
            controlsTitle: t('[data-testid="stat-controls-title"]'),
            selectedHoleCode: info?.selectedHoleCode ?? null, selectedBin: info?.selectedBin ?? null,
            url: location.search,
        }
    })()`)
    check('来源切冻结快照：图/表/标题/右栏同步换源为 12 孔 / 268 段，清空选孔与选箱',
        snapClicked === true && snapReady === 1
        && snapState.source === 'SNAPSHOT' && snapState.holes === '12' && snapState.segments === '268'
        && snapState.rows === 12 && snapState.elevCanvas && snapState.thickCanvas
        && snapState.sourceVersion.includes('当前模型 7') && snapState.sourceVersion.includes('冻结快照来自版本 7')
        && snapState.activeSource.includes('冻结快照') && snapState.controlsTitle === '钻孔筛选与单位'
        && snapState.selectedHoleCode === null && snapState.selectedBin === null
        && snapState.url.includes('scope=SNAPSHOT'),
        JSON.stringify(snapState))
    const resClicked = await clickStatSource('全量实测')
    const resReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.source === 'RESOURCE' && p.dataset.view === 'holes'
            && p.dataset.boreholesCount === '182' && p.dataset.segmentsCount === '3268'
            && location.search.includes('scope=RESOURCE') ? 1 : 0
    })()`, { timeout: 20000 })
    check('holes 页可切回全量实测 182/3268，标题/右栏保持当前视图', resClicked === true && resReady === 1,
        await evaluate('location.search'))

    // 2) 地层模型视图
    await clickStatNav('strata')
    const strataReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'strata' && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && document.querySelectorAll('[data-testid="strata-row"]').length === 8
            && location.search.includes('stat=strata') ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(200)
    const strataSnap = await assertStatView('strata', 'P6b 1920 视图「地层模型」：唯一视图、旧节点卸载、标题/内容/右栏/地址同步')
    const strataContent = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        return {
            objects: t('[data-testid="strata-comp-objects"]'), layers: t('[data-testid="strata-comp-layers"]'),
            explicit: t('[data-testid="strata-comp-explicit"]'), implicit: t('[data-testid="strata-comp-implicit"]'),
            other: t('[data-testid="strata-comp-other"]'), hashes: t('[data-testid="strata-comp-hashes"]'),
            shared: t('[data-testid="strata-comp-shared"]'), unidentified: t('[data-testid="strata-comp-unidentified"]'),
            rows: document.querySelectorAll('[data-testid="strata-row"]').length,
            catalogCount: t('[data-testid="strata-catalog-count"]'),
            missingHash: document.querySelectorAll('[data-testid="strata-render-missing"], [data-testid="strata-shell-missing"]').length,
        }
    })()`)
    check('地层模型内容：8 对象/8 层/显式 5/隐式 3/其他 0/哈希齐备 8/共享 8/未识别 0，目录 8 行',
        strataReady === 1
        && strataContent.objects.includes('8') && strataContent.layers.includes('8')
        && strataContent.explicit.includes('5') && strataContent.implicit.includes('3')
        && strataContent.other.includes('0') && strataContent.hashes.includes('8')
        && strataContent.shared.includes('8') && strataContent.unidentified.includes('0')
        && strataContent.rows === 8 && strataContent.catalogCount.includes('全部 8')
        && strataContent.missingHash === 0,
        JSON.stringify(strataContent))
    await screenshot('07-stat-strata-1920')
    const strataRowClick = await evaluateJson(`(() => {
        const row = document.querySelector('[data-testid="strata-row"]')
        if (!row) return null
        row.click()
        return { code: row.dataset.assetCode, kind: row.dataset.kindGroup }
    })()`)
    await sleep(160)
    const strataDetail = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        return {
            selected: document.querySelectorAll('[data-testid="strata-row"][data-selected="1"]').length,
            code: t('[data-testid="stat-selected-asset-code"]'),
            render: t('[data-testid="stat-selected-asset-render"]'),
            shell: t('[data-testid="stat-selected-asset-shell"]'),
            shared: t('[data-testid="stat-selected-asset-shared"]'),
        }
    })()`)
    check('分层目录点行：右栏显示所选对象属性（code/哈希齐备/sharedGeometry）',
        Boolean(strataRowClick?.code) && strataDetail.selected === 1
        && strataDetail.code.includes(strataRowClick.code)
        && !strataDetail.render.includes('未登记') && !strataDetail.shell.includes('未登记'),
        JSON.stringify({ row: strataRowClick, detail: strataDetail }))
    const filterClick = await evaluate(`(() => {
        const btn = document.querySelector('[data-testid="stat-strata-filter"] [data-filter="explicit"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const filterExplicit = await poll(`document.querySelectorAll('[data-testid="strata-row"]').length === 5 ? 1 : 0`, { timeout: 4000 })
    const strataFilterState = await evaluateJson(`(() => {
        const info = window.__geomine?.statistics?.info?.()
        return {
            count: document.querySelector('[data-testid="strata-catalog-count"]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
            filter: info?.strataKindFilter,
            allRows: info?.strata?.rows?.length,
            sceneModels: window.__geomine?.info?.().models?.length ?? null,
        }
    })()`)
    check('右栏地层类型筛选：目录显式 5 / 总数 8，不全量改数据、不改三维场景显隐',
        filterClick === true && filterExplicit === 1
        && strataFilterState.filter === 'explicit' && strataFilterState.allRows === 8
        && strataFilterState.count.includes('筛选 5 / 总数 8')
        && strataFilterState.sceneModels === 8,
        JSON.stringify(strataFilterState))
    await evaluate(`document.querySelector('[data-testid="stat-strata-filter"] [data-filter="all"]')?.click(); 1`)
    await poll(`document.querySelectorAll('[data-testid="strata-row"]').length === 8 ? 1 : 0`, { timeout: 4000 })

    // 3) 工程与沉陷视图
    await clickStatNav('engineering')
    const engReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'engineering' && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && document.querySelectorAll('[data-testid="aux-row"]').length === 2
            && document.querySelectorAll('[data-testid="settlement-stage-row"]').length === 4
            && location.search.includes('stat=engineering') ? 1 : 0
    })()`, { timeout: 15000 })
    await sleep(250)
    const engSnap = await assertStatView('engineering', 'P6b 1920 视图「工程与沉陷」：唯一视图、旧节点卸载、标题/内容/右栏/地址同步')
    const engContent = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        const aux = [...document.querySelectorAll('[data-testid="aux-row"]')].map(row => ({
            kind: row.dataset.kind, code: row.dataset.code,
            shiftM: row.dataset.shiftM, applied: row.dataset.shiftApplied,
        }))
        return {
            roadwayCount: t('[data-testid="engineering-roadway-count"]'),
            workingFaceCount: t('[data-testid="engineering-workingface-count"]'),
            aux,
            fieldName: t('[data-testid="settlement-field-name"]'),
            peak: t('[data-testid="settlement-peak"]'),
            tablePeak: t('[data-testid="settlement-table-peak"]'),
            stageCount: t('[data-testid="settlement-stage-count"]'),
            layerCount: t('[data-testid="settlement-layer-count"]'),
            vertexCount: t('[data-testid="settlement-vertex-count"]'),
            stageRows: document.querySelectorAll('[data-testid="settlement-stage-row"]').length,
            fieldOptions: document.querySelectorAll('[data-testid="settlement-field-option"]').length,
            simTag: t('[data-testid="settlement-simulated-tag"]'),
            declaration: t('[data-testid="settlement-declaration"]'),
            chart: Boolean(document.querySelector('[data-testid="settlement-chart"] canvas')),
            headerVertices: t('.settle-table thead'),
        }
    })()`)
    check('工程模型与沉陷场内容：roadway/workingFace 各 1 份、shiftM 0.321506/shiftApplied=true；4 期/8 层/344047 顶点/峰值 3.906 m + 模拟声明',
        engReady === 1 && engSnap
        && engContent.roadwayCount.includes('1') && engContent.workingFaceCount.includes('1')
        && engContent.aux.length === 2
        && engContent.aux.every(row => Math.abs(Number(row.shiftM) - 0.321506) < 1e-6 && row.applied === 'true')
        && engContent.aux.some(row => row.code === 'roadways') && engContent.aux.some(row => row.code === 'working_faces')
        && engContent.fieldName === 'formal_8obj_pim_v1' && engContent.peak === '3.906 m' && engContent.tablePeak === '3.906 m'
        && engContent.stageCount === '4' && engContent.layerCount === '8' && engContent.vertexCount === '344047'
        && engContent.stageRows === 4 && engContent.fieldOptions === 1
        && engContent.simTag === '模拟数据，非实测' && engContent.declaration.includes('模拟')
        && engContent.headerVertices.includes('affectedVertices（个）')
        && engContent.chart,
        JSON.stringify(engContent))
    await screenshot('08-stat-engineering-1920')
    const stageClick = await evaluate(`(() => {
        const row = document.querySelector('[data-testid="settlement-stage-row"][data-stage-index="3"]')
        if (!row) return false
        row.click()
        return true
    })()`)
    const stageReady = await poll(`document.querySelector('[data-testid="stat-stage-max"]')?.textContent?.includes('3.906') ? 1 : 0`, { timeout: 4000 })
    const stageState = await evaluateJson(`(() => {
        const t = sel => document.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || ''
        const settle = window.__geomine?.settlement?.info?.() ?? null
        return {
            field: t('[data-testid="stat-stage-field"]'), index: t('[data-testid="stat-stage-index"]'),
            max: t('[data-testid="stat-stage-max"]'), affected: t('[data-testid="stat-stage-affected"]'),
            selected: document.querySelector('[data-testid="settlement-stage-row"][data-stage-index="3"]')?.dataset.selected,
            settlementEnabled: settle?.enabled === true, settlementPlaying: settle?.playing === true,
        }
    })()`)
    check('沉陷阶段点行：右栏概要 #3 / 12 月 / 3.906 m / 209513，不触发沉陷动画或数据请求',
        stageClick === true && stageReady === 1 && stageState.field === 'formal_8obj_pim_v1'
        && stageState.index.includes('#3') && stageState.index.includes('12 月')
        && stageState.max === '3.906 m' && stageState.affected === '209513'
        && stageState.selected === '1' && stageState.settlementEnabled === false && stageState.settlementPlaying === false,
        JSON.stringify(stageState))

    // 4) 资源卡片直达对应子页
    await clickStatNav('mine')
    await poll(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'mine' && location.search.includes('stat=mine') ? 1 : 0`, { timeout: 5000 })
    await sleep(180)
    const resourceClick = await evaluate(`(() => {
        const btn = document.querySelector('[data-testid="mine-count-boreholes"]')
        if (!btn) return false
        btn.click()
        return true
    })()`)
    const afterResource = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'holes' && location.search.includes('stat=holes')
            && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1 ? 1 : 0
    })()`, { timeout: 5000 })
    check('资源总数卡片点击直达对应子页（钻孔 → holes，标题/右栏同步）',
        resourceClick === true && afterResource === 1
        && await evaluate(`document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.includes('钻孔筛选与单位')`),
        await evaluate('location.search'))

    // 5) 前进后退恢复视图
    await clickStatNav('mine')
    await poll(`location.search.includes('stat=mine') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'mine' ? 1 : 0`, { timeout: 5000 })
    await sleep(150)
    await clickStatNav('holes')
    await poll(`location.search.includes('stat=holes') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'holes' ? 1 : 0`, { timeout: 5000 })
    await sleep(150)
    await clickStatNav('strata')
    await poll(`location.search.includes('stat=strata') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'strata' ? 1 : 0`, { timeout: 5000 })
    await sleep(180)
    await evaluate('history.back(); 1')
    const back1 = await poll(`location.search.includes('stat=holes') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'holes' && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1 && document.querySelector('[data-testid="stat-view-title"]')?.textContent?.includes('钻孔与层段') ? 1 : 0`, { timeout: 6000 })
    check('浏览器后退恢复上一统计视图（strata → holes），唯一视图/标题/地址一致', back1 === 1,
        await evaluate('location.pathname + location.search'))
    await evaluate('history.back(); 1')
    const back2 = await poll(`location.search.includes('stat=mine') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'mine' && document.querySelectorAll('[data-testid="stat-view-mine"]').length === 1 && document.querySelector('[data-testid="stat-view-title"]')?.textContent?.includes('矿区概况') ? 1 : 0`, { timeout: 6000 })
    check('浏览器后退恢复矿区概况（holes → mine）', back2 === 1, await evaluate('location.pathname + location.search'))
    await evaluate('history.forward(); 1')
    const forward1 = await poll(`location.search.includes('stat=holes') && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === 'holes' && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1 && document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.includes('钻孔筛选与单位') ? 1 : 0`, { timeout: 6000 })
    check('浏览器前进恢复钻孔与层段视图（mine → holes）', forward1 === 1, await evaluate('location.pathname + location.search'))

    // 6) 离开统计清理参数 / 同版本返回记住最近视图 / 相机与 Canvas 保持
    const cameraBeforeStatsLeave = await evaluateJson('__geomine.info().camera')
    await clickModule('模型')
    await sleep(600)
    const leaveState = await evaluateJson(`(() => {
        const info = __geomine.info()
        return {
            url: location.pathname + location.search,
            panel: Boolean(document.querySelector('[data-testid="statistics-panel"]')),
            rendering: info.rendering, picking: info.pickingEnabled,
            models: info.models.length,
            sceneDisplay: getComputedStyle(document.querySelector('[data-testid="scene-stage"]')).display,
        }
    })()`)
    check('离开统计清理 stat/scope 参数并恢复场景渲染/拾取（保留 8 图层）',
        !leaveState.url.includes('stat=') && !leaveState.url.includes('scope=')
        && !leaveState.url.includes('mode=statistics') && leaveState.panel === false
        && leaveState.rendering === true && leaveState.picking === true
        && leaveState.sceneDisplay !== 'none' && leaveState.models === 8,
        JSON.stringify(leaveState))
    await clickModule('统计')
    const remembered = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.view === 'holes' && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && location.search.includes('stat=holes') && location.search.includes('scope=RESOURCE') ? 1 : 0
    })()`, { timeout: 15000 })
    const rememberState = await evaluateJson(`(() => {
        const info = __geomine.info()
        const camera = info.camera
        return {
            view: document.querySelector('[data-testid="statistics-panel"]')?.dataset.view,
            url: location.search,
            rendering: info.rendering, picking: info.pickingEnabled,
            sameCanvas: document.querySelector('[data-testid="scene-stage"] canvas') === window.__statSceneCanvas,
            models: info.models.length,
            cameraDelta: Math.max(
                ...${JSON.stringify(cameraBeforeStatsLeave.position)}.map((v, i) => Math.abs(v - camera.position[i])),
                ...${JSON.stringify(cameraBeforeStatsLeave.target)}.map((v, i) => Math.abs(v - camera.target[i])),
            ),
        }
    })()`)
    check('同版本返回统计记住最近视图（holes）并保持同一 Canvas/相机/8 图层，场景仍暂停',
        remembered === 1 && rememberState.sameCanvas === true && rememberState.models === 8
        && rememberState.rendering === false && rememberState.picking === false
        && rememberState.cameraDelta < 0.5,
        JSON.stringify(rememberState))

    // 7) 刷新当前版本：重取挂接资源、保留视图与地址
    const beforeRefresh = await evaluate(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.lastLoaded || ''`)
    await sleep(40)
    await evaluate(`document.querySelector('[data-testid="stat-refresh"]')?.click(); 1`)
    const refreshed = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.lastLoaded && p.dataset.lastLoaded !== ${JSON.stringify(beforeRefresh)}
            && p.dataset.view === 'holes' && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, { timeout: 15000 })
    const refreshState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            view: p.dataset.view, source: p.dataset.source,
            holes: p.dataset.boreholesCount, segments: p.dataset.segmentsCount,
            rows: document.querySelectorAll('[data-testid="hole-row"]').length,
            canvases: p.querySelectorAll('canvas').length,
            url: location.search,
            lastLoaded: p.dataset.lastLoaded,
            controlsTitle: document.querySelector('[data-testid="stat-controls-title"]')?.textContent?.trim(),
        }
    })()`)
    check('刷新当前版本：重新加载后仍为 holes/RESOURCE 182/3268，图/表/右栏/地址不变',
        refreshed === 1 && refreshState.view === 'holes' && refreshState.source === 'RESOURCE'
        && refreshState.holes === '182' && refreshState.segments === '3268' && refreshState.rows === 182
        && refreshState.canvases >= 2 && refreshState.url.includes('stat=holes')
        && refreshState.url.includes('scope=RESOURCE') && refreshState.controlsTitle === '钻孔筛选与单位'
        && refreshState.lastLoaded !== beforeRefresh,
        JSON.stringify(refreshState))

    // 8) 1280×800：四视图逐项点击，无横向溢出、中央占满、右栏可见、场景隐藏
    await setViewport(1280, 800)
    await sleep(500)
    for (const stat of ['mine', 'holes', 'strata', 'engineering']) {
        await clickStatNav(stat)
        const ready = await poll(`(() => {
            const p = document.querySelector('[data-testid="statistics-panel"]')
            return p && p.dataset.view === '${stat}' && p.dataset.loaded === '1' && p.dataset.loading !== '1'
                && location.search.includes('stat=${stat}') ? 1 : 0
        })()`, { timeout: 15000 })
        await sleep(280)
        await assertStatView(stat, `P6b 1280×800 视图「${STAT_VIEW_EXPECT[stat].title}」：唯一视图、旧节点卸载、标题/内容/右栏/地址同步`)
        const layout = await evaluateJson(`(() => {
            const p = document.querySelector('[data-testid="statistics-panel"]')
            const controls = document.querySelector('[data-testid="statistics-controls"]')
            const view = document.querySelector('[data-testid="stat-view-${stat}"]')
            const pr = p?.getBoundingClientRect()
            const cr = controls?.getBoundingClientRect()
            const vr = view?.getBoundingClientRect()
            return {
                overflowX: document.documentElement.scrollWidth > innerWidth,
                panelWidth: pr?.width || 0, panelHeight: pr?.height || 0,
                controlsRight: cr ? cr.right <= innerWidth + 1 && cr.width > 100 : false,
                controlsWidth: cr?.width || 0,
                viewHeight: vr?.height || 0, viewWidth: vr?.width || 0,
                canvases: p?.querySelectorAll('canvas').length || 0,
                sceneHidden: getComputedStyle(document.querySelector('[data-testid="scene-stage"]')).display === 'none',
                activeNav: document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]').length,
            }
        })()`)
        check(`P6b 1280×800「${STAT_VIEW_EXPECT[stat].title}」：无横向溢出、中央占满、右栏可见、场景隐藏`,
            ready === 1 && !layout.overflowX && layout.panelHeight > 500 && layout.panelWidth > 500
            && layout.controlsRight && layout.viewHeight > 400 && layout.sceneHidden
            && layout.activeNav === 1
            && (stat === 'strata' ? layout.canvases === 0 : layout.canvases >= 1),
            JSON.stringify(layout))
        await screenshot(`09-stat-${stat}-1280`)
        p6bEvidence[`1280-${stat}`] = { snap: await statViewSnapshot(), layout }
    }
    await clickModule('模型')
    await sleep(550)
    const exit1280 = await evaluateJson(`(() => {
        const info = __geomine.info()
        return {
            rendering: info.rendering, picking: info.pickingEnabled,
            display: getComputedStyle(document.querySelector('[data-testid="scene-stage"]')).display,
            panel: Boolean(document.querySelector('[data-testid="statistics-panel"]')),
            sameCanvas: document.querySelector('[data-testid="scene-stage"] canvas') === window.__statSceneCanvas,
            models: info.models.length, camera: info.camera,
        }
    })()`)
    const exit1280Delta = Math.max(
        ...initialCamera.position.map((value, index) => Math.abs(value - exit1280.camera.position[index])),
        ...initialCamera.target.map((value, index) => Math.abs(value - exit1280.camera.target[index])),
    )
    check('1280×800 退出统计恢复场景渲染/拾取与同一 Canvas/相机',
        exit1280.rendering === true && exit1280.picking === true && exit1280.display !== 'none'
        && exit1280.panel === false && exit1280.sameCanvas === true && exit1280.models === 8
        && exit1280Delta < 0.5,
        JSON.stringify({ ...exit1280, exit1280Delta }))
    await setViewport(1920, 1080)
    await sleep(350)

    // 9) 直达链接/刷新恢复视图与孔源；非法 stat/scope 归一
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=statistics&stat=holes&scope=SNAPSHOT&remote=1` })
    const deepReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.view === 'holes' && p.dataset.source === 'SNAPSHOT'
            && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268'
            && p.dataset.versionId === '7'
            && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 1
            && document.querySelectorAll('[data-testid="stat-elevation-chart"] canvas').length >= 1
            && document.querySelectorAll('[data-testid="stat-thickness-chart"] canvas').length >= 1
            && document.querySelectorAll('[data-testid="hole-row"]').length === 12 ? 1 : 0
    })()`, { timeout: 40000 })
    await sleep(300)
    const deepState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        const info = typeof window.__geomine?.info === 'function' ? window.__geomine.info() : null
        return {
            view: p?.dataset.view, source: p?.dataset.source,
            holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount,
            versionId: p?.dataset.versionId, sourceVersion: p?.dataset.sourceVersion,
            url: location.pathname + location.search,
            title: document.querySelector('[data-testid="stat-view-title"]')?.textContent?.trim(),
            canvases: p?.querySelectorAll('canvas').length || 0,
            rendering: info?.rendering ?? null, picking: info?.pickingEnabled ?? null,
        }
    })()`)
    check('直达 stat=holes&scope=SNAPSHOT：刷新恢复视图与冻结孔源 12/268，图/表同源、场景暂停',
        deepReady === 1 && deepState.view === 'holes' && deepState.source === 'SNAPSHOT'
        && deepState.holes === '12' && deepState.segments === '268'
        && deepState.versionId === '7' && deepState.sourceVersion === '7'
        && deepState.title === '钻孔与层段' && deepState.canvases >= 2
        && deepState.url.includes('mode=statistics') && deepState.url.includes('stat=holes')
        && deepState.url.includes('scope=SNAPSHOT')
        && deepState.rendering === false && deepState.picking === false,
        JSON.stringify(deepState))
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=statistics&stat=bogus&scope=INVALID&remote=1` })
    const normalized = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.view === 'mine' && p.dataset.source === 'RESOURCE'
            && p.dataset.boreholesCount === '182' && p.dataset.segmentsCount === '3268'
            && location.search.includes('stat=mine') && location.search.includes('scope=RESOURCE')
            && !location.search.includes('bogus') && !location.search.includes('INVALID') ? 1 : 0
    })()`, { timeout: 40000 })
    check('缺省/非法 stat、scope 归一为 mine / RESOURCE 并规范化地址',
        normalized === 1 && await evaluate(`Boolean(document.querySelector('[data-testid="stat-view-mine"]'))`),
        await evaluate('location.pathname + location.search'))
    p6bEvidence.deepLink = deepState
    p6bEvidence.views1920 = { mine: mineSnap, holes: holesSnap, strata: strataSnap, engineering: engSnap }
    p6bEvidence.remembered = rememberState
    p6bEvidence.refresh = refreshState

    // 回到模型工作台，继续原有 P2 布局/深链/慢版本检查
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await poll(`document.querySelector('[data-testid="workspace-page"]') && !document.querySelector('.context-gate') ? 1 : 0`, { timeout: 30000 })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await sleep(500)

    const layout1920 = await evaluateJson(`(() => {
        const version = document.querySelector('.vs-trigger')?.textContent?.trim() || ''
        const white = [...document.querySelectorAll('button, a, .el-dropdown-menu__item')]
            .find(el => /白底出图|论文截图|论文出图|thesis|fig5-/i.test(el.textContent || ''))
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            rail: document.querySelectorAll('.module-rail button').length,
            white: Boolean(white),
            version,
            project: document.querySelector('.project-identity, .project-btn')?.innerText || '',
        }
    })()`)
    check('1920 无横向溢出', !layout1920.overflowX)
    check('顶栏项目/版本可见且无白底入口（P6f 入口清理）', Boolean(!layout1920.white && layout1920.version && layout1920.project.includes('ACTIVE PROJECT')),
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
        const white = [...document.querySelectorAll('button, a, .el-dropdown-menu__item')]
            .find(el => /白底出图|论文截图|论文出图|thesis|fig5-/i.test(el.textContent || ''))
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            rails: rails.length,
            railsClickable: rails.every(visible),
            tasks: tasks.length,
            tasksClickable: tasks.every(visible),
            noWhiteEntry: !white && !document.querySelector('.tb-btn.white'),
        }
    })()`)
    check('1280 无横向溢出', !layout1280.overflowX)
    check('1280 三模块可点击', layout1280.rails === 3 && layout1280.railsClickable)
    check('1280 五个分析任务可点击', layout1280.tasks === 5 && layout1280.tasksClickable, `tasks=${layout1280.tasks}`)
    check('1280 无白底入口（P6f 入口清理）', layout1280.noWhiteEntry)
    await screenshot('02-workspace-1280-model')
    await setViewport(1920, 1080)
    await sleep(300)

    // ==================== 4. 旧深链兼容 ====================
    await send('Page.navigate', { url: `${BASE}/overview/${PROJECT_ID}?version=${VERSION_ID}` })
    const overviewRedirect = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('mode=statistics') ? 1 : 0`, { timeout: 20000 })
    check('旧大屏深链转入工作台统计模块', overviewRedirect === 1, await evaluate('location.pathname + location.search'))
    const statsReady = await poll(`(() => {
        const panel = document.querySelector('[data-testid="statistics-panel"]')
        const view = document.querySelector('[data-testid="stat-view-mine"]')
        const active = document.querySelectorAll('[data-testid="statistics-nav"] [aria-current="page"]')
        return panel && panel.dataset.loaded === '1' && panel.dataset.loading !== '1'
            && panel.dataset.view === 'mine' && panel.dataset.source === 'RESOURCE'
            && panel.dataset.assetsCount === '8' && panel.dataset.layersCount === '8'
            && panel.dataset.boreholesCount === '182' && panel.dataset.segmentsCount === '3268'
            && view && document.querySelectorAll('[data-testid="stat-view-holes"]').length === 0
            && active.length === 1 && active[0].dataset.stat === 'mine'
            && document.querySelector('[data-testid="mine-scatter-chart"] canvas')
            && document.querySelector('[data-testid="stat-view-title"]')?.textContent?.includes('矿区概况')
            && !document.querySelector('.results')
            ? 1 : 0
    })()`, { timeout: 30000 })
    check('统计模块显示默认矿区概况（全量 182/3268、四视图导航唯一活动、无底栏）', statsReady === 1,
        await evaluate(`(() => { const p = document.querySelector('[data-testid="statistics-panel"]'); return p ? JSON.stringify({ view: p.dataset.view, a: p.dataset.assetsCount, h: p.dataset.boreholesCount, s: p.dataset.segmentsCount, search: location.search }) : 'no panel' })()`))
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

    // P7a：已清/不存在项目不再停在红色错误页，而是回到演示工作台并提示原因；
    // 路由项目仍优先解析（先请求 999999 得到 404，再显式回退，不静默拼接项目 7）。
    await send('Page.navigate', { url: `${BASE}/workspace/999999?version=${VERSION_ID}` })
    const routePriority = await poll(`(() => {
        const page = document.querySelector('[data-testid="workspace-page"]')
        return location.pathname === '/workspace/7' && location.search.includes('version=7')
            && page && page.dataset.contextKey.includes('|7|') ? 1 : 0
    })()`, { timeout: 30000 })
    check('真实路由项目优先解析（不存在项目 404 → 显式回演示工作台）', routePriority === 1,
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
        statsState,
        restoredState,
        p6b: p6bEvidence,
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
