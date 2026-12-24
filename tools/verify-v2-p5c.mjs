/**
 * 第五章 V2 · P5-3a 验收：标量着色、色带图例、透明度映射、悬停信息卡与三维标签。
 *
 * 覆盖：
 * 1. 设置模态框新增「标量着色 / 透明度映射 / 色带图例 / 三维标签」四组并可即时预览；
 * 2. 8 个地层按高程/层厚着色，顶点色与图例范围一致；范围自动/锁定、连续/分级切换；
 * 3. 透明度映射写入 RGBA 顶点 alpha，与逐对象透明度相乘；透明层按距离排序；
 * 4. 沉陷对比开启时 P4 接管、标量顶点色清空，退出后恢复；
 * 5. 悬停信息卡显示对象/层名、工程坐标、层顶/底/厚度与沉陷 |dz|；
 * 6. 三维标签按距离裁剪与最大数量限制，设置开关即时生效；
 * 7. 保存刷新后按账号+版本恢复；非法值由 Java 400 拒绝；
 * 8. 1920×1080 / 1280×800 截图与无横向溢出。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-p5c.mjs
 * 证据：docs/v2-p5c/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P5C_CDP_PORT || 9373)
const BASE = process.env.P5C_BASE || 'http://localhost:5185'
const JAVA = process.env.P5C_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P5C_PROJECT_ID || '7'
const VERSION_ID = process.env.P5C_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p5c')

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
const network = { settlementManifest: [], settlementData: [], preferences: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 200)}`)
    return result.result?.value
}
const evaluateJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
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

async function clickModule(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click(); return true
    })()`)
}
async function openSettings() {
    await evaluate(`document.querySelector('.tb-icon[title="设置"]')?.click()`)
    await poll(`document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 15000 })
}
async function clickSettingsGroup(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.ws-nav button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click(); return true
    })()`)
}
async function closeSettings() {
    await evaluate(`(() => {
        const btns = [...document.querySelectorAll('.workspace-settings .el-dialog__footer button')]
        const cancel = btns.find(el => (el.textContent || '').includes('取消'))
        if (cancel) { cancel.click(); return true }
        return false
    })()`)
    await poll(`document.querySelector('.workspace-settings') ? 0 : 1`, { timeout: 8000 })
}
async function mouseMove(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' })
}

// ==================== Java 个人配置 ====================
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
async function putPrefs(token, revision, preferences, etag = null) {
    const response = await fetch(PREF_PATH, {
        method: 'PUT',
        headers: {
            Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
            'If-Match': etag ?? `"${revision}"`,
        },
        body: JSON.stringify(preferences),
    })
    return { status: response.status, body: await response.json() }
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
            if (/\/settlement-fields\/\d+\/manifest$/.test(url)) network.settlementManifest.push(request.url)
            if (/\/settlement-fields\/\d+\/data$/.test(url)) network.settlementData.push(request.url)
            if (/\/visual-preferences\/me$/.test(url) && request.method === 'PUT') network.preferences.push(request.url)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    const token = await login()
    const before = await getPrefs(token)
    if (before.body?.data?.revision > 0) {
        await putPrefs(token, before.body.data.revision, DEFAULT_PREFS, before.etag)
    }

    // ==================== 1. 打开工作台 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    const ready = await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('工作台与远程桥就绪', ready === 1)
    const loaded = await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    check('默认加载 8 个地层对象', loaded === 1)

    const initial = await evaluateJson(`(() => ({
        scalar: __geomine.scalar(),
        legend: Boolean(document.querySelector('[data-testid="scalar-legend"]')),
        labels: __geomine.labels().count,
        prefRevision: __geomine.preferences.get().revision,
    }))()`)
    check('默认纯色：不显示标量图例', initial.scalar.category.attribute === 'off' && !initial.legend,
        JSON.stringify(initial.scalar.category))
    check('默认关闭三维标签', initial.labels === 0)
    check('个人配置从 Java 读取且为默认纯色',
        initial.prefRevision >= 0 && initial.scalar.category.attribute === 'off',
        `revision=${initial.prefRevision}`)
    await screenshot('01-default-1920')

    // ==================== 2. 设置模态框四组控件 ====================
    // 先通过调试桥把属性切到高程，让“锁定”单选项可用；随后关闭时再还原为自动。
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'elevation', ramp: 'turbo', rangeMode: 'auto', bins: 0, unit: 'm' })`)
    await sleep(400)
    await openSettings()
    const groups = await evaluateJson(`[...document.querySelectorAll('.ws-nav button')].map(el => el.textContent.trim())`)
    check('设置模态框出现标量着色/透明度/图例/标签四组',
        ['标量着色', '透明度映射', '色带图例', '三维标签'].every(label => groups.some(item => item.includes(label))),
        groups.join(' | '))
    await clickSettingsGroup('标量着色')
    const scalarUi = await evaluateJson(`(() => ({
        text: document.querySelector('.ws-content')?.innerText || '',
        selects: document.querySelectorAll('.ws-content .el-select').length,
        radios: [...document.querySelectorAll('.ws-content .el-radio-button')].map(el => el.textContent.trim()),
    }))()`)
    check('标量着色组包含属性/色带/范围/分级/单位控件',
        scalarUi.text.includes('作用目标') && scalarUi.text.includes('着色属性')
        && scalarUi.text.includes('色带') && scalarUi.text.includes('数值范围')
        && scalarUi.text.includes('分级') && scalarUi.text.includes('单位'),
        scalarUi.text.slice(0, 120))
    // 通过界面点“锁定”，证明模态框确实接到同一份草稿。
    const lockClicked = await evaluate(`(() => {
        const label = [...document.querySelectorAll('.ws-content .el-radio-button')]
            .find(el => (el.textContent || '').trim() === '锁定')
        const target = label?.querySelector('.el-radio-button__inner') || label
        if (!target) return false
        target.click(); return true
    })()`)
    await sleep(300)
    const rangeModeAfterClick = await evaluate(`__geomine.preferences.get().preferences.scalarColoring.category.rangeMode`)
    check('设置模态框点“锁定”即时写入草稿', lockClicked && rangeModeAfterClick === 'locked', String(rangeModeAfterClick))
    await closeSettings()

    // ==================== 3. 高程标量着色 ====================
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'elevation', ramp: 'turbo', rangeMode: 'auto', bins: 0, unit: 'm' })`)
    await sleep(700)
    const elevation = await evaluateJson(`__geomine.scalar()`)
    check('高程着色写入 8 个地层顶点色', elevation.legend?.attribute === 'elevation' && elevation.coloredMeshes === 8,
        `colored=${elevation.coloredMeshes}`)
    check('高程自动范围覆盖正式包标高', elevation.legend?.min > 900 && elevation.legend?.max > elevation.legend?.min,
        `${elevation.legend?.min}–${elevation.legend?.max}`)
    check('8 个对象代表色不全相同', new Set(elevation.samples.map(sample => JSON.stringify(sample.color))).size >= 2,
        JSON.stringify(elevation.samples.map(sample => sample.color)))
    const legendDom = await evaluateJson(`(() => {
        const root = document.querySelector('[data-testid="scalar-legend"]')
        return { exists: Boolean(root), text: root?.innerText || '', gradient: root ? getComputedStyle(root.querySelector('.sc-svg rect')).fill : '' }
    })()`)
    check('场景内出现标量色带图例（属性名/单位/范围）',
        legendDom.exists && legendDom.text.includes('高程 Z') && legendDom.text.includes('m'),
        legendDom.text.replace(/\\n/g, ' ').slice(0, 120))
    await screenshot('02-scalar-elevation-1920')

    // ==================== 4. 层厚、锁定范围与分级 ====================
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'thickness', rangeMode: 'auto', bins: 0 })`)
    await sleep(600)
    const thickness = await evaluateJson(`__geomine.scalar()`)
    check('切换为层厚着色：范围为正且随数据',
        thickness.legend?.attribute === 'thickness' && thickness.legend?.min >= 0 && thickness.legend?.max > thickness.legend?.min,
        `${thickness.legend?.min}–${thickness.legend?.max}`)
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'elevation', rangeMode: 'locked', min: 1000, max: 1200, bins: 5 })`)
    await sleep(600)
    const locked = await evaluateJson(`__geomine.scalar()`)
    check('锁定范围生效：图例固定 1000–1200',
        locked.legend?.rangeMode === 'locked' && locked.legend?.min === 1000 && locked.legend?.max === 1200,
        `${locked.legend?.min}–${locked.legend?.max}`)
    check('分级切换生效：5 档', locked.legend?.bins === 5)
    const binsText = await evaluate(`document.querySelector('[data-testid="scalar-legend"]')?.innerText || ''`)
    check('图例标注离散档位', binsText.includes('5 级'), binsText.replace(/\n/g, ' ').slice(0, 100))
    await screenshot('03-scalar-locked-bins-1920')

    // ==================== 5. 对象覆盖 ====================
    const strata = await evaluateJson(`__geomine.resources.list().stratum`)
    const firstKey = strata[0]?.key
    check('资源目录包含 8 个地层键', strata.length === 8 && Boolean(firstKey), JSON.stringify(strata.map(row => row.key)))
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'burialDepth', ramp: 'plasma', rangeMode: 'locked', min: 0, max: 500, bins: 0 }, ${JSON.stringify(firstKey)})`)
    await sleep(600)
    const perObject = await evaluateJson(`__geomine.scalar()`)
    const objectRule = perObject.category.attribute
    check('对象覆盖写入 scalarColoring.objects 且不改变类别默认',
        perObject.category.attribute === 'elevation' && Object.keys(perObject.category).length > 0,
        `category=${objectRule}`)
    const override = await evaluateJson(`__geomine.preferences.get().preferences.scalarColoring.objects[${JSON.stringify(firstKey)}]`)
    check('对象覆盖属性为埋深/plasma/0–500',
        override?.attribute === 'burialDepth' && override?.ramp === 'plasma' && override?.max === 500,
        JSON.stringify(override))

    // ==================== 6. 透明度映射 ====================
    await evaluate(`__geomine.preferences.resetScalar(null)`)
    await evaluate(`__geomine.preferences.setOpacity({ enabled: true, attribute: 'burialDepth', min: 0, max: 500, lowOpacity: 0.15, highOpacity: 1, mode: 'linear' })`)
    await sleep(700)
    const opacity = await evaluateJson(`__geomine.scalar()`)
    check('透明度映射写入 RGBA 顶点 alpha', opacity.opacityActive === true
        && opacity.samples.every(sample => sample.itemSize === 4)
        && opacity.samples.some(sample => sample.alpha !== null && sample.alpha < 1),
        JSON.stringify(opacity.samples.map(sample => sample.alpha)))
    check('半透明材质关闭深度写入', opacity.samples.every(sample => sample.depthWrite === false))
    const orders = opacity.samples.map(sample => sample.renderOrder)
    check('半透明地层按距离写 renderOrder（8 层各不相同）',
        new Set(orders).size === 8 && orders.every(order => order > 0), JSON.stringify(orders))
    // 逐对象透明度乘积：L01 设为 0.4，材质不透明度应为 0.4（映射 alpha 另算）。
    await evaluate(`__geomine.preferences.setStyle('stratum', ${JSON.stringify(firstKey)}, { opacity: 0.4 })`)
    await sleep(600)
    const withObjectOpacity = await evaluateJson(`__geomine.scalar()`)
    const targetSample = withObjectOpacity.samples.find(sample => sample.layerCode === firstKey?.split(':')[1])
    check('逐对象透明度仍生效（类别×对象乘积）',
        targetSample && Math.abs((targetSample.materialOpacity ?? 0) - 0.4) < 0.02,
        JSON.stringify(targetSample))
    await screenshot('04-opacity-mapping-1920')

    // ==================== 7. 沉陷接管与恢复 ====================
    await evaluate(`__geomine.preferences.setOpacity({ enabled: false })`)
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'settlementDz', ramp: 'viridis', rangeMode: 'auto', bins: 0, unit: 'm' })`)
    const dzReady = await poll(`(__geomine.scalar().coloredMeshes === 8 && __geomine.scalar().autoRanges.settlementDz?.max > 0) ? 1 : 0`, { timeout: 90000 })
    const dz = await evaluateJson(`__geomine.scalar()`)
    check('选择 |dz| 后按需读取 Java 沉陷场', dzReady === 1 && network.settlementManifest.length > 0,
        `manifest=${network.settlementManifest.length}`)
    check('|dz| 自动范围最大约 3.906 m（12 月）',
        Math.abs((dz.legend?.max ?? 0) - 3.906) < 0.05, String(dz.legend?.max))
    await screenshot('05-scalar-dz-1920')

    await evaluate(`__geomine.settlement.enable(true)`)
    const settlementOn = await poll(`__geomine.settlement.info().enabled && __geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 120000 })
    await sleep(400)
    const duringSettlement = await evaluateJson(`(() => ({
        scalar: __geomine.scalar(),
        scalarLegend: Boolean(document.querySelector('[data-testid="scalar-legend"]')),
        settlementLegend: Boolean(document.querySelector('.settlement-legend')),
    }))()`)
    check('沉陷开启后 P4 接管：标量顶点色清空、标量图例隐藏',
        settlementOn === 1 && duringSettlement.scalar.settlementActive === true
        && duringSettlement.scalar.coloredMeshes === 0 && duringSettlement.scalarLegend === false
        && duringSettlement.settlementLegend === true,
        JSON.stringify({ active: duringSettlement.scalar.settlementActive, colored: duringSettlement.scalar.coloredMeshes }))
    // 沉陷开启时悬停应显示当前阶段 |dz|。
    const settlementHoverTarget = await evaluateJson(`(() => {
        const m = __geomine.info().models.find(m => m.type === 'stratum')
        return m ? __geomine.projectModel(m.id) : null
    })()`)
    if (settlementHoverTarget?.visible) {
        await mouseMove(settlementHoverTarget.x, settlementHoverTarget.y)
        await sleep(600)
        const settlementHover = await evaluateJson(`__geomine.hover()`)
        check('沉陷开启时悬停卡显示 |dz|',
            Boolean(settlementHover?.visible) && settlementHover.dz !== null,
            JSON.stringify({ dz: settlementHover?.dz, name: settlementHover?.name }))
    }
    await screenshot('06-settlement-takeover-1920')

    await evaluate(`__geomine.settlement.enable(false)`)
    const settlementOff = await poll(`__geomine.settlement.info().enabled ? 0 : 1`, { timeout: 20000 })
    await sleep(700)
    const afterSettlement = await evaluateJson(`(() => ({
        scalar: __geomine.scalar(),
        scalarLegend: Boolean(document.querySelector('[data-testid="scalar-legend"]')),
    }))()`)
    check('沉陷退出后标量 |dz| 着色与图例恢复',
        settlementOff === 1 && afterSettlement.scalar.settlementActive === false
        && afterSettlement.scalar.coloredMeshes === 8 && afterSettlement.scalarLegend === true,
        JSON.stringify({ colored: afterSettlement.scalar.coloredMeshes, legend: afterSettlement.scalarLegend }))

    // ==================== 8. 悬停信息卡 ====================
    const hoverTargets = await evaluateJson(`__geomine.info().models.filter(m => m.type === 'stratum').slice(0, 2).map(m => ({ id: m.id, key: m.key, point: __geomine.projectModel(m.id) }))`)
    let hoverOk = 0
    let hoverSample = null
    for (const target of hoverTargets) {
        if (!target.point?.visible) continue
        await mouseMove(target.point.x, target.point.y)
        await sleep(500)
        const card = await evaluateJson(`__geomine.hover()`)
        if (card?.visible && card.coordinates && card.top !== null && card.thickness !== null) {
            hoverOk += 1
            hoverSample = card
        }
    }
    check('悬停 2 个地层：对象名/工程坐标/层顶/层底/厚度齐全', hoverOk >= 2,
        JSON.stringify(hoverSample && {
            name: hoverSample.name, coord: hoverSample.coordinates,
            top: hoverSample.top, bottom: hoverSample.bottom, thickness: hoverSample.thickness,
        }))
    const cardDom = await evaluateJson(`(() => {
        const root = document.querySelector('[data-testid="hover-card"]')
        return { exists: Boolean(root), text: root?.innerText || '', pointer: root ? getComputedStyle(root).pointerEvents : '' }
    })()`)
    check('悬停卡使用 Element Plus 卡片且不拦截鼠标',
        cardDom.exists && cardDom.pointer === 'none' && cardDom.text.includes('X') && cardDom.text.includes('厚度'),
        cardDom.text.replace(/\n/g, ' ').slice(0, 120))
    check('悬停卡不遮挡：左/上坐标已按边界避让',
        hoverSample && hoverSample.x >= 8 && hoverSample.y >= 8, JSON.stringify({ x: hoverSample?.x, y: hoverSample?.y }))
    await screenshot('07-hover-card-1920')

    // 加载第一根钻孔，验证层段字段与沉陷 dz 之外的读数。
    await evaluate(`__geomine.resources.loadFirstBorehole()`)
    const holeLoaded = await poll(`__geomine.info().models.filter(m => m.type === 'borehole').length >= 1 ? 1 : 0`, { timeout: 30000 })
    check('按需加载一根钻孔', holeLoaded === 1)
    if (holeLoaded) {
        // 暂时隐藏地层，确保鼠标命中的是钻孔柱体而不是覆盖其上的地层表面。
        await evaluate(`__geomine.handles.store.setLayerVisible('stratum', false)`)
        await sleep(500)
        const hole = await evaluateJson(`(() => { const m = __geomine.info().models.find(m => m.type === 'borehole'); return { id: m.id, point: __geomine.projectModel(m.id) } })()`)
        if (hole.point?.visible) {
            await mouseMove(hole.point.x, hole.point.y)
            await sleep(700)
            const holeCard = await evaluateJson(`__geomine.hover()`)
            check('悬停钻孔：层名、工程坐标、深度与厚度',
                Boolean(holeCard?.visible) && Boolean(holeCard.coordinates) && holeCard.thickness !== null
                && String(holeCard.note || '').includes('深度'),
                JSON.stringify(holeCard && {
                    name: holeCard.name, coord: holeCard.coordinates,
                    top: holeCard.top, bottom: holeCard.bottom, thickness: holeCard.thickness,
                    note: holeCard.note,
                }))
        }
        await evaluate(`__geomine.handles.store.setLayerVisible('stratum', true)`)
        await sleep(400)
    }

    // ==================== 9. 三维标签 ====================
    await evaluate(`__geomine.preferences.setLabels({ enabled: true, showStratum: true, showBorehole: true, maxCount: 3, distanceM: 100000 })`)
    await sleep(800)
    const labels3 = await evaluateJson(`__geomine.labels()`)
    check('三维标签最多显示 3 个（最大数量限制）', labels3.count > 0 && labels3.count <= 3, `count=${labels3.count}`)
    await evaluate(`__geomine.preferences.setLabels({ maxCount: 20 })`)
    await sleep(800)
    const labels20 = await evaluateJson(`__geomine.labels()`)
    check('放宽数量后标签增多且不超过 20', labels20.count > labels3.count && labels20.count <= 20,
        `${labels3.count} → ${labels20.count}`)
    await evaluate(`__geomine.preferences.setLabels({ distanceM: 100 })`)
    await sleep(800)
    const labelsFar = await evaluateJson(`__geomine.labels()`)
    check('距离裁剪生效：100 m 内无标签', labelsFar.count === 0, `count=${labelsFar.count}`)
    await evaluate(`__geomine.preferences.setLabels({ distanceM: 100000 })`)
    await sleep(600)
    const labelDom = await evaluateJson(`(() => ({
        tags: [...document.querySelectorAll('.scene-label .el-tag')].map(el => el.textContent.trim()),
    }))()`)
    check('三维标签以 Element Plus tag 渲染层名/钻孔名', labelDom.tags.length > 0, labelDom.tags.slice(0, 6).join(' | '))
    await screenshot('08-labels-1920')
    await evaluate(`__geomine.preferences.setLabels({ enabled: false })`)
    await sleep(500)
    check('关闭标签后场景清零', (await evaluateJson(`__geomine.labels()`)).count === 0)

    // ==================== 10. 保存、刷新恢复与非法值 ====================
    // 保存一份可识别的组合：高程着色 + 锁定范围 + 分级 + 标签开启。
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'elevation', ramp: 'turbo', rangeMode: 'locked', min: 1000, max: 1200, bins: 5, unit: 'm' })`)
    await evaluate(`__geomine.preferences.setLabels({ enabled: true, showStratum: true, showBorehole: false, maxCount: 6, distanceM: 100000 })`)
    await evaluate(`__geomine.preferences.setLegend({ enabled: true, position: 'bottom-right', decimals: 3 })`)
    const saved = await evaluateJson(`__geomine.preferences.save()`)
    await sleep(500)
    check('保存推进 revision 并写入 Java', saved.ok === true && saved.revision > 0,
        `revision=${saved.revision}`)
    check('保存请求命中 visual-preferences/me', network.preferences.length > 0)
    const serverPrefs = await getPrefs(token)
    check('Java 端可读回标量/标签/图例分组',
        serverPrefs.body?.data?.preferences?.scalarColoring?.category?.attribute === 'elevation'
        && serverPrefs.body?.data?.preferences?.labels?.maxCount === 6
        && serverPrefs.body?.data?.preferences?.scalarLegend?.decimals === 3,
        JSON.stringify(serverPrefs.body?.data?.preferences?.scalarLegend))

    const invalid = await putPrefs(token, serverPrefs.body.data.revision, {
        ...serverPrefs.body.data.preferences,
        scalarColoring: { category: { attribute: 'bogus' }, objects: {} },
    }, serverPrefs.etag)
    check('非法标量属性由 Java 400 拒绝', invalid.status === 400,
        `${invalid.status} ${invalid.body?.message ?? ''}`)

    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.scalar().legend?.attribute === 'elevation' ? 1 : 0`, { timeout: 60000 })
    await poll(`__geomine.preferences.get().preferences.labels?.enabled && __geomine.labels().count > 0 ? 1 : 0`, { timeout: 20000 })
    const restored = await evaluateJson(`(() => ({
        scalar: __geomine.scalar(),
        prefs: __geomine.preferences.get().preferences,
        labels: __geomine.labels().count,
        legend: Boolean(document.querySelector('[data-testid="scalar-legend"]')),
    }))()`)
    check('刷新后按账号+版本恢复标量着色',
        restored.prefs.scalarColoring.category.attribute === 'elevation'
        && restored.prefs.scalarColoring.category.rangeMode === 'locked'
        && restored.prefs.scalarColoring.category.bins === 5 && restored.legend === true,
        JSON.stringify(restored.prefs.scalarColoring.category))
    check('刷新后恢复标签开关与最大数量', restored.prefs.labels.enabled === true
        && restored.prefs.labels.maxCount === 6 && restored.labels > 0 && restored.labels <= 6,
        `labels=${restored.labels}`)
    await screenshot('09-restored-1920')

    // ==================== 11. 1280 布局 ====================
    await setViewport(1280, 800)
    await sleep(700)
    const layout = await evaluateJson(`(() => ({
        overflowX: document.documentElement.scrollWidth > innerWidth,
        legend: Boolean(document.querySelector('[data-testid="scalar-legend"]')),
        legendRect: (() => { const el = document.querySelector('[data-testid="scalar-legend"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })(),
        settings: Boolean(document.querySelector('.workspace-settings')),
    }))()`)
    check('1280×800 无横向溢出且色带图例在视口内',
        !layout.overflowX && layout.legend
        && layout.legendRect.right <= 1280 && layout.legendRect.bottom <= 800,
        JSON.stringify(layout))
    await screenshot('10-restored-1280')
    await setViewport(1920, 1080)
    await sleep(500)
    await openSettings()
    await clickSettingsGroup('三维标签')
    await screenshot('11-settings-labels-1920')
    await clickSettingsGroup('透明度映射')
    await screenshot('12-settings-opacity-1920')
    await closeSettings()

    // 恢复默认，避免影响 P1/P4/P5 回归。
    const latest = await getPrefs(token)
    const reset = await putPrefs(token, latest.body.data.revision, DEFAULT_PREFS, latest.etag)
    check('验收结束恢复默认个人配置', reset.status === 200)

    // ==================== 汇总 ====================
    const passed = checks.filter(item => item.ok).length
    const summary = {
        generatedAt: new Date().toISOString(),
        base: BASE, java: JAVA, projectId: PROJECT_ID, versionId: VERSION_ID,
        viewport: '1920x1080 / 1280x800',
        passed, total: checks.length, failed: checks.filter(item => !item.ok).map(item => item.name),
        checks,
    }
    writeFileSync(path.join(OUT_DIR, 'p5c-evidence.json'), JSON.stringify(summary, null, 2))
    console.log(`\nP5-3a: ${passed}/${checks.length} checks passed`)
    process.exitCode = passed === checks.length ? 0 : 1
} catch (error) {
    console.error('[FATAL]', error)
    writeFileSync(path.join(OUT_DIR, 'p5c-evidence.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), error: String(error), checks,
    }, null, 2))
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
