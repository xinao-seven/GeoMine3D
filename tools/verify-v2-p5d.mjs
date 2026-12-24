/**
 * 第五章 V2 · P5-3b 验收：轴向/预设视图、正交投影、比例尺/指北针/坐标轴、阶段动画、剖面/裁剪扫掠动画。
 *
 * 覆盖：
 * 1. 设置模态框保存成功自动关闭；重置与保存失败提示保持；新增「视图与投影 / 动画」分组；
 * 2. 六个预设轴向视图 + 重置/适应模型，保留目标点与距离；可选过渡动画；
 * 3. 透视 ↔ 正交双向切换：位置/目标/目标平面视野连续，悬停/拾取/测距/剖面/三轴剖切/标签/沉陷着色正常；
 * 4. 比例尺按工程米实时更新（正交精确 / 透视目标平面），两点工程距离与比例尺一致；指北针与工程 Y 一致；工程坐标轴映射正确；
 * 5. 沉陷阶段动画 0/3/6/12 月顺序播放/暂停/调速，画面标注当前阶段与「模拟数据 · 非实测」，关沉陷即停；
 * 6. 剖面 / 三轴剖切扫掠动画：起始/结束/步长、播放/暂停/复位、节流更新、关闭工具无残留、预留帧导出接口；
 * 7. 偏好保存/刷新/切版本恢复；非法值由 Java 400 拒绝；1920×1080 / 1280×800 无溢出。
 *
 * 前置：Java 18080（project 7 / version 7 + version 8）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-p5d.mjs
 * 证据：docs/v2-p5d/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P5D_CDP_PORT || 9374)
const BASE = process.env.P5D_BASE || 'http://localhost:5185'
const JAVA = process.env.P5D_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P5D_PROJECT_ID || '7'
const VERSION_ID = process.env.P5D_VERSION_ID || '7'
const OTHER_VERSION_ID = process.env.P5D_OTHER_VERSION_ID || '8'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p5d')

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
const network = { preferences: [], section: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 240)}`)
    return result.result?.value
}
const evaluateJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
async function poll(expression, { timeout = 40000, interval = 150 } = {}) {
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
async function mouseMove(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' })
}
async function clickAt(x, y) {
    await mouseMove(x, y)
    await sleep(60)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await sleep(160)
}
async function openSettings() {
    await evaluate(`document.querySelector('.tb-icon[title="设置"]')?.click()`)
    await poll(`document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 15000 })
    await sleep(250)
}
async function clickSettingsGroup(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.ws-nav button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click(); return true
    })()`)
}
async function clickButtonByText(scope, label) {
    return evaluate(`(() => {
        const btns = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})]
        const btn = btns.find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click(); return true
    })()`)
}
async function closeSettings() {
    await clickButtonByText('.workspace-settings .el-dialog__footer', '取消')
    await poll(`document.querySelector('.workspace-settings') ? 0 : 1`, { timeout: 8000 })
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const vecSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const vecNorm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l) }
const angleDiff = (a, b) => { const d = ((a - b) % 360 + 540) % 360 - 180; return Math.abs(d) }

// ==================== Java 个人配置 ====================
async function login() {
    const response = await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })
    const body = await response.json()
    return body.data.accessToken
}
const prefPath = (version = VERSION_ID) => `${JAVA}/projects/${PROJECT_ID}/versions/${version}/visual-preferences/me`
async function getPrefs(token, version = VERSION_ID) {
    const response = await fetch(prefPath(version), { headers: { Authorization: `Bearer ${token}` } })
    return { status: response.status, etag: response.headers.get('etag'), body: await response.json() }
}
async function putPrefs(token, revision, preferences, etag = null, version = VERSION_ID) {
    const response = await fetch(prefPath(version), {
        method: 'PUT',
        headers: {
            Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
            'If-Match': etag ?? `"${revision}"`,
        },
        body: JSON.stringify(preferences),
    })
    return { status: response.status, etag: response.headers.get('etag'), body: await response.json() }
}
const DEFAULT_PREFS = {
    displayZScale: 20,
    hoverLabel: { enabled: true, content: 'name' },
    background: { enabled: true, color: '#101512' },
    grid: { enabled: true },
    representation: {},
    scalarColoring: {
        category: { attribute: 'off', ramp: 'turbo', rangeMode: 'auto', min: 0, max: 0, bins: 0, unit: '' },
        objects: {},
    },
    opacityMapping: {
        category: { enabled: false, attribute: 'burialDepth', min: 0, max: 0, lowOpacity: 0.15, highOpacity: 1, mode: 'linear' },
        objects: {},
    },
    labels: { enabled: false, showStratum: true, showBorehole: false, maxCount: 24, distanceM: 8000 },
    scalarLegend: { enabled: true, position: 'bottom-right', decimals: 2 },
    featureAngle: {},
    viewport: { projection: 'perspective', scaleBar: true, compass: true, axes: true },
    animation: { speed: 1, viewTransition: true },
}
async function resetPrefs(token, version = VERSION_ID) {
    const current = await getPrefs(token, version)
    if (current.body?.data?.revision > 0) {
        return putPrefs(token, current.body.data.revision, DEFAULT_PREFS, current.etag, version)
    }
    return { status: 200 }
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
            const { request } = message.params
            const url = request.url.split('?')[0]
            if (/\/visual-preferences\/me$/.test(url) && request.method === 'PUT') network.preferences.push(request.url)
            if (/\/section$/.test(url) && request.method === 'POST') network.section.push(request.url)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    const token = await login()
    await resetPrefs(token, VERSION_ID)
    await resetPrefs(token, OTHER_VERSION_ID)

    const waitWorkspace = async (label) => {
        const ready = await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
        check(`${label}：工作台与远程桥就绪`, ready === 1)
        const loaded = await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
        check(`${label}：默认加载 8 个地层对象`, loaded === 1)
        await poll(`__geomine.viewport.info().hud ? 1 : 0`, { timeout: 15000 })
        await sleep(400)
    }

    // ==================== 1. 打开工作台 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await waitWorkspace('初始')
    const initial = await evaluateJson(`(() => ({
        view: __geomine.getView(),
        viewport: __geomine.viewport.info(),
        scaleDom: Boolean(document.querySelector('[data-testid="scale-bar"]')),
        compassDom: Boolean(document.querySelector('[data-testid="compass"]')),
        axesDom: Boolean(document.querySelector('[data-testid="engineering-axes"]')),
    }))()`)
    check('默认透视投影与三叠加参照开启', initial.view.projection === 'perspective'
        && initial.viewport.settings.projection === 'perspective'
        && initial.viewport.settings.scaleBar === true && initial.viewport.settings.compass === true
        && initial.viewport.settings.axes === true,
        JSON.stringify(initial.viewport.settings))
    check('比例尺/指北针/工程坐标轴 DOM 可见', initial.scaleDom && initial.compassDom && initial.axesDom)
    await screenshot('01-default-1920')

    // ==================== 2. 设置模态框：新分组、重置、保存自动关闭、冲突保持 ====================
    await openSettings()
    const groups = await evaluateJson(`[...document.querySelectorAll('.ws-nav button')].map(el => el.textContent.trim())`)
    check('设置模态框新增视图与投影 / 动画分组（共 10 组）',
        groups.length === 10 && groups.some(g => g.includes('视图与投影')) && groups.some(g => g.includes('动画')),
        groups.join(' | '))
    await clickSettingsGroup('视图与投影')
    const viewportUi = await evaluate(`document.querySelector('.ws-content')?.innerText || ''`)
    check('视图与投影组包含投影方式/比例尺/指北针/工程坐标轴/地面网格控件',
        ['投影方式', '显示比例尺', '显示指北针', '显示工程坐标轴', '显示地面网格'].every(t => viewportUi.includes(t)),
        viewportUi.replace(/\n/g, ' ').slice(0, 140))
    await screenshot('02-settings-viewport-1920')
    // 界面点“正交”即时写入草稿并预览。
    const clickedOrtho = await evaluate(`(() => {
        const label = [...document.querySelectorAll('.ws-content .el-radio-button')]
            .find(el => (el.textContent || '').trim() === '正交')
        const target = label?.querySelector('.el-radio-button__inner') || label
        if (!target) return false
        target.click(); return true
    })()`)
    await sleep(350)
    const draftAfterOrtho = await evaluateJson(`(() => ({
        draft: __geomine.preferences.get().preferences.viewport.projection,
        applied: __geomine.viewport.info().projection,
    }))()`)
    check('设置模态框点“正交”即时写入草稿并切换投影',
        clickedOrtho && draftAfterOrtho.draft === 'orthographic' && draftAfterOrtho.applied === 'orthographic',
        JSON.stringify(draftAfterOrtho))
    // 切换指北针后点“重置视图偏好”：恢复到默认全开/透视。
    await evaluate(`(() => {
        const row = [...document.querySelectorAll('.ws-content .ws-row')]
            .find(el => (el.textContent || '').includes('显示指北针'))
        const sw = row?.querySelector('.el-switch')
        if (sw) sw.click(); return Boolean(sw)
    })()`)
    await sleep(200)
    const beforeReset = await evaluateJson(`__geomine.preferences.get().preferences.viewport`)
    await clickButtonByText('.ws-content', '重置视图偏好')
    await sleep(300)
    const afterReset = await evaluateJson(`__geomine.preferences.get().preferences.viewport`)
    check('重置视图偏好恢复默认（透视 + 三项叠加开启）',
        beforeReset.compass === false && afterReset.projection === 'perspective'
        && afterReset.scaleBar && afterReset.compass && afterReset.axes,
        JSON.stringify(afterReset))
    // 保存成功自动关闭：切到正交后保存。
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('.ws-content .el-radio-button')]
            .find(el => (el.textContent || '').trim() === '正交')
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
    })()`)
    await sleep(250)
    const revBeforeSave = (await getPrefs(token)).body.data.revision
    await clickButtonByText('.workspace-settings .el-dialog__footer', '保存')
    const closedAfterSave = await poll(`document.querySelector('.workspace-settings') ? 0 : 1`, { timeout: 8000 })
    const savedViewport = (await getPrefs(token)).body.data
    check('设置模态框保存成功后自动关闭并持久化视图分组',
        closedAfterSave === 1 && savedViewport.revision > revBeforeSave
        && savedViewport.preferences.viewport.projection === 'orthographic',
        `revision=${savedViewport.revision} projection=${savedViewport.preferences.viewport.projection}`)

    // 保存失败/冲突：其他窗口先推进 revision，弹窗保持打开并提示错误。
    await openSettings()
    await clickSettingsGroup('视图与投影')
    await evaluate(`(() => {
        const row = [...document.querySelectorAll('.ws-content .ws-row')]
            .find(el => (el.textContent || '').includes('显示指北针'))
        row?.querySelector('.el-switch')?.click()
    })()`)
    await sleep(200)
    const latestPrefs = await getPrefs(token)
    const bumped = await putPrefs(token, latestPrefs.body.data.revision,
        { ...latestPrefs.body.data.preferences, hoverLabel: { enabled: true, content: 'nameType' } }, latestPrefs.etag)
    await clickButtonByText('.workspace-settings .el-dialog__footer', '保存')
    await sleep(500)
    const conflictUi = await evaluateJson(`(() => ({
        open: Boolean(document.querySelector('.workspace-settings')),
        alert: document.querySelector('.workspace-settings .ws-alert')?.innerText || '',
        error: __geomine.preferences.get().error,
        conflict: __geomine.preferences.get().conflict,
    }))()`)
    check('保存失败（revision 冲突）保持弹窗并显示提示',
        bumped.status === 200 && conflictUi.open && conflictUi.conflict
        && /其他窗口|重新加载/.test(conflictUi.alert),
        JSON.stringify({ open: conflictUi.open, conflict: conflictUi.conflict, alert: conflictUi.alert.slice(0, 80) }))
    await clickButtonByText('.workspace-settings .ws-alert', '重新加载')
    await sleep(400)
    await closeSettings()
    // 恢复默认并刷新页面，保证后续基线一致。
    await resetPrefs(token, VERSION_ID)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await waitWorkspace('恢复默认后')

    // ==================== 3. 预设轴向视图 ====================
    await evaluate(`__geomine.preferences.setAnimation({ viewTransition: false })`)
    await sleep(150)
    const baseView = await evaluateJson(`__geomine.getView()`)
    const presetExpect = {
        top: { dir: [0, 1, 0], up: [0, 0, -1] },
        bottom: { dir: [0, -1, 0], up: [0, 0, -1] },
        front: { dir: [0, 0, 1], up: [0, 1, 0] },
        back: { dir: [0, 0, -1], up: [0, 1, 0] },
        left: { dir: [-1, 0, 0], up: [0, 1, 0] },
        right: { dir: [1, 0, 0], up: [0, 1, 0] },
    }
    const presetResults = {}
    for (const [name, expect] of Object.entries(presetExpect)) {
        await evaluate(`__geomine.viewport.preset(${JSON.stringify(name)})`)
        await sleep(160)
        const view = await evaluateJson(`__geomine.getView()`)
        const dir = vecNorm(vecSub(view.position, view.target))
        const up = vecNorm(view.up)
        const dirDot = dir[0] * expect.dir[0] + dir[1] * expect.dir[1] + dir[2] * expect.dir[2]
        const upDot = up[0] * expect.up[0] + up[1] * expect.up[1] + up[2] * expect.up[2]
        presetResults[name] = {
            dirDot, upDot,
            targetDrift: dist(view.target, baseView.target),
            distanceDrift: Math.abs(dist(view.position, view.target) - dist(baseView.position, baseView.target)),
        }
    }
    const presetsOk = Object.entries(presetResults).every(([, r]) =>
        r.dirDot > 0.999 && r.upDot > 0.999 && r.targetDrift < 0.05 && r.distanceDrift < Math.max(1, dist(baseView.position, baseView.target) * 0.01))
    check('六个预设视图方向/up 正确且保留目标点与距离', presetsOk, JSON.stringify(presetResults))
    // 适应模型/重置：包围盒 8 角均落在画布内。
    await evaluate(`__geomine.viewport.fit()`)
    await sleep(250)
    const fitCheck = await evaluateJson(`(() => {
        const info = __geomine.info()
        const box = info.box
        const rect = document.querySelector('canvas.canvas').getBoundingClientRect()
        const xs = [box.min[0], box.max[0]], ys = [box.min[1], box.max[1]], zs = [box.min[2], box.max[2]]
        let inside = 0, total = 0
        for (const x of xs) for (const y of ys) for (const z of zs) {
            const p = __geomine.projectWorld([x, y, z])
            total += 1
            if (p.x >= rect.left - 2 && p.x <= rect.right + 2 && p.y >= rect.top - 2 && p.y <= rect.bottom + 2) inside += 1
        }
        return { inside, total, target: __geomine.getView().target, center: box.center }
    })()`)
    check('重置/适应模型后包围盒 8 角均在视口内且目标指向场景中心',
        fitCheck.inside === fitCheck.total && dist(fitCheck.target, fitCheck.center) < 5,
        JSON.stringify(fitCheck))
    // 可选过渡动画：开启后预设切换中间帧移动、终态到位。
    await evaluate(`__geomine.preferences.setAnimation({ viewTransition: true })`)
    await evaluate(`__geomine.viewport.preset('right')`)
    await sleep(300)
    const startView = await evaluateJson(`__geomine.getView()`)
    await evaluate(`__geomine.viewport.preset('left')`)
    await sleep(120)
    const midView = await evaluateJson(`__geomine.getView()`)
    await sleep(650)
    const endView = await evaluateJson(`__geomine.getView()`)
    const endDir = vecNorm(vecSub(endView.position, endView.target))
    check('预设视图平滑过渡：中间帧移动、终态到达左视',
        dist(midView.position, startView.position) > 1 && dist(midView.position, endView.position) > 1
        && endDir[0] < -0.999,
        JSON.stringify({ midDelta: dist(midView.position, startView.position), endDir }))
    await evaluate(`__geomine.preferences.setAnimation({ viewTransition: false })`)

    // ==================== 4. 正交/透视双向切换 ====================
    await evaluate(`__geomine.viewport.preset('top')`)
    await sleep(180)
    const perspectiveTop = await evaluateJson(`(() => {
        const view = __geomine.getView()
        const t = view.target
        const pts = [t, [t[0] + 100, t[1], t[2]], [t[0], t[1], t[2] - 100], [t[0] + 60, t[1], t[2] - 80]]
        return { view, points: pts, projected: pts.map(p => __geomine.projectWorld(p)) }
    })()`)
    await evaluate(`__geomine.viewport.setProjection('orthographic')`)
    const orthoActivated = await poll(`__geomine.viewport.info().projection === 'orthographic' && __geomine.getView().projection === 'orthographic' ? 1 : 0`, { timeout: 8000 })
    await sleep(250)
    const orthoTop = await evaluateJson(`(() => {
        const view = __geomine.getView()
        const pts = ${JSON.stringify(perspectiveTop.points)}
        return { view, projected: pts.map(p => __geomine.projectWorld(p)) }
    })()`)
    const posSame = dist(perspectiveTop.view.position, orthoTop.view.position) < 0.01
    const targetSame = dist(perspectiveTop.view.target, orthoTop.view.target) < 0.001
    const projDiffs = perspectiveTop.projected.map((p, i) => Math.hypot(p.x - orthoTop.projected[i].x, p.y - orthoTop.projected[i].y))
    check('透视→正交：相机位置/目标不变，目标平面投影连续（<0.5px）',
        orthoActivated === 1 && posSame && targetSame && Math.max(...projDiffs) < 0.5,
        JSON.stringify({ posSame, targetSame, projDiffs }))
    await evaluate(`__geomine.viewport.setProjection('perspective')`)
    await poll(`__gmineSafe() === 'perspective' ? 1 : 0`.replace('__gmineSafe()', `__geomine.viewport.info().projection`), { timeout: 8000 }).catch(() => null)
    await sleep(250)
    const backPerspective = await evaluateJson(`(() => {
        const view = __geomine.getView()
        const pts = ${JSON.stringify(perspectiveTop.points)}
        return { view, projected: pts.map(p => __geomine.projectWorld(p)) }
    })()`)
    const projBack = perspectiveTop.projected.map((p, i) => Math.hypot(p.x - backPerspective.projected[i].x, p.y - backPerspective.projected[i].y))
    check('正交→透视：目标保持且目标平面投影还原（<0.5px）',
        backPerspective.view.projection === 'perspective' && dist(backPerspective.view.target, perspectiveTop.view.target) < 0.001
        && Math.max(...projBack) < 0.5,
        JSON.stringify({ projBack }))

    // 悬停一致：先找一处地层表面命中点，再以该点为画面中心比较透视/正交。
    const hoverAim = await evaluateJson(`(() => {
        const models = __geomine.info().models.filter(m => m.type === 'stratum')
        return models.slice(0, 4).map(m => ({ id: m.id, point: __geomine.projectModel(m.id) })).filter(x => x.point?.visible)
    })()`)
    let surfaceHover = null
    for (const aim of hoverAim) {
        await mouseMove(aim.point.x, aim.point.y)
        await sleep(650)
        const card = await evaluateJson(`__geomine.hover()`)
        if (card?.visible && card.world) { surfaceHover = card; break }
    }
    check('透视模式下悬停可命中地层并返回世界坐标', Boolean(surfaceHover?.world),
        JSON.stringify(surfaceHover && { name: surfaceHover.name, world: surfaceHover.world }))
    let hoverPerspective = null
    let hoverOrtho = null
    if (surfaceHover?.world) {
        const P = surfaceHover.world
        const distance = Math.max(dist(perspectiveTop.view.position, perspectiveTop.view.target), 800)
        const centerPos = [P.x, P.y + distance, P.z]
        await evaluate(`__geomine.setCamera(${JSON.stringify(centerPos)}, ${JSON.stringify([P.x, P.y, P.z])})`)
        await sleep(250)
        const rect = await evaluateJson(`(() => { const r = document.querySelector('canvas.canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height } })()`)
        await mouseMove(rect.x + 4, rect.y + 4); await sleep(260)
        await mouseMove(rect.x, rect.y); await sleep(650)
        hoverPerspective = await evaluateJson(`__geomine.hover()`)
        await evaluate(`__geomine.viewport.setProjection('orthographic')`)
        await sleep(350)
        await mouseMove(rect.x + 4, rect.y + 4); await sleep(260)
        await mouseMove(rect.x, rect.y); await sleep(650)
        hoverOrtho = await evaluateJson(`__geomine.hover()`)
        const hoverDiff = (hoverPerspective?.world && hoverOrtho?.world)
            ? dist([hoverPerspective.world.x, hoverPerspective.world.y, hoverPerspective.world.z],
                [hoverOrtho.world.x, hoverOrtho.world.y, hoverOrtho.world.z]) : Infinity
        const coordDiff = (hoverPerspective?.coordinates && hoverOrtho?.coordinates)
            ? Math.max(
                Math.abs(hoverPerspective.coordinates.x - hoverOrtho.coordinates.x),
                Math.abs(hoverPerspective.coordinates.y - hoverOrtho.coordinates.y),
                Math.abs(hoverPerspective.coordinates.z - hoverOrtho.coordinates.z)) : Infinity
        check('正交与透视悬停结果一致（名称/工程坐标/厚度）',
            Boolean(hoverPerspective?.visible && hoverOrtho?.visible)
            && hoverPerspective.name === hoverOrtho.name && hoverDiff < 0.5 && coordDiff < 0.5
            && Math.abs((hoverPerspective.thickness ?? 0) - (hoverOrtho.thickness ?? 0)) < 0.05,
            JSON.stringify({ name: hoverPerspective?.name, hoverDiff, coordDiff, thickP: hoverPerspective?.thickness, thickO: hoverOrtho?.thickness }))
    }

    // 测距一致：透视量取两点，正交下投影同一端点再点击，工程距离一致。
    await evaluate(`__geomine.viewport.setProjection('perspective')`)
    await sleep(200)
    // 拉近到目标上方，降低像素量化误差（约 3 m/px），便于抽验数值。
    {
        const v = await evaluateJson(`__geomine.getView()`)
        await evaluate(`__geomine.setCamera([${v.target[0]}, ${v.target[1] + 2500}, ${v.target[2]}], ${JSON.stringify(v.target)})`)
        await sleep(220)
    }
    await evaluate(`__geomine.measure.enable(true)`)
    await sleep(300)
    await evaluate(`__geomine.measure.clear()`)
    const rectCenter = await evaluateJson(`(() => { const r = document.querySelector('canvas.canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    let measureP = null
    for (const dx of [80, 120, -80, 160]) {
        await evaluate(`__geomine.measure.clear()`)
        await clickAt(rectCenter.x, rectCenter.y)
        await clickAt(rectCenter.x + dx, rectCenter.y + 20)
        await sleep(350)
        const info = await evaluateJson(`__geomine.measure.info()`)
        if (info.count > 0 && info.last?.start && info.last?.end) { measureP = info.last; break }
    }
    check('透视模式下可完成两点测距', Boolean(measureP),
        JSON.stringify(measureP && { distance: measureP.distance, basis: measureP.basisSource }))
    if (measureP) {
        await evaluate(`__gmineSafe()` .replace('__gmineSafe()', `__geomine.viewport.setProjection('orthographic')`))
        await sleep(350)
        await evaluate(`__geomine.measure.clear()`)
        const sScreen = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.projectWorld([${measureP.start.x}, ${measureP.start.y}, ${measureP.start.z}])`))
        const eScreen = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.projectWorld([${measureP.end.x}, ${measureP.end.y}, ${measureP.end.z}])`))
        await clickAt(sScreen.x, sScreen.y)
        await clickAt(eScreen.x, eScreen.y)
        await sleep(400)
        const orthoMeasure = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.measure.info()`))
        const distanceDiff = orthoMeasure.last ? Math.abs(orthoMeasure.last.distance - measureP.distance) : Infinity
        check('正交与透视测距工程距离一致（抽验两点）',
            orthoMeasure.count > 0 && distanceDiff < 4,
            JSON.stringify({ persp: measureP.distance, ortho: orthoMeasure.last?.distance, distanceDiff }))
    }
    await evaluate(`__geomine.measure.enable(false)`)
    await sleep(250)

    // 正交下剖面填充面正常工作。
    await evaluate(`__geomine.section.enable(true)`)
    const sectionOrtho = await poll(`(() => {
        const info = __gmineSafe()
        return info.enabled && info.built && info.built.objectCount >= 1 && info.built.triangleCount > 0 ? JSON.stringify({
            objectCount: info.built.objectCount, ringCount: info.built.ringCount,
            triangleCount: info.built.triangleCount, a: info.line.a, b: info.line.b,
        }) : 0
    })()`.replace('__gmineSafe()', `__geomine.section.info()`), { timeout: 40000 })
    check('正交投影下剖面填充面正常构建', Boolean(sectionOrtho), String(sectionOrtho))

    // 正交下三轴剖切与封口正常。
    await evaluate(`__geomine.section.enable(false)`)
    await sleep(500)
    await evaluate(`__geomine.enableClip({ axis: 'x', position: 0, keepLower: false })`)
    await poll(`__geomine.handles.clipTool ? 1 : 0`, { timeout: 8000 })
    const clipMid = await evaluateJson(`(() => { const r = __geomine.handles.clipTool.getRange(); return (r.min + r.max) / 2 })()`)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.handles.store.setClipHeight(${clipMid})`))
    const capOrtho = await poll(`(() => { const info = __gmineSafe(); return info && info.triangleCount > 0 ? JSON.stringify(info) : 0 })()`.replace('__gmineSafe()', `__geomine.axialCap.info()`), { timeout: 25000 })
    check('正交投影下三轴剖切封口正常生成', Boolean(capOrtho), String(capOrtho))
    await evaluate(`__geomine.disableClip()`)
    await sleep(500)

    // 正交下三维标签与沉陷着色正常工作（沉陷留到下一节详细验收）。
    await evaluate(`__geomine.preferences.setLabels({ enabled: true, showStratum: true, maxCount: 5, distanceM: 100000 })`)
    await sleep(700)
    const orthoLabels = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.labels().count`))
    check('正交投影下三维标签正常投影', orthoLabels > 0 && orthoLabels <= 5, `count=${orthoLabels}`)
    await evaluate(`__geomine.preferences.setLabels({ enabled: false })`)

    // ==================== 5. 比例尺 / 指北针 / 工程坐标轴 ====================
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.preset('top')`))
    await sleep(250)
    await evaluate(`__geomine.preferences.setViewport({ scaleBar: true, compass: true, axes: true })`)
    await sleep(300)
    const scaleOrtho = await evaluateJson(`(() => {
        const hud = __gmineSafe()
        const cam = __geomine.handles.cameraManager.camera
        const rect = document.querySelector('canvas.canvas').getBoundingClientRect()
        return {
            scale: hud.scale, compass: hud.compass, axes: hud.axes,
            cam: { top: cam.top, bottom: cam.bottom, zoom: cam.zoom, ortho: Boolean(cam.isOrthographicCamera) },
            height: rect.height, width: rect.width,
        }
    })()`.replace('__gmineSafe()', `__geomine.viewport.info().hud`))
    const expectedMpp = (scaleOrtho.cam.top - scaleOrtho.cam.bottom) / scaleOrtho.cam.zoom / scaleOrtho.height
    const mppErr = Math.abs(scaleOrtho.scale.metersPerPixel - expectedMpp) / expectedMpp
    const barConsistency = Math.abs(scaleOrtho.scale.barPx - scaleOrtho.scale.barMeters / scaleOrtho.scale.metersPerPixel)
    const nicePow = Math.pow(10, Math.floor(Math.log10(scaleOrtho.scale.barMeters)))
    const niceRatio = scaleOrtho.scale.barMeters / nicePow
    check('正交比例尺 m/px 精确等于视锥高度/像素高',
        scaleOrtho.cam.ortho && mppErr < 1e-4 && barConsistency < 0.25,
        JSON.stringify({ mppErr, barConsistency, scale: scaleOrtho.scale }))
    check('比例尺取 1/2/5×10^n 工程米标注', [1, 2, 5].some(n => Math.abs(niceRatio - n) < 1e-6)
        && /^\d+(\.\d+)? m$/.test(scaleOrtho.scale.label), scaleOrtho.scale.label)
    // 两点工程距离与比例尺一致：目标点 + 东向 barMeters。
    const twoPointData = await evaluateJson(`(() => {
        const view = __geomine.getView()
        const bar = __gemReplace()
        const t = view.target
        const p = [t[0] + bar.barMeters, t[1], t[2]]
        const a = __geomine.projectWorld(t)
        const b = __geomine.projectWorld(p)
        return { bar, a, b, pixelDelta: Math.hypot(b.x - a.x, b.y - a.y) }
    })()`.replace('__gemReplace()', `__geomine.viewport.scaleBar()`))
    check('比例尺与两点工程距离一致（正交，误差 < 1px）',
        Math.abs(twoPointData.pixelDelta - twoPointData.bar.barPx) < 1.0,
        JSON.stringify({ pixelDelta: twoPointData.pixelDelta, barPx: twoPointData.bar.barPx, barMeters: twoPointData.bar.barMeters }))
    // 缩放后实时更新：正交 zoom×2 → m/px 减半。
    await evaluate(`(() => {
        const cam = __geomine.handles.cameraManager.camera
        cam.zoom = 2
        cam.updateProjectionMatrix()
    })()`)
    await sleep(350)
    const scaleZoomed = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.scaleBar()`))
    const zoomRatio = scaleZoomed.metersPerPixel / scaleOrtho.scale.metersPerPixel
    check('比例尺随相机缩放实时更新（正交 zoom×2 → m/px 减半）',
        Math.abs(zoomRatio - 0.5) < 1e-3 && scaleZoomed.barMeters > 0,
        JSON.stringify({ zoomRatio, before: scaleOrtho.scale.metersPerPixel, after: scaleZoomed.metersPerPixel }))
    await evaluate(`(() => {
        const cam = __geomine.handles.cameraManager.camera
        cam.zoom = 1
        cam.updateProjectionMatrix()
    })()`)
    await sleep(250)

    // 指北针与工程 Y 一致：与工程北向在屏幕上的投影角度比对。
    const compassCheck = await evaluateJson(`(() => {
        const compass = __gmineSafe()
        const view = __geomine.getView()
        const t = view.target
        const north = [t[0], t[1], t[2] - 100]
        const a = __geomine.projectWorld(t)
        const b = __geomine.projectWorld(north)
        const expected = Math.atan2(b.x - a.x, -(b.y - a.y)) * 180 / Math.PI
        return { compass, expected, dom: Boolean(document.querySelector('[data-testid="compass"]')), label: document.querySelector('[data-testid="compass-label"]')?.textContent || '' }
    })()`.replace('__gmineSafe()', `__geomine.viewport.compass()`))
    check('指北针与工程 Y（北向）屏幕投影一致且标注 N',
        compassCheck.dom && angleDiff(compassCheck.compass.angleDeg, compassCheck.expected) < 1.5
        && angleDiff(compassCheck.compass.angleDeg, 0) < 1,
        JSON.stringify(compassCheck))
    // 旋转视角后指北针仍与工程 Y 一致。
    await evaluate(`__geomine.setView({ azimuth: 35, elevation: 50, distanceFactor: 1.2 })`)
    await sleep(450)
    const compassRotated = await evaluateJson(`(() => {
        const compass = __gmineSafe()
        const t = __geomine.getView().target
        const a = __geomine.projectWorld(t)
        const b = __geomine.projectWorld([t[0], t[1], t[2] - 100])
        return { compass, expected: Math.atan2(b.x - a.x, -(b.y - a.y)) * 180 / Math.PI }
    })()`.replace('__gmineSafe()', `__geomine.viewport.compass()`))
    check('旋转视角后指北针仍随工程北向更新',
        angleDiff(compassRotated.compass.angleDeg, compassRotated.expected) < 2.5,
        JSON.stringify(compassRotated))

    // 工程坐标轴映射：标签/映射说明/屏幕方向与工程坐标读数。
    const axesCheck = await evaluateJson(`(() => {
        const axes = __gmineSafe()
        const dom = document.querySelector('[data-testid="engineering-axes"]')
        const target = __geomine.getView().target
        const origin = __geomine.info().origin
        const scale = __geomine.info().verticalScale
        const expected = { x: origin.x + target[0], y: origin.y - target[2], z: origin.z + target[1] / scale }
        return {
            axes, text: dom?.innerText || '',
            expected,
        }
    })()`.replace('__gmineSafe()', `__geomine.viewport.axes()`))
    const coordOk = axesCheck.axes.coords
        && Math.abs(axesCheck.axes.coords.x - axesCheck.expected.x) < 0.01
        && Math.abs(axesCheck.axes.coords.y - axesCheck.expected.y) < 0.01
        && Math.abs(axesCheck.axes.coords.z - axesCheck.expected.z) < 0.01
    check('工程坐标轴标签/读数与 Three X/−Z/Y 映射一致',
        axesCheck.text.includes('X 东') && axesCheck.text.includes('Y 北') && axesCheck.text.includes('Z 高程')
        && axesCheck.text.includes('工程 X → Three X') && axesCheck.text.includes('工程 Y → Three −Z')
        && coordOk,
        JSON.stringify({ coords: axesCheck.axes.coords, expected: axesCheck.expected }))
    // 顶视下工程 X 指向屏幕右、工程 Y 指向屏幕上；前视下 Z 朝上。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.preset('top')`)); await sleep(220)
    const axesTop = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.axes().items`))
    const xItem = axesTop.find(i => i.key === 'X'); const yItem = axesTop.find(i => i.key === 'Y')
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.preset('front')`)); await sleep(220)
    const axesFront = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.axes().items`))
    const zFront = axesFront.find(i => i.key === 'Z'); const yFront = axesFront.find(i => i.key === 'Y')
    check('工程轴屏幕方向：顶视 X 右/Y 上，前视 Z 上/Y 沿视线',
        xItem.x > 0.95 && Math.abs(xItem.y) < 0.1 && yItem.y > 0.95 && Math.abs(yItem.x) < 0.1
        && zFront.y > 0.95 && Math.abs(zFront.x) < 0.1 && Math.hypot(yFront.x, yFront.y) < 0.15,
        JSON.stringify({ top: { xItem, yItem }, front: { zFront, yFront } }))
    // 开关即时生效。
    await evaluate(`__geomine.preferences.setViewport({ scaleBar: false, compass: false, axes: false })`)
    await sleep(350)
    const overlayOff = await evaluateJson(`(() => ({
        scale: Boolean(document.querySelector('[data-testid="scale-bar"]')),
        compass: Boolean(document.querySelector('[data-testid="compass"]')),
        axes: Boolean(document.querySelector('[data-testid="engineering-axes"]')),
    }))()`)
    await evaluate(`__geomine.preferences.setViewport({ scaleBar: true, compass: true, axes: true })`)
    await sleep(350)
    const overlayOn = await evaluateJson(`(() => ({
        scale: Boolean(document.querySelector('[data-testid="scale-bar"]')),
        compass: Boolean(document.querySelector('[data-testid="compass"]')),
        axes: Boolean(document.querySelector('[data-testid="engineering-axes"]')),
    }))()`)
    check('比例尺/指北针/坐标轴开关即时生效',
        !overlayOff.scale && !overlayOff.compass && !overlayOff.axes
        && overlayOn.scale && overlayOn.compass && overlayOn.axes,
        JSON.stringify({ overlayOff, overlayOn }))
    // 地面网格开关即时生效（在持久化节的设置模态框内验证）。
    await screenshot('03-ortho-front-1920')

    // ==================== 6. 沉陷阶段动画（0/3/6/12 月） ====================
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.preset('top')`)); await sleep(200)
    await evaluate(`__geomine.settlement.enable(true)`)
    const settlementOn = await poll(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info().enabled && __geomine.settlement.info().boundLayers === 8 ? 1 : 0`), { timeout: 120000 })
    const settlementBase = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
    check('正交投影下沉陷场成功绑定 8 层', settlementOn === 1 && settlementBase.stages.length === 4,
        JSON.stringify({ bound: settlementBase.boundLayers, stages: settlementBase.stages.map(s => s.months) }))
    await evaluate(`__geomine.preferences.setAnimation({ speed: 1 })`)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.set({ stage: 0 })`))
    await sleep(150)
    const clickedPlay = await evaluate(`(() => { const b = document.querySelector('[data-testid="settlement-play-toggle"]'); if (!b) return false; b.click(); return true })()`)
    await sleep(150)
    const playingInfo = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
    // 收集阶段切换序列（每 100ms 轮询，直到看到 0→3→6→12 完整顺序）。
    const observed = []
    const deadline = Date.now() + 7000
    while (Date.now() < deadline) {
        const info = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
        const months = info.stageMonths
        if (observed[observed.length - 1] !== months) observed.push(months)
        if (observed.includes(0) && observed.includes(3) && observed.includes(6) && observed.includes(12)
            && observed.indexOf(0) < observed.indexOf(3) && observed.indexOf(3) < observed.indexOf(6)
            && observed.indexOf(6) < observed.indexOf(12)) break
        await sleep(100)
    }
    const legendText = await evaluate(`document.querySelector('[data-testid="settlement-legend"]')?.innerText || ''`)
    const l0 = observed.indexOf(0), l3 = observed.indexOf(3), l6 = observed.indexOf(6), l12 = observed.indexOf(12)
    check('沉陷阶段动画按 0/3/6/12 月顺序播放',
        clickedPlay && playingInfo.playing === true
        && l0 >= 0 && l0 < l3 && l3 < l6 && l6 < l12,
        JSON.stringify(observed))
    check('画面显示当前阶段与“模拟数据 · 非实测”',
        legendText.includes('模拟数据 · 非实测') && legendText.includes('当前阶段')
        && (legendText.includes('播放') || legendText.includes('暂停')) && legendText.includes('×'),
        legendText.replace(/\n/g, ' ').slice(0, 150))
    await screenshot('04-settlement-play-1920')
    // 暂停：超过一个间隔阶段不再变化。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(false)`))
    await sleep(250)
    const pausedStage = (await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))).stageIndex
    await sleep(1250)
    const pausedAfter = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
    check('阶段动画可暂停（1.25s 内阶段不变）',
        pausedAfter.playing === false && pausedAfter.stageIndex === pausedStage,
        `${pausedStage} → ${pausedAfter.stageIndex}`)
    // 调速：4× 约 238ms 一阶段（500ms 内前进），0.5× 约 1900ms 一阶段（600ms 内不动）。
    await evaluate(`__geomine.preferences.setAnimation({ speed: 4 })`)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.set({ stage: 0 })`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(true)`))
    await sleep(550)
    const fast = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(false)`))
    await evaluate(`__geomine.preferences.setAnimation({ speed: 0.5 })`)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.set({ stage: 0 })`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(true)`))
    await sleep(650)
    const slow = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(false)`))
    check('阶段动画速度生效（4× 已推进 / 0.5× 保持）',
        fast.stageIndex !== 0 && slow.stageIndex === 0 && fast.speed === 4 && slow.speed === 0.5,
        JSON.stringify({ fast: { stage: fast.stageIndex, speed: fast.speed }, slow: { stage: slow.stageIndex, speed: slow.speed } }))
    // 关闭沉陷即停止并释放。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.set({ stage: 0 })`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.play(true)`))
    await sleep(300)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.enable(false)`))
    const offInfo = await poll(`(() => { const i = __g(); return !i.enabled && !i.playing ? 1 : 0 })()`.replace('__g()', `__geomine.settlement.info()`), { timeout: 15000 })
    await sleep(300)
    const legendGone = await evaluate(`document.querySelector('[data-testid="settlement-legend"]') ? 0 : 1`)
    const stageOff = (await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))).stageIndex
    await sleep(1200)
    const stageOffAfter = (await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.settlement.info()`))).stageIndex
    check('关闭沉陷后阶段动画停止、图例移除且不再推进',
        offInfo === 1 && legendGone === 1 && stageOffAfter === stageOff,
        JSON.stringify({ offInfo, legendGone, stageOff, stageOffAfter }))
    await evaluate(`__geomine.preferences.setAnimation({ speed: 1 })`)

    // ==================== 7. 剖面 / 三轴剖切扫掠动画 ====================
    await evaluate(`__geomine.handles.analysisToolStore.enable('clip')`)
    const clipSweepReady = await poll(`(() => { const s = __gmineSafe(); return s.target === 'clip' && s.step > 0 ? JSON.stringify(s) : 0 })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`), { timeout: 15000 })
    const clipSweepInit = clipSweepReady ? JSON.parse(clipSweepReady) : null
    check('开启三轴剖切后自动初始化扫掠参数（目标/起止/步长）',
        Boolean(clipSweepInit) && clipSweepInit.start <= clipSweepInit.end && clipSweepInit.step > 0,
        clipSweepReady ? clipSweepReady : '')
    const clipPanelText = await evaluate(`document.querySelector('.clip-panel')?.innerText || document.querySelector('.ws-content')?.innerText || ''`)
    check('剖切面板包含扫掠动画控件', await evaluate(`Boolean(document.querySelector('[data-testid="clip-sweep-play"]') && document.querySelector('[data-testid="clip-sweep-reset"]'))`))
    const clipCapBefore = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.axialCap.info()`))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.playSweep()`))
    const clipMoved = await poll(`(() => {
        const s = __gmineSafe()
        const h = __geomine.handles.store.toolState.clipHeight
        return (s.steps >= 2 && Math.abs(s.current - ${JSON.stringify(clipSweepInit?.current ?? 0)}) > 1e-6 && Math.abs(h - s.current) < 1e-6) ? JSON.stringify(s) : 0
    })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`), { timeout: 8000 })
    const clipSweepMoving = clipMoved ? JSON.parse(clipMoved) : null
    check('三轴剖切扫掠连续推进且裁剪位置跟随（节流）',
        Boolean(clipSweepMoving) && clipSweepMoving.steps >= 2,
        clipMoved ? `steps=${clipSweepMoving.steps} current=${clipSweepMoving.current}` : '')
    const frameHook = JSON.parse(await evaluate(`(async () => JSON.stringify({
        frame: __geomine.animation.captureFrame(),
        exportInfo: await __geomine.animation.exportFrames({ dryRun: true }),
    }))()`))
    check('帧导出接口：单帧钩子可用，P6 批量导出能力就绪',
        typeof frameHook.frame === 'string' && frameHook.frame.startsWith('data:image/png')
        && frameHook.exportInfo.supported === true
        && Array.isArray(frameHook.exportInfo.modes)
        && frameHook.exportInfo.modes.includes('settlement') && frameHook.exportInfo.modes.includes('sweep'),
        JSON.stringify({ frameLen: frameHook.frame?.length ?? 0, exportInfo: frameHook.exportInfo }))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.pauseSweep()`))
    await sleep(200)
    const clipPaused = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.sweep()`))
    await sleep(500)
    const clipPausedAfter = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.sweep()`))
    check('扫掠可暂停（暂停后位置不变）',
        clipPaused.playing === false && Math.abs(clipPausedAfter.current - clipPaused.current) < 1e-9,
        `${clipPaused.current} → ${clipPausedAfter.current}`)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.resetSweep()`))
    await poll(`(() => { const s = __g(); const h = __geomine.handles.store.toolState.clipHeight; return Math.abs(s.current - s.resetValue) < 1e-6 && Math.abs(h - s.resetValue) < 1e-6 ? 1 : 0 })()`.replace('__g()', `__geomine.animation.sweep()`), { timeout: 5000 })
    const clipReset = await evaluateJson(`(() => ({ sweep: __gmineSafe(), height: __geomine.handles.store.toolState.clipHeight }))()`.replace('__gmineSafe()', `__geomine.animation.sweep()`))
    check('三轴剖切扫掠可复位到起始位置',
        Math.abs(clipReset.sweep.current - clipReset.sweep.resetValue) < 1e-6
        && Math.abs(clipReset.height - clipReset.sweep.resetValue) < 1e-6,
        JSON.stringify({ current: clipReset.sweep.current, reset: clipReset.sweep.resetValue, height: clipReset.height }))
    await screenshot('05-clip-sweep-1920')
    // 关闭轴切工具：无扫掠残留。
    await evaluate(`__geomine.disableClip()`)
    const clipClosed = await poll(`(() => { const s = __g(); return s.target === null && !s.playing && !__geomine.handles.store.toolState.clipEnabled ? 1 : 0 })()`.replace('__g()', `__geomine.animation.sweep()`), { timeout: 8000 })
    check('关闭轴切工具后扫掠状态清空且不残留', clipClosed === 1)

    // 剖面扫掠：开启勘探线剖面 → 初始化参数 → 播放/暂停/复位 → 关闭恢复原线。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.handles.analysisToolStore.enable('section')`))
    const sectionSweepReady = await poll(`(() => { const s = __gmineSafe(); return s.target === 'section' && s.step > 0 && __gmineSafe2().built ? JSON.stringify(s) : 0 })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`).replace('__gmineSafe2()', `__geomine.section.info()`), { timeout: 60000 })
    const sectionSweepInit = sectionSweepReady ? JSON.parse(sectionSweepReady) : null
    const sectionLineBefore = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.section.info().line`))
    check('开启剖面工具后自动初始化垂直扫掠范围并保留原始剖面线',
        Boolean(sectionSweepInit) && sectionSweepInit.originalA && sectionSweepInit.originalB
        && Math.abs(sectionSweepInit.originalA.x - sectionLineBefore.a.x) < 1e-6,
        sectionSweepReady ? sectionSweepReady : '')
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.setSweep({ start: -800, end: 800, step: 400 })`))
    const sectionIssuedBefore = (await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.section.requestInfo()`))).issued
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.playSweep()`))
    const sectionMoved = await poll(`(() => {
        const s = __gmineSafe()
        const line = __gmineSafe2().line
        const moved = Math.hypot(line.a.x - ${sectionLineBefore.a.x}, line.a.y - ${sectionLineBefore.a.y}) > 1
        return s.steps >= 2 && moved ? JSON.stringify({ sweep: s, line, requestInfo: __gmineSafe3() }) : 0
    })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`).replace('__gmineSafe2()', `__geomine.section.info()`).replace('__gmineSafe3()', `__geomine.section.requestInfo()`), { timeout: 12000 })
    const sectionSweepMoving = sectionMoved ? JSON.parse(sectionMoved) : null
    await sleep(900)
    const sectionAfterRequests = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.section.requestInfo()`))
    check('剖面扫掠连续平移剖面线并节流刷新请求',
        Boolean(sectionSweepMoving) && sectionSweepMoving.sweep.steps >= 2
        && sectionAfterRequests.issued > sectionIssuedBefore
        && sectionAfterRequests.applied > 0,
        JSON.stringify({ steps: sectionSweepMoving?.sweep.steps, issuedBefore: sectionIssuedBefore, issuedAfter: sectionAfterRequests.issued, applied: sectionAfterRequests.applied }))
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.pauseSweep()`))
    await sleep(200)
    const sectionPaused = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.sweep()`))
    const sectionLinePaused = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.section.info().line`))
    await sleep(650)
    const sectionLinePausedAfter = await evaluateJson(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.section.info().line`))
    check('剖面扫掠可暂停（线端点不再移动）',
        sectionPaused.playing === false
        && Math.abs(sectionLinePaused.a.x - sectionLinePausedAfter.a.x) < 1e-9
        && Math.abs(sectionLinePaused.b.y - sectionLinePausedAfter.b.y) < 1e-9)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.resetSweep()`))
    const sectionReset = await poll(`(() => {
        const line = __gmineSafe2().line
        const s = __gmineSafe()
        return Math.hypot(line.a.x - ${sectionLineBefore.a.x}, line.a.y - ${sectionLineBefore.a.y}) < 1e-6
            && Math.hypot(line.b.x - ${sectionLineBefore.b.x}, line.b.y - ${sectionLineBefore.b.y}) < 1e-6
            && Math.abs(s.current) < 1e-9 ? 1 : 0
    })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`).replace('__gmineSafe2()', `__geomine.section.info()`), { timeout: 8000 })
    check('剖面扫掠可复位到原始 A—B 剖面线', sectionReset === 1)
    await screenshot('06-section-sweep-1920')
    // 再次扫掠后直接关闭工具：应自动恢复原始剖面线并清空扫掠状态（无残留）。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.animation.playSweep()`))
    await poll(`(() => __gmineSafe().steps >= 1 ? 1 : 0)()`.replace('__gmineSafe()', `__geomine.animation.sweep()`), { timeout: 6000 })
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.handles.analysisToolStore.disable('section')`))
    const sectionClosed = await poll(`(() => {
        const s = __gmineSafe()
        const line = __gmineSafe2().line
        return s.target === null && !s.playing
            && Math.hypot(line.a.x - ${sectionLineBefore.a.x}, line.a.y - ${sectionLineBefore.a.y}) < 1e-6
            && Math.hypot(line.b.x - ${sectionLineBefore.b.x}, line.b.y - ${sectionLineBefore.b.y}) < 1e-6 ? 1 : 0
    })()`.replace('__gmineSafe()', `__geomine.animation.sweep()`).replace('__gmineSafe2()', `__geomine.section.info()`), { timeout: 8000 })
    check('关闭剖面工具后扫掠停止并恢复原始剖面线（无残留）', sectionClosed === 1)

    // ==================== 8. 偏好持久化：设置界面保存 / 刷新 / 切版本恢复 / 非法值 ====================
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.viewport.setProjection('perspective')`))
    await sleep(200)
    await openSettings()
    await clickSettingsGroup('视图与投影')
    // 切回正交并关闭地面网格（验证网格开关接到统一设置）。
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('.ws-content .el-radio-button')]
            .find(el => (el.textContent || '').trim() === '正交')
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
    })()`)
    await sleep(200)
    await evaluate(`(() => {
        const row = [...document.querySelectorAll('.ws-content .ws-row')]
            .find(el => (el.textContent || '').includes('显示地面网格'))
        row?.querySelector('.el-switch')?.click()
    })()`)
    await sleep(200)
    const gridDraft = await evaluateJson(`(() => ({ grid: __geomine.preferences.get().preferences.grid.enabled, visible: __geomine.handles.sceneManager.isGridVisible() }))()`)
    check('设置模态框地面网格开关即时生效', gridDraft.grid === false && gridDraft.visible === false, JSON.stringify(gridDraft))
    // 动画组：点击加速按钮把速度从 1 调到 2.5（+6 × 0.25）。
    await clickSettingsGroup('动画')
    const animUi = await evaluate(`document.querySelector('.ws-content')?.innerText || ''`)
    check('动画组包含动画速度与预设视图动画控件',
        animUi.includes('动画速度') && animUi.includes('预设视图动画'), animUi.replace(/\n/g, ' ').slice(0, 120))
    await screenshot('07-settings-animation-1920')
    for (let i = 0; i < 6; i += 1) {
        await evaluate(`(() => {
            const btn = document.querySelector('.ws-content .el-input-number__increase')
            if (!btn) return false
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
            return true
        })()`)
        await sleep(160)
    }
    const speedDraft = await evaluateJson(`__geomine.preferences.get().preferences.animation`)
    check('设置模态框动画速度步进更新草稿（2.50×）',
        Math.abs(speedDraft.speed - 2.5) < 1e-6, JSON.stringify(speedDraft))
    const revBeforeFinalSave = (await getPrefs(token)).body.data.revision
    await clickButtonByText('.workspace-settings .el-dialog__footer', '保存')
    const finalClosed = await poll(`document.querySelector('.workspace-settings') ? 0 : 1`, { timeout: 8000 })
    const finalSaved = await getPrefs(token)
    check('视图/动画偏好保存到 Java（revision/ETag 推进且分组完整）',
        finalClosed === 1 && finalSaved.body.data.revision > revBeforeFinalSave
        && finalSaved.etag === `"${finalSaved.body.data.revision}"`
        && finalSaved.body.data.preferences.viewport.projection === 'orthographic'
        && finalSaved.body.data.preferences.viewport.scaleBar === true
        && finalSaved.body.data.preferences.viewport.compass === true
        && finalSaved.body.data.preferences.viewport.axes === true
        && finalSaved.body.data.preferences.grid.enabled === false
        && Math.abs(finalSaved.body.data.preferences.animation.speed - 2.5) < 1e-6,
        JSON.stringify({ revision: finalSaved.body.data.revision, viewport: finalSaved.body.data.preferences.viewport, animation: finalSaved.body.data.preferences.animation }))
    // 非法值：Java 400 拒绝且不推进 revision。
    const beforeInvalid = await getPrefs(token)
    const invalidProjection = await putPrefs(token, beforeInvalid.body.data.revision,
        { ...beforeInvalid.body.data.preferences, viewport: { projection: 'isometric', scaleBar: true, compass: true, axes: true } }, beforeInvalid.etag)
    const invalidSpeed = await putPrefs(token, beforeInvalid.body.data.revision,
        { ...beforeInvalid.body.data.preferences, animation: { speed: 9, viewTransition: true } }, beforeInvalid.etag)
    const afterInvalid = await getPrefs(token)
    check('非法投影/动画速度由 Java 400 拒绝且 revision 不变',
        invalidProjection.status === 400 && invalidSpeed.status === 400
        && afterInvalid.body.data.revision === beforeInvalid.body.data.revision,
        JSON.stringify({ invalidProjection: invalidProjection.status, invalidSpeed: invalidSpeed.status }))

    // 刷新恢复：投影/叠加开关/网格/动画速度都恢复。
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await waitWorkspace('刷新后')
    const restored = await evaluateJson(`(() => ({
        viewport: __geomine.viewport.info(),
        prefs: __geomine.preferences.get().preferences,
        gridVisible: __geomine.handles.sceneManager.isGridVisible(),
        scaleDom: Boolean(document.querySelector('[data-testid="scale-bar"]')),
        compassDom: Boolean(document.querySelector('[data-testid="compass"]')),
        axesDom: Boolean(document.querySelector('[data-testid="engineering-axes"]')),
    }))()`)
    check('刷新后按账号+版本恢复投影/叠加/动画设置',
        restored.viewport.projection === 'orthographic'
        && restored.prefs.viewport.projection === 'orthographic'
        && restored.prefs.viewport.scaleBar && restored.prefs.viewport.compass && restored.prefs.viewport.axes
        && restored.prefs.grid.enabled === false && restored.gridVisible === false
        && Math.abs(restored.prefs.animation.speed - 2.5) < 1e-6
        && restored.scaleDom && restored.compassDom && restored.axesDom,
        JSON.stringify({ projection: restored.viewport.projection, grid: restored.gridVisible, speed: restored.prefs.animation.speed }))
    await screenshot('08-restored-ortho-1920')

    // 切版本恢复：version 8 使用默认透视，切回 version 7 恢复正交 + 2.5×。
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.setVersion('${OTHER_VERSION_ID}')`))
    const switchedOther = await poll(`(() => {
        const c = __gmineSafe(); const prefs = __gmineSafe2()
        return c.versionId === ${JSON.stringify(OTHER_VERSION_ID)} && prefs.saved?.viewport?.projection === 'perspective'
            && __gmineSafe3() === 'perspective' ? 1 : 0
    })()`.replace('__gmineSafe()', `__geomine.context()`).replace('__gmineSafe2()', `__geomine.preferences.get()`).replace('__gmineSafe3()', `__geomine.viewport.info().projection`), { timeout: 60000 })
    await sleep(1500)
    await evaluate(`__gmineSafe()`.replace('__gmineSafe()', `__geomine.setVersion('${VERSION_ID}')`))
    const switchedBack = await poll(`(() => {
        const c = __gmineSafe(); const prefs = __gmineSafe2()
        return c.versionId === ${JSON.stringify(VERSION_ID)}
            && prefs.saved?.viewport?.projection === 'orthographic'
            && Math.abs((prefs.saved?.animation?.speed ?? 0) - 2.5) < 1e-6
            && __gmineSafe3() === 'orthographic'
            && __geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0
    })()`.replace('__gmineSafe()', `__geomine.context()`).replace('__gmineSafe2()', `__geomine.preferences.get()`).replace('__gmineSafe3()', `__geomine.viewport.info().projection`), { timeout: 120000 })
    if (switchedOther !== 1 || switchedBack !== 1) {
        try {
            const debug = await evaluateJson(`(() => ({
                ctx: __geomine.context(),
                prefs: __geomine.preferences.get().saved,
                proj: __geomine.viewport.info().projection,
                models: __geomine.info().models.filter(m => m.type === 'stratum').length,
                error: __geomine.preferences.get().error,
            }))()`)
            console.log('[DEBUG switch]', JSON.stringify(debug))
        } catch (err) { console.log('[DEBUG switch failed]', String(err)) }
    }
    check('切换版本后各自恢复对应偏好（v8 透视 / v7 正交 + 2.5×）',
        switchedOther === 1 && switchedBack === 1,
        JSON.stringify({ switchedOther, switchedBack }))

    // ==================== 9. 1280×800 布局与截图 ====================
    await setViewport(1280, 800)
    await sleep(800)
    const layout = await evaluateJson(`(() => {
        const rect = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }
        const canvas = rect('canvas.canvas')
        const scale = rect('[data-testid="scale-bar"]')
        const compass = rect('[data-testid="compass"]')
        const axes = rect('[data-testid="engineering-axes"]')
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            canvas, scale, compass, axes,
            scaleDom: Boolean(scale), compassDom: Boolean(compass), axesDom: Boolean(axes),
        }
    })()`)
    const inside = (r, c) => r && c && r.left >= c.left - 1 && r.right <= c.right + 1 && r.top >= c.top - 1 && r.bottom <= c.bottom + 1
    check('1280×800 无横向溢出且比例尺/指北针/工程轴都在视口内',
        !layout.overflowX && layout.scaleDom && layout.compassDom && layout.axesDom
        && inside(layout.scale, layout.canvas) && inside(layout.compass, layout.canvas) && inside(layout.axes, layout.canvas),
        JSON.stringify(layout))
    await screenshot('09-restored-1280')
    await setViewport(1920, 1080)
    await sleep(400)

    // 清理：恢复默认个人配置（两个版本都恢复），避免影响其它回归。
    const resetMain = await resetPrefs(token, VERSION_ID)
    const resetOther = await resetPrefs(token, OTHER_VERSION_ID)
    check('验收结束恢复默认个人配置（v7/v8）', resetMain.status === 200 && resetOther.status === 200)

    // ==================== 汇总 ====================
    const passed = checks.filter(item => item.ok).length
    const summary = {
        generatedAt: new Date().toISOString(),
        base: BASE, java: JAVA, projectId: PROJECT_ID, versionId: VERSION_ID, otherVersionId: OTHER_VERSION_ID,
        viewport: '1920x1080 / 1280x800',
        passed, total: checks.length, failed: checks.filter(item => !item.ok).map(item => item.name),
        checks,
    }
    writeFileSync(path.join(OUT_DIR, 'p5d-evidence.json'), JSON.stringify(summary, null, 2))
    console.log(`\nP5-3b: ${passed}/${checks.length} checks passed`)
    process.exitCode = passed === checks.length ? 0 : 1
} catch (error) {
    console.error('[FATAL]', error)
    writeFileSync(path.join(OUT_DIR, 'p5d-evidence.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), error: String(error), checks,
    }, null, 2))
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
