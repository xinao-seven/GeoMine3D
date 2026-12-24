/**
 * W6 真实联调 E2E：前端（java 模式）↔ Java 后端（W6-01 书签 CRUD）。
 *
 * 与 F3 自动化脚本的区别：
 * - 不注入 provider。剖面分析与书签都直接打到 18080 的 Java 后端（经 Vite /java-api 代理）；
 * - 书签保存/恢复走真实 UI（填写名称、点击“保存”、点击书签条目“恢复”），
 *   而不是只调用 store 方法；
 * - 拖拽端点后保存的是拖动后的任意线，重开项目时由 Java 按书签端点重新分析并恢复。
 *
 * 前置：
 *   - Java 后端 18080（project 7 / version 7 READY，EDITOR 账号可登录）；
 *   - 前端 java 模式 5174：npm run dev:java -- --port 5174 --strictPort；
 *   - GeoMine3D/.env.java.local 配置 VITE_JAVA_PROJECT_ID/VERSION_ID 与 EDITOR 凭据。
 *
 * 运行：node tools/verify-w6-e2e.mjs
 * 产物：docs/java-backend/captures/w6-*.png 与 w6-browser-evidence.json
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9344
const BASE = process.env.W6_BASE || 'http://localhost:5174'
const PROJECT = process.env.W6_PROJECT || '7'
// U02 起书签本地旁路按“项目@版本”隔离；这里与前端 bookmarkStorageScope 保持一致
const VERSION = process.env.W6_VERSION || '7'
const PAGE = `${BASE}/workspace/${PROJECT}`
const JAVA_API = process.env.W6_JAVA_API || 'http://127.0.0.1:18080/api/v1'
// 本机联调测试账号（运行时可被 W6_* 环境变量覆盖）；不是生产凭据。
const EDITOR = {
    username: process.env.W6_EDITOR_USERNAME || 'editor-e2e',
    password: process.env.W6_EDITOR_PASSWORD || 'Editor@12345',
}
const VIEWER = {
    username: process.env.W6_VIEWER_USERNAME || 'viewer-e2e',
    password: process.env.W6_VIEWER_PASSWORD || 'Viewer@12345',
}
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'java-backend', 'captures')
const BOOKMARK_NAME = `W6 E2E 书签 ${new Date().toISOString().slice(0, 19)}`

const failures = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
    return ok
}

// ---------------- 服务端直连（同一 EDITOR 账号，独立于浏览器） ----------------
async function apiLogin({ username, password }) {
    const response = await fetch(`${JAVA_API}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    })
    const body = await response.json()
    return { status: response.status, token: body?.data?.accessToken, body }
}

async function apiCall(token, method, pathname, body) {
    const response = await fetch(`${JAVA_API}${pathname}`, {
        method,
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { /* keep text */ }
    return {
        status: response.status,
        traceId: response.headers.get('X-Trace-Id'),
        json,
        text,
    }
}

// ---------------- CDP ----------------
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1600,1000', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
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
const evaluateAwaitJson = async (expression) =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 20000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value !== null && value !== undefined && value !== 0 && value !== false) return value
        } catch {
            // 页面导航/重载期间执行上下文会短暂销毁，继续轮询即可
        }
        await sleep(interval)
    }
    return null
}

async function waitBridge() {
    const ok = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('远程控制桥就绪', ok === 1)
}

