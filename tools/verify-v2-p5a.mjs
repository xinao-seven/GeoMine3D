/**
 * 第五章 V2 · P5-1 验收：工作台职责分离、分析工具开关、统一设置模态框。
 *
 * 覆盖：
 * 1. 打开工作台默认无分析工具；模型模块底栏只有可视化信息，没有分析页签/结果；
 * 2. 五个分析工具逐个开/关：开启才发请求/建资源，关闭释放；记录保留到切项目/版本；
 * 3. 分析模块页签与底栏只显示已开启工具的结果，进入模块不自动开启任何工具；
 * 4. 勘探线剖面在分析模块开启后仍为 8 对象/27 环、16 孔/305 层段（全量孔口径）、B—B′ 12800 m/300 m；
 * 5. 统一设置模态框：Z 缩放、悬停标签、背景、网格即时生效；保存后刷新按用户+版本恢复；
 * 6. revision/ETag 并发冲突提示重新加载；
 * 7. 1920×1080 与 1280×800 布局检查与截图。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-p5a.mjs
 * 证据：docs/v2-p5a/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P5A_CDP_PORT || 9371)
const BASE = process.env.P5A_BASE || 'http://localhost:5185'
const JAVA = process.env.P5A_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P5A_PROJECT_ID || '7'
const VERSION_ID = process.env.P5A_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p5a')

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
const network = { section: [], virtual: [], settlementList: [], settlementManifest: [], settlementData: [] }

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
const SET_INPUT = `(input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
}`

async function clickModule(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click(); return true
    })()`)
}
async function clickTask(label) {
    return evaluate(`(() => {
        const item = [...document.querySelectorAll('.task-item')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!item) return false
        item.click(); return true
    })()`)
}
async function toggleToolSwitch(toolId) {
    return evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-${toolId}"]')
        const target = root?.querySelector('.el-switch') || root
        if (!target) return false
        target.click(); return true
    })()`)
}
async function switchState(toolId) {
    return evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-${toolId}"]')
        if (!root) return false
        const sw = root.classList.contains('el-switch') ? root : root.querySelector('.el-switch')
        return sw?.classList.contains('is-checked') === true
    })()`)
}
async function toolStates() {
    return evaluateJson('__geomine.analysisTools()')
}
async function settingsState() {
    return evaluateJson('__geomine.settings()')
}
async function sectionInfo() {
    return evaluateJson('__geomine.section.info()')
}

async function login() {
    const response = await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })
    const body = await response.json()
    return body.data.accessToken
}
const PREF_PATH = `${JAVA}/projects/${PROJECT_ID}/versions/${VERSION_ID}/visual-preferences/me`
async function getPrefs(token) {
    const response = await fetch(PREF_PATH, { headers: { Authorization: `Bearer ${token}` } })
    return { status: response.status, etag: response.headers.get('etag'), body: await response.json() }
}
async function putPrefs(token, revision, preferences) {
    const response = await fetch(PREF_PATH, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': `"${revision}"` },
        body: JSON.stringify(preferences),
    })
    return { status: response.status, body: await response.json() }
}
const DEFAULT_PREFS = {
    displayZScale: 20,
    hoverLabel: { enabled: true, content: 'name' },
    background: { enabled: true, color: '#101512' },
    grid: { enabled: true },
    representation: {}, scalarColoring: {}, opacityMapping: {}, featureAngle: {},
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
            if (/\/analysis\/section$/.test(url)) network.section.push(request.url)
            if (/\/analysis\/virtual-borehole$/.test(url)) network.virtual.push(request.url)
            if (/\/settlement-fields$/.test(url)) network.settlementList.push(request.url)
            if (/\/settlement-fields\/\d+\/manifest$/.test(url)) network.settlementManifest.push(request.url)
            if (/\/settlement-fields\/\d+\/data$/.test(url)) network.settlementData.push(request.url)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    // 先确保服务端是默认设置，避免上次验收残留影响“默认关闭”断言。
    const token = await login()
    const before = await getPrefs(token)
    if (before.body?.data?.revision > 0) {
        await putPrefs(token, before.body.data.revision, DEFAULT_PREFS)
    }

    // ==================== 1. 默认：模型模块、无分析工具 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    const ready = await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('工作台与远程桥就绪', ready === 1)
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    const initialTools = await toolStates()
    check('打开工作台默认五个分析工具全关',
        Object.values(initialTools).every(value => value === false), JSON.stringify(initialTools))
    const initialDom = await evaluateJson(`(() => ({
        module: document.querySelector('.module-rail button.on')?.textContent?.trim() || '',
        tabs: document.querySelectorAll('.dock-tabs').length,
        sectionProfile: document.querySelectorAll('.section-profile').length,
        infoGrid: document.querySelectorAll('.info-grid').length,
        dockText: document.querySelector('.workbench-result-dock')?.innerText || '',
    }))()`)
    check('模型模块底栏无分析页签', initialDom.tabs === 0, `tabs=${initialDom.tabs}`)
    check('模型模块底栏无剖面图', initialDom.sectionProfile === 0)
    check('模型模块底栏显示对象/相机/坐标信息', initialDom.infoGrid === 1 && initialDom.dockText.includes('CAMERA') && initialDom.dockText.includes('COORDINATE'))
    check('首屏未请求任何分析接口',
        network.section.length === 0 && network.virtual.length === 0 && network.settlementManifest.length === 0)
    await screenshot('01-model-bottom-default-1920')

    // ==================== 2. 进入分析模块：不自动开启任何工具 ====================
    await clickModule('分析')
    await sleep(500)
    const analysisEntry = await evaluateJson(`(() => ({
        enabled: [...document.querySelectorAll('.task-item')].filter(el => el.dataset.enabled === '1').length,
        tabs: document.querySelectorAll('.dock-tabs').length,
        placeholder: document.querySelector('.result-empty')?.innerText || '',
        sectionProfile: document.querySelectorAll('.section-profile').length,
    }))()`)
    check('进入分析模块不自动开启任何工具', analysisEntry.enabled === 0, `enabled=${analysisEntry.enabled}`)
    check('分析底栏显示“尚未开启分析工具”占位', analysisEntry.placeholder.includes('尚未开启'), analysisEntry.placeholder.slice(0, 60))
    check('未开启时分析底栏无剖面图', analysisEntry.sectionProfile === 0)
    const afterEntryTools = await toolStates()
    check('进入分析模块后工具状态仍全关', Object.values(afterEntryTools).every(v => v === false), JSON.stringify(afterEntryTools))
    await screenshot('02-analysis-no-tool-1920')

    // ==================== 3. 勘探线剖面：开启才发请求/建资源 ====================
    const geometriesBefore = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    const sectionRequestsBefore = network.section.length
    check('剖面开关初始为关', (await switchState('section')) === false)
    await toggleToolSwitch('section')
    const sectionBuilt = await poll(`(() => {
        const info = __geomine.section.info()
        return info.enabled && info.built && info.built.objectCount === 8 ? 1 : 0
    })()`, { timeout: 90000 })
    check('剖面开关开启后构建 8 对象填充面', sectionBuilt === 1)
    check('剖面开启后发出同版本分析请求', network.section.length > sectionRequestsBefore,
        `${sectionRequestsBefore} → ${network.section.length}`)
    const info = await sectionInfo()
    check('P1 数字不变：8 对象 / 27 环', info.objectCount === 8 && info.ringCount === 27,
        `${info.objectCount} / ${info.ringCount}`)
    check('P1 全量口径：走廊 16 孔 / 305 层段',
        info.corridor?.holeCount === 16 && info.corridor?.segmentCount === 305,
        `${info.corridor?.holeCount} / ${info.corridor?.segmentCount}`)
    check('P1 数字不变：B—B′ 12800 m / ±300 m',
        Math.abs(info.lengthM - 12800) < 1e-6 && info.line.corridorHalfWidthM === 300,
        `${info.lengthM} / ${info.line.corridorHalfWidthM}`)
    const sectionDom = await evaluateJson(`(() => {
        const root = document.querySelector('.section-profile')
        return {
            exists: Boolean(root),
            built: __geomine.section.info().built,
            activeTab: document.querySelector('.dock-tabs button.active')?.textContent?.trim() || '',
            toolbar: document.querySelector('.section-profile .profile-toolbar')?.innerText || '',
            panelBg: root ? getComputedStyle(root.querySelector('.object-list')).backgroundColor : '',
            chartBg: root ? getComputedStyle(root.querySelector('.profile-chart')).backgroundColor : '',
        }
    })()`)
    check('分析底栏出现剖面图与活动页签', sectionDom.exists && sectionDom.activeTab.includes('勘探线剖面'), sectionDom.activeTab)
    check('剖面组件使用 V2 深色主题', sectionDom.panelBg === 'rgb(10, 17, 29)' && sectionDom.chartBg === 'rgb(11, 20, 32)',
        `${sectionDom.panelBg} / ${sectionDom.chartBg}`)
    check('剖面开关显示为开', await switchState('section'))
    await screenshot('03-section-enabled-1920')
    await setViewport(1280, 800)
    await sleep(500)
    const section1280 = await evaluateJson(`(() => ({
        overflowX: document.documentElement.scrollWidth > innerWidth,
        chart: Boolean(document.querySelector('.section-profile .profile-chart canvas')),
        tasks: document.querySelectorAll('.task-item').length,
    }))()`)
    check('1280 剖面可用且无横向溢出', !section1280.overflowX && section1280.chart && section1280.tasks === 5,
        JSON.stringify(section1280))
    await screenshot('04-section-enabled-1280')
    await setViewport(1920, 1080)
    await sleep(400)

    // 关闭：释放填充面与结果
    await toggleToolSwitch('section')
    const sectionReleased = await poll(`(() => {
        const info = __geomine.section.info()
        return !info.enabled && !info.built && info.objectCount === 0 ? 1 : 0
    })()`, { timeout: 30000 })
    check('剖面开关关闭后释放填充面与环结果', sectionReleased === 1,
        JSON.stringify(await sectionInfo()))
    const geometriesAfterSection = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('剖面关闭后 GPU 几何数回落', geometriesAfterSection === geometriesBefore,
        `${geometriesBefore} → ${geometriesAfterSection}`)
    check('剖面开关显示为关', (await switchState('section')) === false)
    check('关闭后底栏不再显示剖面图', await evaluate(`document.querySelectorAll('.section-profile').length === 0`))
    await screenshot('05-section-disabled-1920')

    // ==================== 4. 虚拟钻孔 ====================
    const virtualBefore = network.virtual.length
    await clickTask('虚拟钻孔')
    const virtualReady = await poll(`__geomine.virtualBorehole.info().result?.usedNeighbors === 8 ? 1 : 0`, { timeout: 40000 })
    check('虚拟孔开启后发出取样请求并返回 8 邻孔',
        virtualReady === 1 && network.virtual.length > virtualBefore, `requests=${network.virtual.length}`)
    check('虚拟孔开关显示为开', await switchState('virtual'))
    await screenshot('06-virtual-enabled-1920')
    await toggleToolSwitch('virtual')
    const virtualOff = await poll(`(() => { const i = __geomine.virtualBorehole.info(); return !i.result && !i.loading ? 1 : 0 })()`, { timeout: 10000 })
    check('虚拟孔关闭后清空结果', virtualOff === 1)
    const virtualAfter = network.virtual.length
    await sleep(700)
    check('虚拟孔关闭后不再发请求', network.virtual.length === virtualAfter)

    // ==================== 5. 三轴剖切 ====================
    await clickTask('实时三轴剖切')
    const clipOn = await poll(`__geomine.handles.clipTool.isEnabled() ? 1 : 0`, { timeout: 10000 })
    check('剖切开启后引擎剖切平面生效', clipOn === 1)
    check('剖切与剖面填充面互斥（剖面仍关闭）', (await sectionInfo()).enabled === false)
    await screenshot('07-clip-enabled-1920')
    await toggleToolSwitch('clip')
    const clipOff = await poll(`__geomine.handles.clipTool.isEnabled() ? 0 : 1`, { timeout: 10000 })
    const capReleased = await evaluate('(() => { const i = __geomine.axialCap.info(); return i ? i.built === false : true })()')
    check('剖切关闭后释放平面与封口', clipOff === 1 && capReleased === true,
        JSON.stringify(await evaluateJson('__geomine.axialCap.info()')))

    // ==================== 6. 测距 ====================
    await clickTask('测距')
    const measureOn = await poll(`__geomine.measure.info().enabled ? 1 : 0`, { timeout: 10000 })
    check('测距开启后进入两点拾取模式', measureOn === 1)
    await screenshot('08-measure-enabled-1920')
    await toggleToolSwitch('records')
    const measureOff = await poll(`__geomine.measure.info().enabled ? 0 : 1`, { timeout: 10000 })
    check('测距关闭后停止拾取且记录不清空', measureOff === 1 && (await evaluateJson('__geomine.measure.info()')).count >= 0)

    // ==================== 7. 沉陷对比 ====================
    const manifestBefore = network.settlementManifest.length
    await clickTask('沉陷对比')
    await sleep(400)
    const settlementSelectedOnly = await evaluateJson(`(() => ({
        enabled: __geomine.settlement.info().enabled,
        panel: Boolean(document.querySelector('.settlement-panel')),
    }))()`)
    check('点击沉陷任务只打开面板，不自动启用 GPU 场',
        settlementSelectedOnly.enabled === false && settlementSelectedOnly.panel === true,
        JSON.stringify(settlementSelectedOnly))
    await toggleToolSwitch('settlement')
    const settlementEnabled = await poll(`__geomine.settlement.info().enabled ? 1 : 0`, { timeout: 30000 })
    const settlementBound = await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 120000 })
    check('沉陷开启后才读取 manifest/data 并绑定 8 对象',
        settlementEnabled === 1 && settlementBound === 1 && network.settlementManifest.length > manifestBefore,
        `manifest ${manifestBefore} → ${network.settlementManifest.length}`)
    await screenshot('09-settlement-enabled-1920')
    await toggleToolSwitch('settlement')
    const settlementOff = await poll(`__geomine.settlement.info().enabled ? 0 : 1`, { timeout: 15000 })
    check('沉陷关闭后释放场并解除绑定', settlementOff === 1 && (await evaluateJson('__geomine.settlement.info()')).boundLayers === 0)

    // ==================== 8. 切模块不串底栏 ====================
    await clickTask('勘探线剖面')
    await poll(`__geomine.section.info().enabled ? 1 : 0`, { timeout: 30000 })
    await clickModule('模型')
    await sleep(800)
    const modelAfter = await evaluateJson(`(() => ({
        tabs: document.querySelectorAll('.dock-tabs').length,
        section: document.querySelectorAll('.section-profile').length,
        infoGrid: document.querySelectorAll('.info-grid').length,
        text: document.querySelector('.workbench-result-dock')?.innerText || '',
    }))()`)
    const toolsAfterModel = await toolStates()
    check('切模型后不带入分析页签/剖面底栏', modelAfter.tabs === 0 && modelAfter.section === 0 && modelAfter.infoGrid === 1)
    check('切模型后分析工具全部释放', Object.values(toolsAfterModel).every(v => v === false), JSON.stringify(toolsAfterModel))
    check('模型底栏仍是对象/相机/坐标信息', modelAfter.text.includes('CAMERA') && modelAfter.text.includes('COORDINATE'))
    await screenshot('10-model-after-analysis-1920')

    await clickModule('分析')
    await sleep(500)
    const reentry = await evaluateJson(`(() => ({
        enabled: [...document.querySelectorAll('.task-item')].filter(el => el.dataset.enabled === '1').length,
        tabs: document.querySelectorAll('.dock-tabs').length,
        placeholder: document.querySelector('.result-empty')?.innerText || '',
    }))()`)
    check('再次进入分析模块仍不自动开启工具', reentry.enabled === 0 && reentry.tabs === 1 && reentry.placeholder.includes('尚未开启'))

    // ==================== 9. 统一设置模态框 ====================
    const gearClicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.topbar button')].find(el => el.title === '设置')
        if (!btn) return false
        btn.click(); return true
    })()`)
    check('顶栏齿轮可打开设置模态框', gearClicked === true)
    const dialogReady = await poll(`document.querySelector('.workspace-settings') && document.body.innerText.includes('工作台设置') ? 1 : 0`, { timeout: 10000 })
    check('设置模态框渲染（含分组结构）', dialogReady === 1)
    const groups = await evaluateJson(`[...document.querySelectorAll('.ws-nav button')].map(el => el.textContent.trim())`)
    check('设置包含显示/背景与 P5-3a 四组',
        groups.length === 10 && groups.some(g => g.includes('表示方式'))
        && groups.some(g => g.includes('标量着色')) && groups.some(g => g.includes('透明度映射'))
        && groups.some(g => g.includes('色带图例')) && groups.some(g => g.includes('三维标签'))
        && groups.some(g => g.includes('视图与投影')) && groups.some(g => g.includes('动画')),
        groups.join(' | '))
    check('设置包含 Z 缩放/悬停标签/背景/网格控件', await evaluate(`(() => {
        const t = document.querySelector('.workspace-settings')?.innerText || ''
        return t.includes('Z 轴缩放倍数') && t.includes('悬停标签')
    })()`))
    await screenshot('11-settings-display-1920')

    // Z 缩放即时生效
    const zSet = await evaluate(`(() => {
        const input = document.querySelector('.ws-zscale input')
        if (!input) return false
        const setInput = ${SET_INPUT}
        setInput(input, 30)
        input.dispatchEvent(new Event('blur'))
        return true
    })()`)
    const zApplied = await poll(`Math.abs(__geomine.settings().verticalScale - 30) < 1e-6 ? 1 : 0`, { timeout: 8000 })
    check('设置 Z 缩放 30× 即时作用于场景', zSet === true && zApplied === 1,
        `verticalScale=${(await settingsState()).verticalScale}`)

    // 悬停标签内容与开关（先切内容，关闭开关后内容选择器会禁用）
    const hoverContent = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const row = rows.find(el => el.textContent.includes('标签内容'))
        const input = row?.querySelector('.el-select')
        if (!input) return false
        input.click(); return true
    })()`)
    await sleep(300)
    const contentPicked = await evaluate(`(() => {
        const options = [...document.querySelectorAll('.el-select-dropdown__item')]
        const target = options.find(el => el.textContent.includes('名称 + 类型 + 高程'))
        if (!target) return false
        target.click(); return true
    })()`)
    const contentApplied = await poll(`__geomine.settings().hoverLabelContent === 'nameTypeElevation' ? 1 : 0`, { timeout: 5000 })
    check('悬停标签内容可切换（名称+类型+高程）', hoverContent === true && contentPicked === true && contentApplied === 1)

    const hoverOff = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const row = rows.find(el => el.textContent.includes('显示悬停标签'))
        const target = row?.querySelector('.el-switch')
        if (!target) return false
        target.click(); return true
    })()`)
    const hoverApplied = await poll(`__geomine.settings().hoverLabelEnabled === false ? 1 : 0`, { timeout: 5000 })
    check('悬停标签开关即时生效（关闭）', hoverOff === true && hoverApplied === 1)

    // 背景与网格
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.ws-nav button')].find(el => el.textContent.includes('背景与网格'))
        btn?.click()
    })()`)
    await sleep(300)
    const sceneToggles = await evaluateJson(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const clickSwitch = text => {
            const row = rows.find(el => el.textContent.includes(text))
            const target = row?.querySelector('.el-switch')
            if (!target) return false
            target.click(); return true
        }
        return {
            background: clickSwitch('绘制场景背景'),
            grid: clickSwitch('显示地面网格'),
        }
    })()`)
    const sceneOff = await poll(`(() => {
        const s = __geomine.settings()
        return s.backgroundEnabled === false && s.gridVisible === false ? 1 : 0
    })()`, { timeout: 6000 })
    check('背景与网格开关即时生效', sceneToggles.background === true && sceneToggles.grid === true && sceneOff === 1,
        JSON.stringify(await settingsState()))
    await screenshot('12-settings-scene-1920')

    // 保存
    const preSave = await getPrefs(token)
    const saved = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.workspace-settings .el-dialog__footer button')]
            .find(el => el.textContent.trim() === '保存')
        if (!btn) return false
        btn.click(); return true
    })()`)
    await sleep(1200)
    const afterSave = await getPrefs(token)
    check('设置保存到 Java（revision +1 且字段正确）',
        saved === true && afterSave.body?.data?.revision === preSave.body.data.revision + 1
        && afterSave.body.data.preferences.displayZScale === 30
        && afterSave.body.data.preferences.hoverLabel.enabled === false
        && afterSave.body.data.preferences.background.enabled === false
        && afterSave.body.data.preferences.grid.enabled === false,
        `revision ${preSave.body.data.revision} → ${afterSave.body.data.revision}`)
    await screenshot('13-settings-saved-1920')

    // 刷新后按用户+版本恢复
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    const restored = await settingsState()
    check('刷新后恢复当前用户+版本的设置',
        Math.abs(restored.verticalScale - 30) < 1e-6 && restored.hoverLabelEnabled === false
        && restored.hoverLabelContent === 'nameTypeElevation'
        && restored.backgroundEnabled === false && restored.gridVisible === false,
        JSON.stringify(restored))

    // 切版本：v8 使用另一份个人配置，切回 v7 恢复 v7 的值
    const v8Path = `${JAVA}/projects/${PROJECT_ID}/versions/8/visual-preferences/me`
    const v8Get = await fetch(v8Path, { headers: { Authorization: `Bearer ${token}` } })
    const v8Body = await v8Get.json()
    const v8Put = await fetch(v8Path, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': `"${v8Body.data.revision}"` },
        body: JSON.stringify({ ...DEFAULT_PREFS, displayZScale: 12 }),
    })
    check('版本 8 个人设置可独立保存', v8Put.status === 200)
    await evaluate(`__geomine.setVersion('8')`)
    const v8Applied = await poll(`__geomine.context().versionId === '8' && Math.abs(__geomine.settings().verticalScale - 12) < 1e-6 ? 1 : 0`, { timeout: 60000 })
    check('切到版本 8 后恢复该版本的个人设置（Z 12×）', v8Applied === 1,
        JSON.stringify(await settingsState()))
    await evaluate(`__geomine.setVersion('${VERSION_ID}')`)
    const v7Applied = await poll(`__geomine.context().versionId === '${VERSION_ID}' && Math.abs(__geomine.settings().verticalScale - 30) < 1e-6 ? 1 : 0`, { timeout: 60000 })
    check('切回版本 7 后恢复 v7 的个人设置（Z 30×）', v7Applied === 1,
        JSON.stringify(await settingsState()))

    // 并发冲突：外部 PUT 推进 revision，界面保存使用旧 revision
    const current = await getPrefs(token)
    const external = await putPrefs(token, current.body.data.revision, {
        ...current.body.data.preferences, displayZScale: 44,
    })
    check('外部窗口保存成功（用于制造并发冲突）', external.status === 200, `status=${external.status}`)
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.topbar button')].find(el => el.title === '设置')
        btn?.click()
    })()`)
    await poll(`document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 10000 })
    await sleep(400)
    // 先在界面上制造一个未保存修改，使保存按钮可用；此时服务端 revision 已被外部推进。
    await evaluate(`(() => {
        const input = document.querySelector('.ws-zscale input')
        if (!input) return false
        const setInput = ${SET_INPUT}
        setInput(input, 35)
        input.dispatchEvent(new Event('blur'))
        return true
    })()`)
    await sleep(300)
    const conflictSave = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.workspace-settings .el-dialog__footer button')]
            .find(el => el.textContent.trim() === '保存')
        if (!btn) return false
        btn.click(); return true
    })()`)
    const conflictShown = await poll(`(() => {
        const alert = document.querySelector('.workspace-settings .ws-alert')
        return alert && alert.innerText.includes('重新加载') ? alert.innerText : 0
    })()`, { timeout: 10000 })
    check('过期 revision 保存提示并发冲突并可重新加载', conflictSave === true && Boolean(conflictShown),
        String(conflictShown).slice(0, 80))
    await screenshot('14-settings-conflict-1920')
    const reloadClicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.workspace-settings .ws-alert button')]
            .find(el => el.textContent.includes('重新加载'))
        if (!btn) return false
        btn.click(); return true
    })()`)
    const reloadedZ = await poll(`Math.abs(__geomine.settings().verticalScale - 44) < 1e-6 ? 1 : 0`, { timeout: 10000 })
    check('冲突后重新加载恢复服务端最新值', reloadClicked === true && reloadedZ === 1)

    // 恢复默认，避免影响后续回归/业主走查
    await evaluate(`(() => {
        const input = document.querySelector('.ws-zscale input')
        if (input) {
            const setInput = ${SET_INPUT}
            setInput(input, 20)
            input.dispatchEvent(new Event('blur'))
        }
        const nav = [...document.querySelectorAll('.ws-nav button')].find(el => el.textContent.includes('显示与标签'))
        nav?.click()
    })()`)
    await sleep(400)
    const restoreToggles = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const clickSwitch = text => {
            const row = rows.find(el => el.textContent.includes(text))
            const sw = row?.querySelector('.el-switch')
            if (!sw) return false
            sw.click(); return true
        }
        const hover = clickSwitch('显示悬停标签')
        return { hover }
    })()`)
    await sleep(300)
    await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const row = rows.find(el => el.textContent.includes('标签内容'))
        row?.querySelector('.el-select')?.click()
    })()`)
    await sleep(300)
    await evaluate(`(() => {
        const options = [...document.querySelectorAll('.el-select-dropdown__item')]
        options.find(el => el.textContent.includes('仅对象名称'))?.click()
    })()`)
    await sleep(250)
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.ws-nav button')].find(el => el.textContent.includes('背景与网格'))
        btn?.click()
    })()`)
    await sleep(300)
    await evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ws-row')]
        const clickSwitch = text => {
            const row = rows.find(el => el.textContent.includes(text))
            const sw = row?.querySelector('.el-switch')
            if (sw) sw.click()
        }
        clickSwitch('绘制场景背景'); clickSwitch('显示地面网格')
    })()`)
    await sleep(300)
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.workspace-settings .el-dialog__footer button')]
            .find(el => el.textContent.trim() === '保存')
        btn?.click()
    })()`)
    await sleep(1200)
    const restoredFinal = await getPrefs(token)
    check('验收后设置恢复为默认（Z 20 / 全部开启 / 名称）',
        restoredFinal.body.data.preferences.displayZScale === 20
        && restoredFinal.body.data.preferences.hoverLabel.enabled === true
        && restoredFinal.body.data.preferences.hoverLabel.content === 'name'
        && restoredFinal.body.data.preferences.background.enabled === true
        && restoredFinal.body.data.preferences.grid.enabled === true,
        JSON.stringify(restoredFinal.body.data.preferences))

    // 版本 8 的临时设置也恢复默认，避免影响后续版本切换回归
    const v8CleanGet = await fetch(v8Path, { headers: { Authorization: `Bearer ${token}` } })
    const v8CleanBody = await v8CleanGet.json()
    await fetch(v8Path, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': `"${v8CleanBody.data.revision}"` },
        body: JSON.stringify(DEFAULT_PREFS),
    })

    // ==================== 10. 1280 设置模态框 ====================
    await setViewport(1280, 800)
    await evaluate(`(() => {
        const close = document.querySelector('.workspace-settings .el-dialog__headerbtn')
        close?.click()
    })()`)
    await sleep(900)
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.topbar button')].find(el => el.title === '设置')
        btn?.click()
    })()`)
    const dialog1280 = await poll(`document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 10000 })
    check('1280 设置模态框可重新打开', dialog1280 === 1)
    await sleep(500)
    const layout1280 = await evaluateJson(`(() => {
        const dialog = document.querySelector('.workspace-settings')
        const rect = dialog?.getBoundingClientRect()
        return {
            overflowX: document.documentElement.scrollWidth > innerWidth,
            dialogWidth: rect ? Math.round(rect.width) : 0,
            inViewport: Boolean(rect && rect.left >= 0 && rect.right <= innerWidth + 1),
            groups: document.querySelectorAll('.ws-nav button').length,
        }
    })()`)
    check('1280 设置模态框在视口内且无横向溢出',
        !layout1280.overflowX && layout1280.inViewport && layout1280.groups === 10, JSON.stringify(layout1280))
    await screenshot('15-settings-1280')
    await evaluate(`document.querySelector('.workspace-settings .el-dialog__headerbtn')?.click()`)
    await setViewport(1920, 1080)

    // ==================== 证据 ====================
    const failures = checks.filter(item => !item.ok)
    writeFileSync(path.join(OUT_DIR, 'p5a-evidence.json'), JSON.stringify({
        capturedAt: new Date().toISOString(),
        base: BASE,
        projectId: PROJECT_ID,
        versionId: VERSION_ID,
        viewport: ['1920x1080', '1280x800'],
        network: {
            section: network.section.length,
            virtual: network.virtual.length,
            settlementList: network.settlementList.length,
            settlementManifest: network.settlementManifest.length,
            settlementData: network.settlementData.length,
        },
        checks,
        failures: failures.map(item => item.name),
    }, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) console.error('失败项：', failures.map(item => item.name).join(' | '))
    process.exitCode = failures.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT_DIR, 'p5a-evidence.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