async function saveCanvasCapture(name) {
    const dataUrl = await evaluate(`__geomine.capture({ background: '#0b0f0c', pixelRatio: 1.5 })`)
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
        check(`截图 ${name}`, false, 'capture 未返回 PNG dataURL')
        return
    }
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'))
    check(`截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

/** 把书签面板滚入视野（底部停靠面板内部滚动），截图才能同时展示书签与自动恢复提示 */
async function revealBookmarkPanel() {
    await evaluate(`(() => {
        const panel = document.querySelector('.bookmark-panel')
        if (!panel) return false
        panel.scrollIntoView({ block: 'center' })
        return true
    })()`)
    await sleep(400)
}

async function mouseClick(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

/** 用真实输入事件填写书签名称；再点击面板“保存”按钮 */
async function saveBookmarkViaUi(name) {
    const typed = await evaluate(`(() => {
        const input = document.querySelector('.bookmark-panel .el-input__inner')
        if (!input) return 'no-input'
        input.focus()
        input.value = ${JSON.stringify(name)}
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return input.value
    })()`)
    check('书签面板名称输入可用', typed === name, String(typed))
    const clicked = await evaluate(`(() => {
        const btn = document.querySelector('.bookmark-panel .bm-save-btn')
        if (!btn) return 'no-button'
        btn.click()
        return 'clicked'
    })()`)
    check('点击书签“保存”按钮', clicked === 'clicked', String(clicked))
    return poll(`(() => {
        const b = __geomine.bookmarks.info()
        return b.lastSavedId && !b.saving ? JSON.stringify(b) : 0
    })()`, { timeout: 20000 })
}

/** 点击书签列表中指定 id 的“恢复”按钮 */
async function restoreBookmarkViaUi(id) {
    const clicked = await evaluate(`(() => {
        const items = [...document.querySelectorAll('.bookmark-panel .bm-list li')]
        for (const item of items) {
            const main = item.querySelector('.bm-main')
            if (!main) continue
            if (main.getAttribute('title') === '恢复 ' + ${JSON.stringify(BOOKMARK_NAME)}) {
                main.click()
                return 'clicked'
            }
        }
        return items.length ? 'not-found' : 'empty'
    })()`)
    check('点击书签列表“恢复”', clicked === 'clicked', String(clicked))
    return poll(`(() => {
        const b = __geomine.bookmarks.info()
        return b.lastRestoredId === ${JSON.stringify(id)} ? JSON.stringify(b) : 0
    })()`, { timeout: 25000 })
}

// ---------------- 网络取证 ----------------
const netRecords = []
let netId = 0
function redactPostData(url, postData) {
    if (!postData) return null
    if (url.includes('/auth/login')) {
        try {
            const parsed = JSON.parse(postData)
            return JSON.stringify({ ...parsed, password: '***' })
        } catch {
            return '<redacted>'
        }
    }
    return postData
}

function handleNetworkEvent(message) {
    const { method, params } = message
    if (method === 'Network.requestWillBeSent') {
        const url = params.request?.url || ''
        if (!url.includes('/java-api/')) return
        netRecords.push({
            id: ++netId,
            requestId: params.requestId,
            method: params.request.method,
            url,
            postData: redactPostData(url, params.request.postData),
            status: null,
            ts: Date.now(),
            responseBody: null,
        })
    } else if (method === 'Network.responseReceived') {
        const record = netRecords.find(item => item.requestId === params.requestId)
        if (record) {
            record.status = params.response.status
            record.mimeType = params.response.mimeType
            record.traceId = (params.response.headers?.['X-Trace-Id'] || params.response.headers?.['x-trace-id']) ?? null
        }
    } else if (method === 'Network.loadingFinished') {
        // 书签列表/创建/读取的响应体留档（截断到 20 KB，避免证据 JSON 过大）
        const record = netRecords.find(item => item.requestId === params.requestId)
        if (record && /\/section-bookmarks/.test(record.url)) {
            send('Network.getResponseBody', { requestId: params.requestId }).then(result => {
                if (result?.body) record.responseBody = result.body.slice(0, 20000)
            }).catch(() => { /* ignore */ })
        }
    }
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
    await sleep(1500)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const tab = tabs.find(t => t.type === 'page')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
        } else if (message.method) {
            handleNetworkEvent(message)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.navigate', { url: PAGE })
    await waitBridge()
    // 从干净状态开始：清掉上一轮的书签指针与本地旁路
    await evaluate('localStorage.clear()')
    await send('Page.reload')
    await sleep(1200)
    await waitBridge()

    // ---------- 1) 工程上下文与 Java 数据源 ----------
    const boot = await poll(`(() => {
        const i = __geomine.section.info()
        const b = __geomine.bookmarks.info()
        if (!i.source || !b.mode) return 0
        return JSON.stringify({ section: i, bookmarks: b })
    })()`, { timeout: 20000 })
    check('工作区初始化（剖面 + 书签 store）', Boolean(boot), boot ? '' : '超时')
    if (!boot) throw new Error('工作区未初始化')
    const bootState = JSON.parse(boot)
    check('数据源 = java（project 7 / version 7）',
        bootState.section.source?.source === 'java' &&
        String(bootState.section.source?.projectId) === PROJECT &&
        String(bootState.section.source?.versionId) === '7',
        JSON.stringify(bootState.section.source))
    check('书签存储 = Java W6 接口（非本机 localStorage）',
        bootState.bookmarks.mode === 'java', `${bootState.bookmarks.mode} / ${bootState.bookmarks.storage}`)

    // 打开「剖面填充」页签，露出书签面板
    const dockOpened = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.dock-tabs button')]
            .find(b => (b.textContent || '').includes('剖面填充'))
        if (!btn) return false
        btn.click()
        return true
    })()`)
    check('打开「剖面填充」二维页签', dockOpened === true)
    await sleep(1200)

    // ---------- 2) 加载 B—B′ 剖面（真实 Java 分析接口） ----------
    await evaluate('__geomine.section.enable(true)')
    const initial = await poll(`(() => {
        const i = __geomine.section.info()
        if (!(i.enabled && i.built && i.built.objectCount === 8)) return 0
        return JSON.stringify(i)
    })()`, { timeout: 45000 })
    check('B—B′ 剖面由 Java 接口加载（8 对象 / 27 环）', Boolean(initial),
        initial ? `objectCount=${JSON.parse(initial).built.objectCount} ringCount=${JSON.parse(initial).built.ringCount}` : '超时')
    if (!initial) throw new Error('剖面填充构建失败')
    const initialInfo = JSON.parse(initial)
    check('响应 modelVersionId = 7', String(initialInfo.modelVersionId) === '7', String(initialInfo.modelVersionId))
    check('响应算法版本为 Java 冻结实现',
        String(initialInfo.algorithmVersion || '').includes('frozen-python-section'),
        String(initialInfo.algorithmVersion))
    check('B—B′ 长度 12800 m', Math.abs((initialInfo.lengthM ?? 0) - 12800) < 0.01, String(initialInfo.lengthM))

    // ---------- 3) 拖拽端点 B（真实鼠标事件 → Java 任意线分析） ----------
    // 先把相机转到 B—B′ 剖面正对方向（B—B′ 为东西向，法向朝南北 → 方位角 90°），
    // 这样拖动像素与世界距离的比例稳定，截图也能看到完整剖面。
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 18, distanceFactor: 0.9 })`)
    await evaluate('__geomine.section.setLineEditing(true)')
    const lineReady = await poll(`(() => {
        const l = __geomine.section.line()
        return (l && l.active && l.handleCount === 2) ? JSON.stringify(l) : 0
    })()`, { timeout: 15000 })
    check('剖面线管理器与 A/B 手柄就绪', Boolean(lineReady), lineReady ? 'handleCount=2' : '超时')
    if (!lineReady) throw new Error('剖面线未激活')
    const lineBefore = JSON.parse(lineReady)

    const endpoint = JSON.parse(await evaluate(`JSON.stringify(__geomine.section.endpointScreen('B'))`))
    check('端点 B 屏幕坐标可投影', Boolean(endpoint) &&
        endpoint.x > 0 && endpoint.x < 1600 && endpoint.y > 60 && endpoint.y < 1000,
        endpoint ? `${endpoint.x.toFixed(0)}, ${endpoint.y.toFixed(0)}` : 'null')
    if (!endpoint) throw new Error('端点不可见，无法拖拽')

    const dragDx = -60
    const dragDy = 25
    await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: endpoint.x, y: endpoint.y, button: 'none', buttons: 0,
    })
    await send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: endpoint.x, y: endpoint.y, button: 'left', buttons: 1, clickCount: 1,
    })
    for (let step = 1; step <= 6; step += 1) {
        await send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: endpoint.x + (dragDx * step) / 6,
            y: endpoint.y + (dragDy * step) / 6,
            button: 'left',
            buttons: 1,
        })
        await sleep(110)
    }
    await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: endpoint.x + dragDx, y: endpoint.y + dragDy,
        button: 'left', buttons: 0, clickCount: 1,
    })

    const beforeApplied = initialInfo.requestInfo?.applied ?? 0
    const afterDragJson = await poll(`(() => {
        const i = __geomine.section.info()
        if (!i.line || i.loading) return 0
        const lineLength = Math.hypot(i.line.b.x - i.line.a.x, i.line.b.y - i.line.a.y)
        if (Math.abs((i.lengthM ?? 0) - lineLength) > 0.01) return 0
        if (i.requestInfo.applied <= ${beforeApplied}) return 0
        return JSON.stringify(i)
    })()`, { timeout: 30000 })
    check('拖动后最终 Java 响应已应用（结果长度 = 当前线长度）', Boolean(afterDragJson), afterDragJson ? '' : '超时')
    if (!afterDragJson) throw new Error('拖动联动超时')
    const afterDrag = JSON.parse(afterDragJson)
    const moved = Math.hypot(afterDrag.line.b.x - lineBefore.b.x, afterDrag.line.b.y - lineBefore.b.y)
    check('端点 B 已随拖动改变（> 1 m）', moved > 1, `位移 ${moved.toFixed(2)} m`)
    check('拖拽期间请求被取消 / 无过期丢弃',
        afterDrag.requestInfo.aborted >= 1 && afterDrag.requestInfo.dropped === 0,
        JSON.stringify(afterDrag.requestInfo))
    check('最终响应端点 = 松手端点',
        Math.abs(afterDrag.a.x - afterDrag.line.a.x) < 1e-6 &&
        Math.abs(afterDrag.b.x - afterDrag.line.b.x) < 1e-6 &&
        Math.abs(afterDrag.b.y - afterDrag.line.b.y) < 1e-6,
        `respB=${afterDrag.b.x.toFixed(3)},${afterDrag.b.y.toFixed(3)}`)
    check('拖动后仍为 8 对象（任意线由 Java 重算；环数随线变化属正常）',
        afterDrag.built?.objectCount === 8 && (afterDrag.built?.ringCount ?? 0) > 0,
        `objectCount=${afterDrag.built?.objectCount} ringCount=${afterDrag.built?.ringCount}`)

    // ---------- 4) 调整视图状态并保存书签（真实 UI） ----------
    await evaluate(`__geomine.section.setRetainedSide('RIGHT')`)
    await evaluate('__geomine.setVerticalScale(40)')
    await sleep(300)
    const lineAtSave = await evaluateJson('__geomine.section.line()')
    // 相机正对拖动后的剖面平面：面法向 = (Δy, 0, Δx)，方位角 = atan2(Δx, Δy)
    const faceAzimuth = Math.atan2(lineAtSave.b.x - lineAtSave.a.x, lineAtSave.b.y - lineAtSave.a.y) * 180 / Math.PI
    await evaluate(`__geomine.setView({ azimuth: ${faceAzimuth.toFixed(3)}, elevation: 14, distanceFactor: 0.62 })`)
    await evaluate(`__geomine.section.setVisible('L01', false)`)
    await evaluate(`__geomine.section.setOpacity('L02', 0.4)`)
    await evaluate(`__geomine.setLayerVisible('borehole', false)`)
    await evaluate('__geomine.setShowEdges(true)')
    await sleep(350)
    const savedView = await evaluateJson('__geomine.getView()')

    await sleep(600) // 越过拖动后的 click 抑制窗口
    const savedInfoJson = await saveBookmarkViaUi(BOOKMARK_NAME)
    check('UI 保存书签成功（Java 201）', Boolean(savedInfoJson), savedInfoJson ? '' : '超时')
    if (!savedInfoJson) throw new Error('书签保存失败')
    const savedInfo = JSON.parse(savedInfoJson)
    const savedId = savedInfo.lastSavedId
    const browserList = await evaluateAwaitJson('__geomine.bookmarks.list()')
    const saved = browserList.find(item => item.id === savedId)
    check('书签列表包含新记录', Boolean(saved), `id=${savedId} count=${browserList.length}`)
    if (!saved) throw new Error('书签列表缺少新记录')

    check('书签端点 = 保存时剖面线端点（拖动后的任意线，非 B—B′）',
        Math.abs(saved.a.x - lineAtSave.a.x) < 1e-6 && Math.abs(saved.a.y - lineAtSave.a.y) < 1e-6 &&
        Math.abs(saved.b.x - lineAtSave.b.x) < 1e-6 && Math.abs(saved.b.y - lineAtSave.b.y) < 1e-6,
        `A=(${saved.a.x.toFixed(3)},${saved.a.y.toFixed(3)}) B=(${saved.b.x.toFixed(3)},${saved.b.y.toFixed(3)})`)
    check('书签 modelVersionId = 7', String(saved.modelVersionId) === '7', String(saved.modelVersionId))
    check('书签保留侧 = RIGHT', saved.retainedSide === 'RIGHT', String(saved.retainedSide))
    check('书签倍率 = 40', Math.abs(saved.displayZScale - 40) < 1e-9, String(saved.displayZScale))
    check('书签相机为工程坐标', saved.camera?.positionM?.x > 1_000_000 && saved.camera?.positionM?.z > 0,
        JSON.stringify(saved.camera?.positionM))
    check('书签图层状态：L01 隐藏 / L02 0.4',
        saved.layerStates?.find(item => item.objectCode === 'L01')?.visible === false &&
        Math.abs((saved.layerStates?.find(item => item.objectCode === 'L02')?.opacity ?? 0) - 0.4) < 1e-9,
        `states=${saved.layerStates?.length}`)
    check('书签 ownerId = EDITOR 账户（id 3）', String(saved.ownerId) === '3', String(saved.ownerId))

    const sidecar = await evaluateJson(`(() => {
        // U02：Java 模式键名带版本（7@7），首版只有项目（7）；两者都读，优先版本作用域
        const viewKeys = ['geomine.section-bookmark-view.v1.${PROJECT}@${VERSION}',
            'geomine.section-bookmark-view.v1.${PROJECT}']
        let view = null
        for (const key of viewKeys) {
            const raw = localStorage.getItem(key)
            const map = raw ? JSON.parse(raw) : {}
            if (map[${JSON.stringify(savedId)}]) { view = map[${JSON.stringify(savedId)}]; break }
        }
        const lastKeys = ['geomine.last-section-bookmark.v1.${PROJECT}@${VERSION}',
            'geomine.last-section-bookmark.v1.${PROJECT}']
        let last = null
        for (const key of lastKeys) {
            const value = localStorage.getItem(key)
            if (value) { last = value; break }
        }
        return { view, last }
    })()`)
    check('viewState 旁路保存了场景图层开关',
        sidecar.view?.layerVisible?.borehole === false && sidecar.view?.showEdges === true,
        JSON.stringify(sidecar.view))
    check('“最后视图”指针 = 新书签', sidecar.last === savedId, String(sidecar.last))

    // 服务端核验：同一 EDITOR 账号独立 curl 列表
    const editorLogin = await apiLogin(EDITOR)
    check('服务端 EDITOR 登录 200', editorLogin.status === 200 && Boolean(editorLogin.token), `HTTP ${editorLogin.status}`)
    const serverList = await apiCall(editorLogin.token, 'GET', `/projects/${PROJECT}/section-bookmarks`)
    const serverRecord = serverList.json?.data?.find(item => item.id === savedId)
    check('服务端书签列表包含该记录（真实落库）', Boolean(serverRecord),
        `HTTP ${serverList.status} total=${serverList.json?.meta?.total}`)
    if (serverRecord) {
        check('服务端记录字段与浏览器一致（端点/保留侧/倍率/版本）',
            String(serverRecord.modelVersionId) === '7' &&
            serverRecord.retainedSide === 'RIGHT' &&
            Math.abs(serverRecord.displayZScale - 40) < 1e-9 &&
            Math.abs(serverRecord.a.x - saved.a.x) < 1e-9 &&
            Math.abs(serverRecord.b.y - saved.b.y) < 1e-9,
            `id=${serverRecord.id} modelVersionId=${serverRecord.modelVersionId}`)
    }
    writeFileSync(path.join(OUT_DIR, 'w6-bookmark-list-editor.json'), JSON.stringify(serverList.json, null, 2))

    await saveCanvasCapture('w6-bookmark-saved-3d')
    await revealBookmarkPanel()
    await savePageShot('w6-bookmark-saved-page')

    // ---------- 5) 恢复书签（UI 点击） ----------
    await evaluate(`__geomine.section.setRetainedSide('LEFT')`)
    await evaluate('__geomine.setVerticalScale(20)')
    await evaluate(`__geomine.section.setVisible('L01', true)`)
    await evaluate(`__geomine.section.setOpacity('L02', 1)`)
    await evaluate(`__geomine.setLayerVisible('borehole', true)`)
    await evaluate('__geomine.setShowEdges(false)')
    await evaluate(`__geomine.setView({ azimuth: 20, elevation: 60, distanceFactor: 1.6 })`)
    await sleep(350)

    const restoredInfoJson = await restoreBookmarkViaUi(savedId)
    check('UI 恢复书签成功', Boolean(restoredInfoJson), restoredInfoJson ? '' : '超时')
    const restoreStateJson = await poll(`(() => {
        const i = __geomine.section.info()
        if (!i.built || i.loading) return 0
        return JSON.stringify({
            section: i,
            verticalScale: __geomine.info().verticalScale,
            view: __geomine.getView(),
            layers: __geomine.handles.store.layerVisible,
            showEdges: __geomine.handles.store.showEdges,
            pinned: i.pinnedModelVersionId,
        })
    })()`, { timeout: 30000 })
    check('恢复后剖面会话可读', Boolean(restoreStateJson), restoreStateJson ? '' : '超时')
    if (restoreStateJson) {
        const state = JSON.parse(restoreStateJson)
        check('恢复端点 = 书签端点',
            Math.abs(state.section.line.a.x - saved.a.x) < 1e-6 &&
            Math.abs(state.section.line.b.x - saved.b.x) < 1e-6 &&
            Math.abs(state.section.line.b.y - saved.b.y) < 1e-6,
            `B=(${state.section.line.b.x.toFixed(3)},${state.section.line.b.y.toFixed(3)})`)
        check('恢复保留侧 = RIGHT', state.section.line.retainedSide === 'RIGHT', String(state.section.line.retainedSide))
        check('恢复倍率 = 40', Math.abs(state.verticalScale - 40) < 1e-9, String(state.verticalScale))
        check('恢复图层状态：L01 隐藏 / L02 0.4',
            state.section.objectStates.L01?.visible === false &&
            Math.abs((state.section.objectStates.L02?.opacity ?? 0) - 0.4) < 1e-9,
            JSON.stringify(state.section.objectStates.L01))
        check('恢复场景图层：钻孔隐藏 / 边缘线开启',
            state.layers?.borehole === false && state.showEdges === true,
            `borehole=${state.layers?.borehole} edges=${state.showEdges}`)
        check('恢复时固定到书签版本 7', String(state.pinned) === '7', String(state.pinned))
        check('恢复后填充面 8 对象', state.section.built?.objectCount === 8,
            `objectCount=${state.section.built?.objectCount}`)
        const cameraDiff = Math.max(
            ...state.view.position.map((value, index) => Math.abs(value - savedView.position[index])),
            ...state.view.target.map((value, index) => Math.abs(value - savedView.target[index])),
        )
        check('恢复相机位姿 = 保存时位姿', cameraDiff < 0.1, `maxDiff=${cameraDiff.toExponential(2)}`)
    }
    await saveCanvasCapture('w6-bookmark-restored-3d')
    await revealBookmarkPanel()
    await savePageShot('w6-bookmark-restored-page')

    // ---------- 6) 重开项目：整页重载后自动恢复 ----------
    await send('Page.reload')
    await sleep(1200)
    await waitBridge()
    // 重开后默认回到“场景概览”，切回剖面页签以便截图同时展示书签面板与自动恢复提示
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.dock-tabs button')]
            .find(b => (b.textContent || '').includes('剖面填充'))
        if (btn) btn.click()
        return Boolean(btn)
    })()`)
    await sleep(600)
    const autoJson = await poll(`(() => {
        const b = __geomine.bookmarks.info()
        const i = __geomine.section.info()
        if (b.autoRestoredId !== ${JSON.stringify(savedId)} || !i.built || i.loading) return 0
        return JSON.stringify({
            bookmark: b,
            section: i,
            verticalScale: __geomine.info().verticalScale,
            view: __geomine.getView(),
            layers: __geomine.handles.store.layerVisible,
            showEdges: __geomine.handles.store.showEdges,
        })
    })()`, { timeout: 45000 })
    check('重开项目自动恢复上次书签', Boolean(autoJson), autoJson ? '' : '超时')
    if (autoJson) {
        const auto = JSON.parse(autoJson)
        check('自动恢复：端点 = 书签端点（拖动后的任意线）',
            Math.abs(auto.section.line.a.x - saved.a.x) < 1e-6 &&
            Math.abs(auto.section.line.b.x - saved.b.x) < 1e-6,
            `B=(${auto.section.line.b.x.toFixed(3)},${auto.section.line.b.y.toFixed(3)})`)
        check('自动恢复：保留侧 RIGHT / 倍率 40',
            auto.section.line.retainedSide === 'RIGHT' && Math.abs(auto.verticalScale - 40) < 1e-9,
            `${auto.section.line.retainedSide} / ${auto.verticalScale}`)
        check('自动恢复：图层状态 L01 隐藏 / L02 0.4',
            auto.section.objectStates.L01?.visible === false &&
            Math.abs((auto.section.objectStates.L02?.opacity ?? 0) - 0.4) < 1e-9)
        check('自动恢复：钻孔隐藏 / 边缘线开启',
            auto.layers?.borehole === false && auto.showEdges === true,
            `borehole=${auto.layers?.borehole} edges=${auto.showEdges}`)
        check('自动恢复：8 对象填充面已重建', auto.section.built?.objectCount === 8,
            `objectCount=${auto.section.built?.objectCount}`)
        const autoCameraDiff = Math.max(
            ...auto.view.position.map((value, index) => Math.abs(value - savedView.position[index])),
            ...auto.view.target.map((value, index) => Math.abs(value - savedView.target[index])),
        )
        check('自动恢复：相机位姿 = 保存时位姿', autoCameraDiff < 0.1,
            `maxDiff=${autoCameraDiff.toExponential(2)}`)
    }
    await saveCanvasCapture('w6-bookmark-auto-restore-3d')
    await revealBookmarkPanel()
    await savePageShot('w6-bookmark-auto-restore-page')

    // ---------- 7) 跨用户隔离 + VIEWER 403（服务端，独立账号） ----------
    const viewerLogin = await apiLogin(VIEWER)
    check('服务端 VIEWER 登录成功', viewerLogin.status === 200 && Boolean(viewerLogin.token),
        `HTTP ${viewerLogin.status}`)
    const viewerList = await apiCall(viewerLogin.token, 'GET', `/projects/${PROJECT}/section-bookmarks`)
    check('VIEWER 列表不包含 EDITOR 书签（跨用户隔离）',
        viewerList.status === 200 &&
        !(viewerList.json?.data ?? []).some(item => item.id === savedId),
        `HTTP ${viewerList.status} count=${viewerList.json?.data?.length}`)
    const viewerGet = await apiCall(viewerLogin.token, 'GET', `/projects/${PROJECT}/section-bookmarks/${savedId}`)
    check('VIEWER 读取他人书签返回 404（不泄露存在性）', viewerGet.status === 404,
        `HTTP ${viewerGet.status} ${viewerGet.json?.code ?? ''}`)
    const viewerCreate = await apiCall(viewerLogin.token, 'POST', `/projects/${PROJECT}/section-bookmarks`, {
        modelVersionId: '7',
        name: 'W6 VIEWER 越权写入',
        a: { x: 37421672.485, y: 4300144.085 },
        b: { x: 37434472.485, y: 4300144.085 },
        corridorHalfWidthM: 300,
        retainedSide: 'LEFT',
        displayZScale: 20,
        camera: {
            positionM: { x: 37428072.485, y: 4300144.085, z: 1500 },
            targetM: { x: 37428072.485, y: 4300144.085, z: 1400 },
            up: { x: 0, y: 0, z: 1 },
            zoom: 1,
        },
        layerStates: [],
    })
    check('VIEWER 新建书签返回 403 FORBIDDEN', viewerCreate.status === 403,
        `HTTP ${viewerCreate.status} ${viewerCreate.json?.code ?? ''}`)

    // 第二个 EDITOR：列表隔离 + 他人书签 404 + 不能改他人书签
    const editor2Login = await apiLogin({
        username: process.env.W6_EDITOR2_USERNAME || 'editor2-e2e',
        password: process.env.W6_EDITOR2_PASSWORD || 'Editor@12345',
    })
    check('服务端第二 EDITOR 登录成功', editor2Login.status === 200 && Boolean(editor2Login.token),
        `HTTP ${editor2Login.status}`)
    if (editor2Login.token) {
        const editor2List = await apiCall(editor2Login.token, 'GET', `/projects/${PROJECT}/section-bookmarks`)
        check('第二 EDITOR 列表不包含他人书签（跨用户隔离）',
            editor2List.status === 200 && (editor2List.json?.data ?? []).length === 0,
            `HTTP ${editor2List.status} count=${editor2List.json?.data?.length}`)
        const editor2Get = await apiCall(editor2Login.token, 'GET', `/projects/${PROJECT}/section-bookmarks/${savedId}`)
        check('第二 EDITOR 读取他人书签返回 404', editor2Get.status === 404,
            `HTTP ${editor2Get.status} ${editor2Get.json?.code ?? ''}`)
        const editor2Put = await apiCall(editor2Login.token, 'PUT', `/projects/${PROJECT}/section-bookmarks/${savedId}`, {
            modelVersionId: '7',
            name: 'W6 越权修改',
            a: { x: 37421672.485, y: 4300144.085 },
            b: { x: 37434472.485, y: 4300144.085 },
            corridorHalfWidthM: 300,
            retainedSide: 'LEFT',
            displayZScale: 20,
            camera: {
                positionM: { x: 37428072.485, y: 4300144.085, z: 1500 },
                targetM: { x: 37428072.485, y: 4300144.085, z: 1400 },
                up: { x: 0, y: 0, z: 1 },
                zoom: 1,
            },
            layerStates: [],
        })
        check('第二 EDITOR 修改他人书签返回 404', editor2Put.status === 404,
            `HTTP ${editor2Put.status} ${editor2Put.json?.code ?? ''}`)
    }

    // ADMIN 审计视角可读全部（含 EDITOR 的书签）
    const adminLogin = await apiLogin({
        username: process.env.W6_ADMIN_USERNAME || 'admin',
        password: process.env.W6_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD,
    })
    if (adminLogin.token) {
        const adminList = await apiCall(adminLogin.token, 'GET', `/projects/${PROJECT}/section-bookmarks`)
        check('ADMIN 审计列表包含 EDITOR 书签',
            adminList.status === 200 && (adminList.json?.data ?? []).some(item => item.id === savedId),
            `HTTP ${adminList.status} count=${adminList.json?.data?.length}`)
    }

    // ---------- 8) 证据落盘 ----------
    const evidence = {
        generatedAt: new Date().toISOString(),
        page: PAGE,
        project: PROJECT,
        bookmark: { id: savedId, name: BOOKMARK_NAME, saved, serverRecord },
        viewAtSave: savedView,
        lineAtSave,
        diagnostics: {
            initialSection: {
                modelVersionId: initialInfo.modelVersionId,
                algorithmVersion: initialInfo.algorithmVersion,
                lengthM: initialInfo.lengthM,
                objectCount: initialInfo.objectCount,
                ringCount: initialInfo.ringCount,
            },
            afterDrag: {
                line: afterDrag.line,
                lengthM: afterDrag.lengthM,
                objectCount: afterDrag.objectCount,
                ringCount: afterDrag.ringCount,
                requestInfo: afterDrag.requestInfo,
            },
            restoreState: restoreStateJson ? JSON.parse(restoreStateJson) : null,
            autoRestoreState: autoJson ? JSON.parse(autoJson) : null,
        },
        assertions: { failures },
        network: netRecords.map(record => ({
            id: record.id,
            method: record.method,
            url: record.url,
            status: record.status,
            postData: record.postData,
            responseBody: record.responseBody,
        })),
        serverChecks: {
            editorList: serverList.json,
            viewerListStatus: viewerList.status,
            viewerGetStatus: viewerGet.status,
            viewerCreateStatus: viewerCreate.status,
            viewerCreateBody: viewerCreate.json,
        },
    }
    writeFileSync(path.join(OUT_DIR, 'w6-browser-evidence.json'), JSON.stringify(evidence, null, 2))
    check('证据 JSON 已写入', true, 'docs/java-backend/captures/w6-browser-evidence.json')
} catch (err) {
    failures.push(`脚本异常: ${err.message}`)
    console.error('ERROR:', err.message)
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}

console.log('')
if (failures.length) {
    console.log(`验证失败 ${failures.length} 项: ${failures.join(' | ')}`)
    process.exitCode = 1
} else {
    console.log('全部验证通过。')
}
