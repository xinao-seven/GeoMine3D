/**
 * P7 缺陷修复验收：表达方式「全局/全部」操作覆盖单层覆盖。
 *
 * 覆盖：
 * 1. 单层 A 设 Wireframe → 全局（类别默认）设 Surface With Edges：所有 8 层（含 A）
 *    实际样式、3D 渲染与界面显示均为 Surface With Edges，对象覆盖不残留 mode/wireframe/edges；
 * 2. 再单层 A 设 Points → 仅 A 变；再全局设 Feature Edges → 全部变；
 * 3. 保存 / 刷新后草稿、Java 持久化、界面与 3D 渲染一致；
 * 4. 颜色、透明度、显隐、剖切参与、点大小、特征角、边线宽度、边缘颜色等同类全局
 *    操作均覆盖单层覆盖，且之后仍可再单项覆盖；
 * 5. 设置模态框共用同一语义（模态框取消可恢复保存值）；
 * 6. 切版本、切账号（REST 只读校验 editor-e2e）隔离；
 * 7. 1920×1080 / 1280×800 截图与无横向溢出。
 *
 * 前置：Java 18080（project 7 / version 7 + version 8）+ 交付前端 5185（--mode java）。
 * 运行：node tools/verify-representation-override.mjs
 * 证据：docs/v2-p7/representation-override/
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.REP_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.REP_CDP_PORT || 9399)
const BASE = process.env.REP_BASE || 'http://localhost:5185'
const JAVA = process.env.REP_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.REP_PROJECT_ID || '7'
const VERSION_ID = process.env.REP_VERSION_ID || '7'
const OTHER_VERSION_ID = process.env.REP_OTHER_VERSION_ID || '8'
const ADMIN_USER = process.env.REP_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.REP_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const OTHER_USER = process.env.REP_OTHER_USER || 'editor-e2e'
const OTHER_PASSWORD = process.env.REP_OTHER_PASSWORD || 'Editor@12345'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.REP_OUT_DIR || path.join(ROOT, 'docs', 'v2-p7', 'representation-override')
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`

mkdirSync(OUT_DIR, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}
const near = (a, b, tol = 1e-3) => typeof a === 'number' && typeof b === 'number'
    && Number.isFinite(a) && Math.abs(a - b) <= tol
const compact = value => {
    let text
    try { text = JSON.stringify(value) } catch { text = String(value) }
    return (text ?? String(value)).slice(0, 420)
}

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const fatigue = { preferencesPut: 0, consoleErrors: [] }
const screenshots = []

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) {
        throw new Error(`eval failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 220)}`)
    }
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
async function poll(expression, { timeout = 40000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航/重建中 */ }
        await sleep(interval)
    }
    return null
}
async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    screenshots.push(`${name}.png`)
    return path.join(OUT_DIR, `${name}.png`)
}
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await sleep(350)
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

async function login(username, password) {
    const response = await fetch(`${JAVA}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    })
    const body = await response.json()
    if (!response.ok || !body?.data?.accessToken) throw new Error(`Java 登录失败 ${username} HTTP ${response.status}`)
    return body.data.accessToken
}
function prefPath(version = VERSION_ID) {
    return `${JAVA}/projects/${PROJECT_ID}/versions/${version}/visual-preferences/me`
}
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
    return { status: response.status, body: await response.json() }
}

// ==================== 页面内绑定与读取 ====================
async function bindPage() {
    await evaluate(`(async () => {
        const repModule = await import('/src/api/visualPreferences.ts')
        const resModule = await import('/src/stores/resourceStore.ts')
        const prefModule = await import('/src/stores/visualPreferencesStore.ts')
        window.h = window.__geomine.handles
        window.tree = resModule.useResourceStore()
        window.pref = prefModule.useVisualPreferencesStore()
        window.repApi = repModule
        window.rootOf = id => h.modelManager.getModel(id)?.object
        window.meshOf = root => root?.getObjectByProperty('isMesh', true)
        window.rootOfKey = key => {
            const row = (tree.rows.stratum || []).find(item => item.key === key)
            return row ? rootOf(row.id) : null
        }
        window.repState = () => JSON.parse(JSON.stringify(pref.preferences.representation))
        window.effectiveStyles = () => {
            const rep = pref.preferences.representation
            return (tree.rows.stratum || []).map(row => {
                const style = repApi.resolveStyle(rep, 'stratum', row.key)
                return {
                    key: row.key, code: row.code, name: row.name, ...style,
                    override: rep.objects?.[row.key] ?? null,
                    category: rep.categories?.stratum ?? null,
                }
            })
        }
        window.snap3D = () => {
            const rep = pref.preferences.representation
            return (tree.rows.stratum || []).map(row => {
                const root = rootOf(row.id)
                const mesh = meshOf(root)
                const rawMaterial = mesh?.material
                const material = Array.isArray(rawMaterial) ? rawMaterial[0] : rawMaterial
                const edges = root?.getObjectByName('feature-edges')
                const points = root?.getObjectByName('representation-points')
                const outline = root?.getObjectByProperty('type', 'Box3Helper')
                const style = repApi.resolveStyle(rep, 'stratum', row.key)
                return {
                    key: row.key, code: row.code,
                    visible: root?.visible ?? null,
                    clip: root?.userData?.clipParticipant ?? null,
                    meshVisible: material?.visible ?? null,
                    wireframe: material?.wireframe ?? null,
                    color: material?.color ? material.color.getHexString() : null,
                    opacity: typeof material?.opacity === 'number' ? material.opacity : null,
                    edges: Boolean(edges), edgeCount: edges?.geometry?.instanceCount ?? 0,
                    edgeColor: edges?.material?.color ? edges.material.color.getHexString() : null,
                    lineWidth: typeof edges?.material?.linewidth === 'number' ? edges.material.linewidth : null,
                    points: Boolean(points),
                    pointSize: typeof points?.material?.size === 'number' ? points.material.size : null,
                    pointColor: points?.material?.color ? points.material.color.getHexString() : null,
                    outline: Boolean(outline),
                    style,
                }
            })
        }
        return true
    })()`)
}
async function bootPage({ expectRevision = null } = {}) {
    await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    const loaded = await poll(`__geomine.info().models.filter(model => model.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    await bindPage()
    await poll(`(tree.rows.stratum?.length === 8 && !!document.querySelector('.inspector-panel .style-editor')) ? 1 : 0`, { timeout: 15000 })
    if (expectRevision != null) {
        await poll(`pref.revision === ${Number(expectRevision)} && !pref.loading ? 1 : 0`, { timeout: 20000 })
    } else {
        await poll(`!pref.loading ? 1 : 0`, { timeout: 15000 })
    }
    return loaded === 1
}
async function rowsInfo() {
    return evaluateJson(`(tree.rows.stratum || []).map(row => ({ key: row.key, code: row.code, name: row.name }))`)
}
async function styleSnapshot() {
    const editor = await editorSnapshot()
    const effective = await evaluateJson('effectiveStyles()')
    const scene = await evaluateJson('snap3D()')
    const rep = await evaluateJson('repState()')
    return { editor, effective, scene, rep }
}
const listMap = list => Object.fromEntries(list.map(item => [item.key, item]))
function checkMode3D(scene, mode) {
    return scene.every(item => {
        if (mode === 'Surface') return item.meshVisible === true && item.wireframe === false && !item.edges && !item.points && !item.outline
        if (mode === 'Surface With Edges') return item.meshVisible === true && item.wireframe === false && item.edges && item.edgeCount > 0 && !item.points && !item.outline
        if (mode === 'Wireframe') return item.meshVisible === true && item.wireframe === true && !item.edges && !item.points && !item.outline
        if (mode === 'Points') return item.meshVisible === false && item.points === true && !item.edges && !item.outline
        if (mode === 'Feature Edges') return item.meshVisible === false && item.edges && item.edgeCount > 0 && !item.points && !item.outline
        if (mode === 'Outline') return item.meshVisible === false && item.outline === true && !item.edges && !item.points
        return false
    })
}
function mode3D(item, mode) {
    return checkMode3D([item], mode)
}

// ==================== 真实 UI 操作 ====================
const visibleOptionsExpression = `[...document.querySelectorAll('.el-select-dropdown__item')].filter(el => {
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
})`
async function closeOpenDropdowns(scope, force = false) {
    const open = await evaluate(`(() => {
        if (${force ? 'true' : 'false'}) return true
        return ${visibleOptionsExpression}.length > 0
    })()`)
    if (!open) return
    await evaluate(`(() => {
        const root = document.querySelector(${JSON.stringify(scope)})
        const container = root?.closest('.inspector-panel, .workspace-settings')
        const neutral = container?.querySelector('.panel-heading, .ws-head') || document.body
        for (const type of ['mousedown', 'mouseup', 'click']) {
            neutral.dispatchEvent(new MouseEvent(type, { bubbles: true }))
        }
        return true
    })()`)
    await poll(`(${visibleOptionsExpression}.length === 0) ? 1 : 0`, { timeout: 1800, interval: 80 })
}
async function pickEditorSelect(scope, selectExpression, matcher) {
    await closeOpenDropdowns(scope)
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const opened = await evaluate(`(() => {
            const root = document.querySelector(${JSON.stringify(scope)})
            const select = ${selectExpression}
            if (!select) return false
            ;(select.querySelector('.el-select__wrapper') || select).click(); return true
        })()`)
        if (!opened) return false
        const picked = await poll(`(() => {
            const target = ${visibleOptionsExpression}.find(el => { const text = (el.textContent || '').replace(/\\s+/g, ' ').trim(); ${matcher} })
            if (!target) return 0
            target.click()
            return 1
        })()`, { timeout: 5000, interval: 120 })
        if (picked === 1) {
            await sleep(250)
            return true
        }
        await closeOpenDropdowns(scope, true)
        await sleep(120)
    }
    return false
}
function selectEditorTarget(scope, label, exact = true) {
    return pickEditorSelect(
        scope,
        `[...(root?.querySelectorAll('.el-select') ?? [])].find(el => !el.classList.contains('mode'))`,
        `return text ${exact ? '===' : '.includes('} ${JSON.stringify(label)}${exact ? '' : ')'}`,
    )
}
function chooseEditorMode(scope, mode) {
    return pickEditorSelect(
        scope,
        `root?.querySelector('.el-select.mode') || [...(root?.querySelectorAll('.el-select') ?? [])].find(el => el.classList.contains('mode'))`,
        `return (el.textContent || '').trim() === ${JSON.stringify(mode)} && text === ${JSON.stringify(mode)}`,
    )
}
async function editorSnapshot(scope = '.inspector-panel .style-editor') {
    return evaluateJson(`(() => {
        const root = document.querySelector(${JSON.stringify(scope)})
        if (!root) return { exists: false }
        const modeRoot = root.querySelector('.el-select.mode')
        const modeCandidates = modeRoot ? [modeRoot.innerText, modeRoot.querySelector('input')?.value,
            ...[...modeRoot.querySelectorAll('*')].map(el => (el.textContent || '').trim())] : []
        const modes = ['Surface', 'Surface With Edges', 'Wireframe', 'Points', 'Feature Edges', 'Outline']
        const mode = modeCandidates.flatMap(value => String(value || '').split(/\\n+/)).map(value => value.trim())
            .find(value => modes.includes(value)) || ''
        return {
            exists: true,
            target: root.dataset.target || '',
            mode,
            text: root.innerText || '',
            numbers: [...root.querySelectorAll('.el-input-number input')].map(input => Number(input.value)),
            switches: Object.fromEntries([...root.querySelectorAll('[data-field]')].map(el => [el.dataset.field, el.classList.contains('is-checked')])),
            swatches: [...root.querySelectorAll('.el-color-picker__color-inner')].map(el => el.style.backgroundColor || ''),
            bold: [...root.querySelectorAll('b')].map(el => (el.textContent || '').trim()),
        }
    })()`)
}
async function clickEditorButton(scope, label) {
    const clicked = await evaluate(`(() => {
        const root = document.querySelector(${JSON.stringify(scope)})
        const button = [...(root?.querySelectorAll('footer button, footer .el-button') ?? [])]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!button || button.disabled) return false
        button.click(); return true
    })()`)
    await sleep(300)
    return clicked
}

// ==================== 主流程 ====================
let adminToken = ''
let otherToken = ''
let v8Baseline = null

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
            if (request.method === 'PUT' && /\/visual-preferences\/me$/.test(request.url.split('?')[0])) {
                fatigue.preferencesPut += 1
            }
        }
        if (message.method === 'Runtime.exceptionThrown') {
            const text = message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || ''
            if (text) fatigue.consoleErrors.push(String(text).slice(0, 280))
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    adminToken = await login(ADMIN_USER, ADMIN_PASSWORD)
    otherToken = await login(OTHER_USER, OTHER_PASSWORD)
    const initialServer = await getPrefs(adminToken)
    if (initialServer.body?.data?.revision > 0) {
        await putPrefs(adminToken, initialServer.body.data.revision, DEFAULT_PREFS, initialServer.etag)
    }
    const v8Read = await getPrefs(adminToken, OTHER_VERSION_ID)
    v8Baseline = { revision: v8Read.body?.data?.revision ?? 0, representation: v8Read.body?.data?.preferences?.representation ?? {} }

    // ==================== 0. 初始加载 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: PAGE })
    const booted = await bootPage()
    check('工作台、远程桥、8 个地层模型与 StyleEditor 就绪', booted === true &&
        await evaluate(`typeof window.__geomine === 'object' && !!document.querySelector('.inspector-panel .style-editor')`))
    const rows = await rowsInfo()
    const keyA = rows[0]?.key
    const keyB = rows[1]?.key
    const labelA = `${rows[0]?.code} · ${rows[0]?.name}`
    const labelB = `${rows[1]?.code} · ${rows[1]?.name}`
    check('资源目录含 8 个地层键', rows.length === 8 && Boolean(keyA && keyB), rows.map(r => r.key).join(','))
    const initial = await styleSnapshot()
    check('初始表达方式为 8 层统一 Surface',
        checkMode3D(initial.scene, 'Surface') && initial.effective.every(item => item.mode === 'Surface'),
        compact(initial.effective.map(item => [item.key, item.mode])))
    check('初始 StyleEditor 在检查器中可见且目标为地层类别',
        initial.editor.exists && initial.editor.target === 'stratum' && initial.editor.mode === 'Surface',
        compact(initial.editor))
    await screenshot('01-initial-1920')

    // ==================== 1. 单层 A Wireframe → 全局 Surface With Edges ====================
    const targetA = await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    const aSelected = await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 5000 })
    check('界面选中单层 A', targetA === true && aSelected === 1 && await evaluate(`tree.target === ${JSON.stringify(keyA)}`),
        `${labelA} target=${await evaluate(`document.querySelector('.inspector-panel .style-editor')?.dataset.target`)}`)
    const wirePick = await chooseEditorMode('.inspector-panel .style-editor', 'Wireframe')
    const wireApplied = await poll(`pref.preferences.representation.objects?.[${JSON.stringify(keyA)}]?.mode === 'Wireframe' && rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.wireframe === true ? 1 : 0`, { timeout: 6000 })
    const afterSingleWire = await styleSnapshot()
    const wireEff = listMap(afterSingleWire.effective)
    const wire3D = listMap(afterSingleWire.scene)
    check('单层 A 设 Wireframe 仅影响 A',
        wirePick === true && wireApplied === 1 && wireEff[keyA].mode === 'Wireframe'
        && rows.slice(1).every(row => wireEff[row.key].mode === 'Surface')
        && mode3D(wire3D[keyA], 'Wireframe') && rows.slice(1).every(row => mode3D(wire3D[row.key], 'Surface')),
        compact({ pick: wirePick, a: wire3D[keyA], b: wire3D[keyB] }))
    check('单层 A 高亮：对象仅记录 mode/wireframe/edges 差异',
        JSON.stringify(afterSingleWire.rep.objects?.[keyA]) === JSON.stringify({ mode: 'Wireframe', wireframe: true, edges: false }),
        compact(afterSingleWire.rep.objects?.[keyA]))
    await screenshot('02-single-wireframe-1920')

    const targetCategory = await selectEditorTarget('.inspector-panel .style-editor', '地层 · 类别默认', true)
    const categorySelected = await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === 'stratum' ? 1 : 0`, { timeout: 5000 })
    check('界面切到「地层 · 类别默认」（全部）入口', targetCategory === true && categorySelected === 1)
    const swePick = await chooseEditorMode('.inspector-panel .style-editor', 'Surface With Edges')
    const sweApplied = await poll(`pref.preferences.representation.categories?.stratum?.mode === 'Surface With Edges' && rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.wireframe === false ? 1 : 0`, { timeout: 8000 })
    const afterGlobalSWE = await styleSnapshot()
    const sweEff = listMap(afterGlobalSWE.effective)
    const swe3D = listMap(afterGlobalSWE.scene)
    const staleModeFields = Object.entries(afterGlobalSWE.rep.objects ?? {})
        .filter(([key]) => key.startsWith('stratum:'))
        .filter(([, value]) => value && ['mode', 'wireframe', 'edges'].some(field => field in value))
    check('全局 Surface With Edges 覆盖单层 A：全部 8 层实际值一致',
        swePick === true && sweApplied === 1
        && rows.every(row => sweEff[row.key].mode === 'Surface With Edges' && sweEff[row.key].wireframe === false && sweEff[row.key].edges === true)
        && checkMode3D(afterGlobalSWE.scene, 'Surface With Edges'),
        compact({ pick: swePick, modes: afterGlobalSWE.effective.map(item => [item.key, item.mode]) }))
    check('全局操作后不残留单层 mode/wireframe/edges 覆盖',
        staleModeFields.length === 0 && !afterGlobalSWE.rep.objects?.[keyA],
        compact({ stale: staleModeFields, objects: afterGlobalSWE.rep.objects }))
    check('3D 八层均为 Surface With Edges（含 A 的旧 Wireframe 已清除）',
        rows.every(row => mode3D(swe3D[row.key], 'Surface With Edges')) && swe3D[keyA].wireframe === false && swe3D[keyA].edges === true,
        compact(afterGlobalSWE.scene.map(item => ({ key: item.key, wireframe: item.wireframe, edges: item.edges, count: item.edgeCount }))))
    const sweTargetA = await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    const sweUiA = await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const sweEditorA = await editorSnapshot()
    check('界面选中 A 时显示 Surface With Edges（与 3D/草稿一致）',
        sweTargetA === true && sweUiA === 1 && sweEditorA.mode === 'Surface With Edges' && sweEditorA.target === keyA,
        compact({ mode: sweEditorA.mode, target: sweEditorA.target }))
    await screenshot('03-global-surface-edges-1920')

    // ==================== 2. 全局后再单项 A Points → 仅 A 变；再全局 Feature Edges ====================
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const pointsPick = await chooseEditorMode('.inspector-panel .style-editor', 'Points')
    const pointsApplied = await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByName('representation-points')?.material?.size === 3 ? 1 : 0`, { timeout: 6000 })
    const afterSinglePoints = await styleSnapshot()
    const pointsEff = listMap(afterSinglePoints.effective)
    const points3D = listMap(afterSinglePoints.scene)
    check('全局后再单层 A 设 Points 仅 A 变，其余保持 Surface With Edges',
        pointsPick === true && pointsApplied === 1 && pointsEff[keyA].mode === 'Points'
        && rows.slice(1).every(row => pointsEff[row.key].mode === 'Surface With Edges')
        && mode3D(points3D[keyA], 'Points') && rows.slice(1).every(row => mode3D(points3D[row.key], 'Surface With Edges')),
        compact({ pick: pointsPick, a: points3D[keyA], b: points3D[keyB] }))
    await screenshot('04-single-points-1920')

    await selectEditorTarget('.inspector-panel .style-editor', '地层 · 类别默认', true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === 'stratum' ? 1 : 0`, { timeout: 4000 })
    const fePick = await chooseEditorMode('.inspector-panel .style-editor', 'Feature Edges')
    const feApplied = await poll(`pref.preferences.representation.categories?.stratum?.mode === 'Feature Edges' && rootOfKey(${JSON.stringify(keyA)})?.getObjectByName('representation-points') === undefined ? 1 : 0`, { timeout: 8000 })
    const afterGlobalFE = await styleSnapshot()
    const feEff = listMap(afterGlobalFE.effective)
    const fe3D = listMap(afterGlobalFE.scene)
    const staleModeAfterFE = Object.entries(afterGlobalFE.rep.objects ?? {})
        .filter(([key]) => key.startsWith('stratum:'))
        .filter(([, value]) => value && ['mode', 'wireframe', 'edges'].some(field => field in value))
    check('全局 Feature Edges 覆盖单层 A Points：全部 8 层变 Feature Edges',
        fePick === true && feApplied === 1
        && rows.every(row => feEff[row.key].mode === 'Feature Edges')
        && checkMode3D(afterGlobalFE.scene, 'Feature Edges'),
        compact({ pick: fePick, modes: afterGlobalFE.effective.map(item => [item.key, item.mode]) }))
    check('全局 Feature Edges 后单层 Points 覆盖已清空',
        staleModeAfterFE.length === 0 && !afterGlobalFE.rep.objects?.[keyA],
        compact({ stale: staleModeAfterFE, objects: afterGlobalFE.rep.objects }))
    check('3D 八层均无 Points 缓存并保留特征边',
        rows.every(row => mode3D(fe3D[row.key], 'Feature Edges') && !fe3D[row.key].points),
        compact(afterGlobalFE.scene.map(item => ({ key: item.key, points: item.points, edges: item.edges }))))
    await screenshot('05-global-feature-edges-1920')

    // ==================== 3. 界面保存 → 刷新恢复 ====================
    const revBeforeFirstSave = await evaluate('pref.revision')
    const dirtyBeforeSave = await evaluate('pref.hasUnsavedChanges')
    const saveClicked = await clickEditorButton('.inspector-panel .style-editor', '保存设置')
    const firstSaved = await poll(`pref.revision > ${Number(revBeforeFirstSave)} && !pref.saving && !pref.hasUnsavedChanges ? 1 : 0`, { timeout: 10000 })
    const savedRevision = await evaluate('pref.revision')
    const serverAfterFirstSave = await getPrefs(adminToken)
    const savedRep = serverAfterFirstSave.body?.data?.preferences?.representation ?? {}
    check('检查器「保存设置」将全局表示写入 Java',
        saveClicked === true && dirtyBeforeSave === true && firstSaved === 1 && savedRevision > revBeforeFirstSave,
        `rev ${revBeforeFirstSave} → ${savedRevision}`)
    check('Java 侧持久化类别默认 Feature Edges 且无单层 mode/wireframe/edges 残留',
        savedRep.categories?.stratum?.mode === 'Feature Edges'
        && !Object.entries(savedRep.objects ?? {}).some(([key, value]) => key.startsWith('stratum:') && value
            && ['mode', 'wireframe', 'edges'].some(field => field in value)),
        compact(savedRep))
    check('保存请求经 visual-preferences/me PUT', fatigue.preferencesPut >= 1, `PUT=${fatigue.preferencesPut}`)
    await screenshot('06-saved-feature-edges-1920')

    await send('Page.navigate', { url: PAGE })
    const reloadedFirst = await bootPage({ expectRevision: savedRevision })
    const afterReloadFirst = await styleSnapshot()
    const reloadFirstEff = listMap(afterReloadFirst.effective)
    const reloadFirst3D = listMap(afterReloadFirst.scene)
    check('刷新后按账号+版本恢复全局 Feature Edges',
        reloadedFirst === true && rows.every(row => reloadFirstEff[row.key].mode === 'Feature Edges')
        && checkMode3D(afterReloadFirst.scene, 'Feature Edges')
        && afterReloadFirst.rep.categories?.stratum?.mode === 'Feature Edges',
        compact({ rev: await evaluate('pref.revision'), modes: afterReloadFirst.effective.map(item => [item.key, item.mode]) }))
    const reloadedTargetA = await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    const reloadedEditorA = await editorSnapshot()
    check('刷新后界面选中 A 显示 Feature Edges 且对象无旧覆盖',
        reloadedTargetA === true && reloadedEditorA.mode === 'Feature Edges'
        && !afterReloadFirst.rep.objects?.[keyA],
        compact({ mode: reloadedEditorA.mode, override: afterReloadFirst.rep.objects?.[keyA] ?? null }))
    await screenshot('07-reloaded-feature-edges-1920')

    // ==================== 4. 颜色：单层 → 全局覆盖 → 再单层 ====================
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { color: '#12abef' })`)
    const colorSingle = await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.color?.getHexString() === '12abef' ? 1 : 0`, { timeout: 5000 })
    const colorSingleSnap = await styleSnapshot()
    const colorSingleEff = listMap(colorSingleSnap.effective)
    const colorSingle3D = listMap(colorSingleSnap.scene)
    check('单层 A 设表面颜色仅影响 A',
        colorSingle === 1 && colorSingleEff[keyA].color === '#12abef'
        && rows.slice(1).every(row => colorSingleEff[row.key].color !== '#12abef')
        && colorSingle3D[keyA].color === '12abef' && rows.slice(1).every(row => colorSingle3D[row.key].color !== '12abef'),
        compact({ a: colorSingle3D[keyA].color, b: colorSingle3D[keyB].color }))
    await evaluate(`pref.changeStyle('stratum', undefined, { color: '#3366cc' })`)
    const colorGlobal = await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.color?.getHexString() === '3366cc' ? 1 : 0`, { timeout: 5000 })
    const colorGlobalSnap = await styleSnapshot()
    const colorGlobalEff = listMap(colorGlobalSnap.effective)
    const colorGlobal3D = listMap(colorGlobalSnap.scene)
    check('全局设表面颜色覆盖单层 A：8 层实际颜色均为 #3366cc',
        colorGlobal === 1 && rows.every(row => colorGlobalEff[row.key].color === '#3366cc' && colorGlobal3D[row.key].color === '3366cc')
        && !('color' in (colorGlobalSnap.rep.objects?.[keyA] ?? {})) && !colorGlobalSnap.rep.objects?.[keyA],
        compact({ colors: colorGlobal3D && rows.map(row => [row.key, colorGlobal3D[row.key].color]) }))
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const colorEditorGlobal = await editorSnapshot()
    check('全局颜色后界面选中 A 色块与类别一致（rgb(51, 102, 204)）',
        colorEditorGlobal.swatches[0] === 'rgb(51, 102, 204)',
        compact(colorEditorGlobal.swatches))
    await screenshot('08-global-color-1920')
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { color: '#aa3366' })`)
    const colorSingleAfterGlobal = await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.color?.getHexString() === 'aa3366' ? 1 : 0`, { timeout: 5000 })
    const colorAfterSnap = await styleSnapshot()
    const colorAfter3D = listMap(colorAfterSnap.scene)
    check('全局后再单层 A 设颜色仅 A 变（#aa3366）',
        colorSingleAfterGlobal === 1 && colorAfter3D[keyA].color === 'aa3366'
        && rows.slice(1).every(row => colorAfter3D[row.key].color === '3366cc'),
        compact(rows.map(row => [row.key, colorAfter3D[row.key].color])))

    // ==================== 5. 透明度：单层 → 全局覆盖（不残留乘积）→ 再单层 ====================
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { opacity: 0.5 })`)
    const opacitySingle = await poll(`Math.abs(rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.opacity - 0.5) < 1e-6 ? 1 : 0`, { timeout: 5000 })
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const opacitySingleEditor = await editorSnapshot()
    const opacitySingleSnap = await styleSnapshot()
    const opacitySingleEff = listMap(opacitySingleSnap.effective)
    const opacitySingle3D = listMap(opacitySingleSnap.scene)
    check('单层 A 设不透明度 50% 仅影响 A',
        opacitySingle === 1 && near(opacitySingleEff[keyA].opacity, 0.5)
        && rows.slice(1).every(row => near(opacitySingleEff[row.key].opacity, 1))
        && near(opacitySingle3D[keyA].opacity, 0.5) && rows.slice(1).every(row => near(opacitySingle3D[row.key].opacity, 1)),
        compact({ a: opacitySingle3D[keyA].opacity, b: opacitySingle3D[keyB].opacity }))
    check('单层透明度界面实际读数 50%', opacitySingleEditor.text.includes('不透明度 50%'), opacitySingleEditor.text.replace(/\s+/g, ' ').slice(0, 160))
    await evaluate(`pref.changeStyle('stratum', undefined, { opacity: 0.8 })`)
    const opacityGlobal = await poll(`Math.abs(rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.opacity - 0.8) < 1e-6 ? 1 : 0`, { timeout: 5000 })
    const opacityGlobalSnap = await styleSnapshot()
    const opacityGlobalEff = listMap(opacityGlobalSnap.effective)
    const opacityGlobal3D = listMap(opacityGlobalSnap.scene)
    check('全局不透明度 80% 覆盖单层 A：8 层均为 80%（不残留 0.8×0.5=0.4）',
        opacityGlobal === 1 && rows.every(row => near(opacityGlobalEff[row.key].opacity, 0.8) && near(opacityGlobal3D[row.key].opacity, 0.8))
        && !('opacity' in (opacityGlobalSnap.rep.objects?.[keyA] ?? {})),
        compact({ opacities: rows.map(row => [row.key, opacityGlobal3D[row.key].opacity]) }))
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const opacityGlobalEditor = await editorSnapshot()
    check('全局不透明度后界面 A 无旧单项覆盖（实际 80%，不显示 40%）',
        opacityGlobalEditor.text.includes('不透明度 80%') && !opacityGlobalEditor.text.includes('不透明度 40%'),
        opacityGlobalEditor.text.replace(/\s+/g, ' ').slice(0, 200))
    await screenshot('09-global-opacity-1920')
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { opacity: 0.5 })`)
    const opacityAfter = await poll(`Math.abs(rootOfKey(${JSON.stringify(keyA)})?.getObjectByProperty('isMesh', true)?.material?.opacity - 0.4) < 1e-6 ? 1 : 0`, { timeout: 5000 })
    const opacityAfterSnap = await styleSnapshot()
    const opacityAfterEff = listMap(opacityAfterSnap.effective)
    const opacityAfter3D = listMap(opacityAfterSnap.scene)
    check('全局后再单层 A 设不透明度 50%：A=0.4，其余仍 0.8',
        opacityAfter === 1 && near(opacityAfterEff[keyA].opacity, 0.4) && near(opacityAfter3D[keyA].opacity, 0.4)
        && rows.slice(1).every(row => near(opacityAfter3D[row.key].opacity, 0.8)),
        compact({ a: opacityAfter3D[keyA].opacity, b: opacityAfter3D[keyB].opacity }))

    // ==================== 6. 其余同类全部操作：显隐 / 剖切 / 点大小 / 特征角 / 边线宽 / 边缘色 ====================
    // 显隐：单项先隐藏，再用资源树组标题眼睛（真实 UI）全局隐藏/显示，最后加载覆盖。
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { visible: false })`)
    await poll(`rootOfKey(${JSON.stringify(keyA)})?.visible === false ? 1 : 0`, { timeout: 4000 })
    const singleHideSnap = await styleSnapshot()
    check('单层 A 隐藏仅 A 不可见',
        !listMap(singleHideSnap.scene)[keyA].visible
        && rows.slice(1).every(row => listMap(singleHideSnap.scene)[row.key].visible === true),
        compact(singleHideSnap.scene.map(item => [item.key, item.visible])))
    const clickEye = () => evaluate(`(() => {
        const button = document.querySelector('[data-kind=stratum] header [data-eye]')
        if (!button) return false
        button.click(); return true
    })()`)
    const eyeClicked1 = await clickEye()
    await sleep(300)
    const eyeClicked2 = await clickEye()
    const visibilityVisible = await poll(`tree.rows.stratum.every(row => rootOf(row.id)?.visible === true) ? 1 : 0`, { timeout: 8000 })
    const visibilitySnap = await styleSnapshot()
    check('资源树组标题眼睛：全局隐藏覆盖单项，再次显示后 8 层全部可见且无 visible 残留',
        eyeClicked1 !== false && eyeClicked2 !== false && visibilityVisible === 1
        && checkMode3D(visibilitySnap.scene, 'Feature Edges')
        && rows.every(row => listMap(visibilitySnap.effective)[row.key].visible === true && listMap(visibilitySnap.scene)[row.key].visible === true)
        && !('visible' in (visibilitySnap.rep.objects?.[keyA] ?? {})),
        compact({ flags: await evaluateJson(`({ cat: pref.preferences.representation.categories?.stratum?.visible, objA: pref.preferences.representation.objects?.[${JSON.stringify(keyA)}] ?? null })`) }))

    // 剖切参与：单项 A 关，全局设 true 覆盖。
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { clip: false })`)
    await poll(`rootOfKey(${JSON.stringify(keyA)})?.userData?.clipParticipant === false ? 1 : 0`, { timeout: 4000 })
    await evaluate(`pref.changeStyle('stratum', undefined, { clip: true })`)
    const clipCovered = await poll(`tree.rows.stratum.every(row => rootOf(row.id)?.userData?.clipParticipant === true) ? 1 : 0`, { timeout: 6000 })
    const clipSnap = await styleSnapshot()
    check('全局「参与剖切」覆盖单层 A：8 层 clip 均为 true 且无残留',
        clipCovered === 1 && rows.every(row => listMap(clipSnap.effective)[row.key].clip === true && listMap(clipSnap.scene)[row.key].clip === true)
        && !('clip' in (clipSnap.rep.objects?.[keyA] ?? {})),
        compact(clipSnap.scene.map(item => [item.key, item.clip])))

    // 点大小：全局切 Points 后单项 A=11，再全局=6（3D Points 材质 size）。
    await evaluate(`pref.changeStyle('stratum', undefined, { mode: 'Points', wireframe: false, edges: false })`)
    await poll(`tree.rows.stratum.every(row => !!rootOf(row.id)?.getObjectByName('representation-points')) ? 1 : 0`, { timeout: 8000 })
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { pointSize: 11 })`)
    const pointSizeSingle = await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByName('representation-points')?.material?.size === 11 ? 1 : 0`, { timeout: 5000 })
    const pointSingleSnap = await styleSnapshot()
    const pointSingle3D = listMap(pointSingleSnap.scene)
    check('单层 A 点大小 11 仅 A 变，其余为默认 3',
        pointSizeSingle === 1 && pointSingle3D[keyA].pointSize === 11
        && rows.slice(1).every(row => pointSingle3D[row.key].pointSize === 3),
        compact(rows.map(row => [row.key, pointSingle3D[row.key].pointSize])))
    await evaluate(`pref.changeStyle('stratum', undefined, { pointSize: 6 })`)
    const pointSizeGlobal = await poll(`tree.rows.stratum.every(row => rootOf(row.id)?.getObjectByName('representation-points')?.material?.size === 6) ? 1 : 0`, { timeout: 8000 })
    const pointGlobalSnap = await styleSnapshot()
    check('全局点大小 6 覆盖单层 A：8 层 Points 材质 size 均为 6，无 object 残留',
        pointSizeGlobal === 1 && rows.every(row => listMap(pointGlobalSnap.effective)[row.key].pointSize === 6
            && listMap(pointGlobalSnap.scene)[row.key].pointSize === 6)
        && !('pointSize' in (pointGlobalSnap.rep.objects?.[keyA] ?? {})),
        compact(pointGlobalSnap.scene.map(item => [item.key, item.pointSize])))

    // 特征角：恢复 Feature Edges 后单项 A=85，再全局=5；A 边数应按 5° 重算并增多。
    await evaluate(`pref.changeStyle('stratum', undefined, { mode: 'Feature Edges', wireframe: false, edges: true })`)
    await poll(`tree.rows.stratum.every(row => !!rootOf(row.id)?.getObjectByName('feature-edges')) ? 1 : 0`, { timeout: 8000 })
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { featureAngle: 85 })`)
    const angleSingle = await poll(`pref.preferences.representation.objects?.[${JSON.stringify(keyA)}]?.featureAngle === 85 ? 1 : 0`, { timeout: 5000 })
    await sleep(500)
    const angle85Count = await evaluate(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByName('feature-edges')?.geometry?.instanceCount ?? 0`)
    await evaluate(`pref.changeStyle('stratum', undefined, { featureAngle: 5 })`)
    const angleGlobal = await poll(`tree.rows.stratum.every(row => repApi.resolveStyle(pref.preferences.representation, 'stratum', row.key).featureAngle === 5) ? 1 : 0`, { timeout: 8000 })
    await sleep(600)
    const angleSnap = await styleSnapshot()
    const angle5Count = listMap(angleSnap.scene)[keyA].edgeCount
    check('全局特征角 5° 覆盖单层 A=85°：8 层实际特征角均 5°，A 边数按新角度增多',
        angleSingle === 1 && angleGlobal === 1
        && rows.every(row => listMap(angleSnap.effective)[row.key].featureAngle === 5)
        && !('featureAngle' in (angleSnap.rep.objects?.[keyA] ?? {}))
        && angle5Count > angle85Count,
        `edgeCount A: ${angle85Count} → ${angle5Count}`)

    // 边线宽 / 边缘颜色：单项 A 特殊值 → 全局覆盖。
    await evaluate(`pref.changeStyle('stratum', ${JSON.stringify(keyA)}, { lineWidth: 5, edgeColor: '#ff0000' })`)
    await poll(`rootOfKey(${JSON.stringify(keyA)})?.getObjectByName('feature-edges')?.material?.linewidth === 5 ? 1 : 0`, { timeout: 5000 })
    await evaluate(`pref.changeStyle('stratum', undefined, { lineWidth: 2, edgeColor: '#00ff88' })`)
    const edgeCovered = await poll(`tree.rows.stratum.every(row => {
        const material = rootOf(row.id)?.getObjectByName('feature-edges')?.material
        return material?.linewidth === 2 && material?.color?.getHexString() === '00ff88'
    }) ? 1 : 0`, { timeout: 8000 })
    const edgeSnap = await styleSnapshot()
    check('全局边线宽 2 / 边缘色 #00ff88 覆盖单层 A：8 层 3D 与解析值一致，无残留',
        edgeCovered === 1 && rows.every(row => listMap(edgeSnap.effective)[row.key].lineWidth === 2
            && listMap(edgeSnap.effective)[row.key].edgeColor.toLowerCase() === '#00ff88'
            && listMap(edgeSnap.scene)[row.key].lineWidth === 2
            && listMap(edgeSnap.scene)[row.key].edgeColor === '00ff88')
        && !('lineWidth' in (edgeSnap.rep.objects?.[keyA] ?? {}))
        && !('edgeColor' in (edgeSnap.rep.objects?.[keyA] ?? {})),
        compact(edgeSnap.scene.map(item => ({ key: item.key, lineWidth: item.lineWidth, edgeColor: item.edgeColor }))))
    await screenshot('10-other-fields-global-1920')

    // ==================== 7. 重置类别（全局）清除全部单层覆盖 ====================
    await selectEditorTarget('.inspector-panel .style-editor', '地层 · 类别默认', true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === 'stratum' ? 1 : 0`, { timeout: 4000 })
    const resetClicked = await clickEditorButton('.inspector-panel .style-editor', '重置类别')
    const resetApplied = await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === 'stratum' && !pref.preferences.representation.categories?.stratum && !Object.keys(pref.preferences.representation.objects ?? {}).some(key => key.startsWith('stratum:')) ? 1 : 0`, { timeout: 8000 })
    await sleep(350)
    const resetSnap = await styleSnapshot()
    check('「重置类别」清除类别默认与全部地层对象覆盖，8 层回到默认 Surface',
        resetClicked === true && resetApplied === 1 && rows.every(row => listMap(resetSnap.effective)[row.key].mode === 'Surface')
        && checkMode3D(resetSnap.scene, 'Surface'),
        compact(resetSnap.rep))

    // ==================== 8. 标量着色 / 透明度映射的类别默认（全部地层）同样覆盖对象覆盖 ====================
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'burialDepth', ramp: 'plasma', rangeMode: 'locked', min: 0, max: 500, bins: 0, unit: 'm' }, ${JSON.stringify(keyA)}); true`)
    const scalarObjectWritten = await evaluate(`!!pref.preferences.scalarColoring?.objects?.[${JSON.stringify(keyA)}]`)
    await evaluate(`__geomine.preferences.setScalar({ attribute: 'elevation', ramp: 'turbo', rangeMode: 'auto', bins: 0, unit: 'm' }); true`)
    const scalarGlobal = await evaluateJson(`(() => ({
        objects: pref.preferences.scalarColoring?.objects ?? {},
        category: pref.preferences.scalarColoring?.category,
        a: repApi.resolveScalarRule(pref.preferences.scalarColoring, ${JSON.stringify(keyA)}),
    }))()`)
    check('标量着色类别默认（全部地层）操作清除对象覆盖',
        scalarObjectWritten === true && Object.keys(scalarGlobal.objects).length === 0
        && scalarGlobal.a.attribute === 'elevation' && scalarGlobal.category.attribute === 'elevation',
        compact({ scalarObjectWritten, objects: scalarGlobal.objects, a: scalarGlobal.a.attribute }))
    await evaluate(`__geomine.preferences.setOpacity({ enabled: true, attribute: 'burialDepth', min: 0, max: 500, lowOpacity: 0.2, highOpacity: 1, mode: 'linear' }, ${JSON.stringify(keyA)}); true`)
    const opacityObjectWritten = await evaluate(`!!pref.preferences.opacityMapping?.objects?.[${JSON.stringify(keyA)}]`)
    await evaluate(`__geomine.preferences.setOpacity({ enabled: false, attribute: 'burialDepth', min: 0, max: 0, lowOpacity: 0.15, highOpacity: 1, mode: 'linear' }); true`)
    const opacityGlobalState = await evaluateJson(`(() => ({
        objects: pref.preferences.opacityMapping?.objects ?? {},
        category: pref.preferences.opacityMapping?.category,
        a: repApi.resolveOpacityRule(pref.preferences.opacityMapping, ${JSON.stringify(keyA)}),
    }))()`)
    check('透明度映射类别默认（全部地层）操作清除对象覆盖',
        opacityObjectWritten === true && Object.keys(opacityGlobalState.objects).length === 0
        && opacityGlobalState.a.enabled === false && opacityGlobalState.category.enabled === false,
        compact({ opacityObjectWritten, objects: opacityGlobalState.objects, a: opacityGlobalState.a.enabled }))
    await evaluate(`__geomine.preferences.resetScalar(null); __geomine.preferences.resetOpacity(null); true`)
    await sleep(400)

    // ==================== 9. 构造最终组合：全局值 + 后续单项覆盖，保存/刷新校验 ====================
    await evaluate(`(() => {
        pref.changeStyle('stratum', undefined, {
            mode: 'Feature Edges', wireframe: false, edges: true, color: '#3366cc', opacity: 0.8,
            clip: true, visible: true, edgeColor: '#00ff88', lineWidth: 2, pointSize: 6, featureAngle: 5,
        })
        pref.changeStyle('stratum', ${JSON.stringify(keyA)}, {
            color: '#aa3366', opacity: 0.5, mode: 'Points', wireframe: false, edges: false,
        })
        return true
    })()`)
    const finalDraft = await styleSnapshot()
    const finalDraftEff = listMap(finalDraft.effective)
    const finalDraft3D = listMap(finalDraft.scene)
    check('全局后再单项覆盖组合正确：A 为 Points/#aa3366/0.4，其余为 Feature Edges/全局色/0.8',
        finalDraftEff[keyA].mode === 'Points' && finalDraftEff[keyA].color === '#aa3366' && near(finalDraftEff[keyA].opacity, 0.4)
        && rows.slice(1).every(row => finalDraftEff[row.key].mode === 'Feature Edges'
            && finalDraftEff[row.key].color === '#3366cc' && near(finalDraftEff[row.key].opacity, 0.8))
        && mode3D(finalDraft3D[keyA], 'Points') && finalDraft3D[keyA].pointSize === 6 && finalDraft3D[keyA].pointColor === 'aa3366'
        && finalDraft3D[keyA].color === 'aa3366' && near(finalDraft3D[keyA].opacity, 0.4)
        && rows.slice(1).every(row => mode3D(finalDraft3D[row.key], 'Feature Edges')
            && finalDraft3D[row.key].edgeColor === '00ff88' && finalDraft3D[row.key].lineWidth === 2
            && finalDraft3D[row.key].color === '3366cc' && near(finalDraft3D[row.key].opacity, 0.8)),
        compact({
            cat: finalDraft.rep.categories?.stratum,
            objA: finalDraft.rep.objects?.[keyA],
            a: finalDraft3D[keyA] && { mode: finalDraftEff[keyA].mode, color: finalDraft3D[keyA].color, opacity: finalDraft3D[keyA].opacity, pointSize: finalDraft3D[keyA].pointSize },
            b: { mode: finalDraftEff[keyB].mode, color: finalDraft3D[keyB].color, opacity: finalDraft3D[keyB].opacity },
        }))
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const finalEditorA = await editorSnapshot()
    check('最终状态界面 A：Points / 实际 40% / 色块 #aa3366 / 数值 [2,6,5]',
        finalEditorA.mode === 'Points' && finalEditorA.text.includes('不透明度 40%')
        && finalEditorA.swatches[0] === 'rgb(170, 51, 102)'
        && JSON.stringify(finalEditorA.numbers) === JSON.stringify([2, 6, 5])
        && finalEditorA.switches.visible === true && finalEditorA.switches.clip === true,
        compact({ mode: finalEditorA.mode, numbers: finalEditorA.numbers, swatches: finalEditorA.swatches, switches: finalEditorA.switches }))
    await screenshot('11-final-draft-1920')

    const revBeforeFinalSave = await evaluate('pref.revision')
    const finalSaveClicked = await clickEditorButton('.inspector-panel .style-editor', '保存设置')
    const finalSaved = await poll(`pref.revision > ${Number(revBeforeFinalSave)} && !pref.saving && !pref.hasUnsavedChanges ? 1 : 0`, { timeout: 10000 })
    const finalRevision = await evaluate('pref.revision')
    const serverFinal = await getPrefs(adminToken)
    const savedFinalRep = serverFinal.body?.data?.preferences?.representation ?? {}
    const savedStratumOverrideKeys = Object.keys(savedFinalRep.objects ?? {}).filter(key => key.startsWith('stratum:'))
    check('最终组合显式保存到 Java（revision 推进）',
        finalSaveClicked === true && finalSaved === 1 && finalRevision > revBeforeFinalSave,
        `rev ${revBeforeFinalSave} → ${finalRevision}`)
    const savedObjectA = savedFinalRep.objects?.[keyA] ?? {}
    check('Java 持久化：类别全局值完整，仅 A 保留 color/opacity/mode 单项覆盖',
        savedFinalRep.categories?.stratum?.mode === 'Feature Edges'
        && savedFinalRep.categories?.stratum?.color === '#3366cc'
        && near(savedFinalRep.categories?.stratum?.opacity, 0.8)
        && savedFinalRep.categories?.stratum?.edgeColor?.toLowerCase() === '#00ff88'
        && savedFinalRep.categories?.stratum?.lineWidth === 2
        && savedFinalRep.categories?.stratum?.pointSize === 6
        && savedFinalRep.categories?.stratum?.featureAngle === 5
        && JSON.stringify(savedStratumOverrideKeys) === JSON.stringify([keyA])
        && Object.keys(savedObjectA).sort().join(',') === ['color', 'edges', 'mode', 'opacity', 'wireframe'].sort().join(',')
        && savedObjectA.color === '#aa3366' && near(savedObjectA.opacity, 0.5)
        && savedObjectA.mode === 'Points' && savedObjectA.wireframe === false && savedObjectA.edges === false,
        compact({ keys: savedStratumOverrideKeys, objA: savedObjectA, cat: savedFinalRep.categories?.stratum }))
    await screenshot('12-final-saved-1920')

    // 切账号隔离（REST 只读）：editor-e2e 不应看到 admin 的保存状态。
    const otherPrefs = await getPrefs(otherToken)
    const otherRep = otherPrefs.body?.data?.preferences?.representation ?? {}
    check('切账号隔离：editor-e2e 读取同版本个人配置不含 admin 的表达方式覆盖',
        otherPrefs.status === 200 && otherRep.categories?.stratum?.mode !== 'Feature Edges'
        && !otherRep.objects?.[keyA],
        compact({ revision: otherPrefs.body?.data?.revision, rep: otherRep }))

    // 刷新恢复最终状态。
    await send('Page.navigate', { url: PAGE })
    const reloadedFinal = await bootPage({ expectRevision: finalRevision })
    const afterReloadFinal = await styleSnapshot()
    const reloadFinalEff = listMap(afterReloadFinal.effective)
    const reloadFinal3D = listMap(afterReloadFinal.scene)
    check('刷新后恢复最终全局值 + A 单项覆盖（界面/解析/3D 一致）',
        reloadedFinal === true
        && reloadFinalEff[keyA].mode === 'Points' && reloadFinalEff[keyA].color === '#aa3366' && near(reloadFinalEff[keyA].opacity, 0.4)
        && rows.slice(1).every(row => reloadFinalEff[row.key].mode === 'Feature Edges'
            && reloadFinalEff[row.key].color === '#3366cc' && near(reloadFinalEff[row.key].opacity, 0.8)
            && reloadFinalEff[row.key].edgeColor.toLowerCase() === '#00ff88'
            && reloadFinalEff[row.key].lineWidth === 2 && reloadFinalEff[row.key].pointSize === 6
            && reloadFinalEff[row.key].featureAngle === 5)
        && mode3D(reloadFinal3D[keyA], 'Points') && reloadFinal3D[keyA].pointSize === 6
        && reloadFinal3D[keyA].color === 'aa3366' && near(reloadFinal3D[keyA].opacity, 0.4)
        && rows.slice(1).every(row => mode3D(reloadFinal3D[row.key], 'Feature Edges')
            && reloadFinal3D[row.key].edgeColor === '00ff88' && reloadFinal3D[row.key].lineWidth === 2
            && reloadFinal3D[row.key].color === '3366cc' && near(reloadFinal3D[row.key].opacity, 0.8)),
        compact({ a: reloadFinal3D[keyA] && { mode: reloadFinalEff[keyA].mode, color: reloadFinal3D[keyA].color, opacity: reloadFinal3D[keyA].opacity }, b: { mode: reloadFinalEff[keyB].mode, color: reloadFinal3D[keyB].color, opacity: reloadFinal3D[keyB].opacity } }))
    const finalReloadTargetA = await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    const finalReloadEditorA = await editorSnapshot()
    check('刷新后界面 A 仍显示单项覆盖 Points / 40% / #aa3366',
        finalReloadTargetA === true && finalReloadEditorA.mode === 'Points'
        && finalReloadEditorA.text.includes('不透明度 40%')
        && finalReloadEditorA.swatches[0] === 'rgb(170, 51, 102)',
        compact({ mode: finalReloadEditorA.mode, swatches: finalReloadEditorA.swatches, text: finalReloadEditorA.text.replace(/\s+/g, ' ').slice(0, 150) }))

    // ==================== 10. 设置模态框共用语义（全局操作 + 取消恢复）====================
    await evaluate(`document.querySelector('.tb-icon[title="设置"]')?.click()`)
    const dialogOpened = await poll(`document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 15000 })
    await poll(`document.querySelector('.ws-nav button') ? 1 : 0`, { timeout: 10000 })
    await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.ws-nav button')].find(el => (el.textContent || '').includes('显示 / 表示方式'))
        btn?.click(); return true
    })()`)
    const dialogEditorReady = await poll(`document.querySelector('.workspace-settings .style-editor') ? 1 : 0`, { timeout: 8000 })
    const dialogScope = '.workspace-settings .style-editor'
    const dialogCategory = await selectEditorTarget(dialogScope, '地层 · 类别默认', true)
    const dialogModePick = await chooseEditorMode(dialogScope, 'Wireframe')
    const dialogChanged = await poll(`pref.preferences.representation.categories?.stratum?.mode === 'Wireframe' && repApi.resolveStyle(pref.preferences.representation, 'stratum', ${JSON.stringify(keyA)}).mode === 'Wireframe' && !('mode' in (pref.preferences.representation.objects?.[${JSON.stringify(keyA)}] ?? {})) ? 1 : 0`, { timeout: 8000 })
    check('设置模态框全局 Wireframe 同样覆盖单层 A 的 Points 覆盖',
        dialogOpened === 1 && dialogEditorReady === 1 && dialogCategory === true && dialogModePick === true && dialogChanged === 1,
        compact({
            opened: dialogOpened, ready: dialogEditorReady, category: dialogCategory, modePick: dialogModePick, changed: dialogChanged,
            cat: await evaluateJson(`pref.preferences.representation.categories?.stratum ?? null`),
            objA: await evaluateJson(`pref.preferences.representation.objects?.[${JSON.stringify(keyA)}] ?? null`),
        }))
    await screenshot('13-dialog-global-wireframe-1920')
    const cancelClicked = await evaluate(`(() => {
        const button = [...document.querySelectorAll('.workspace-settings .el-dialog__footer button, .workspace-settings .ws-footer button')]
            .find(el => (el.textContent || '').trim().includes('取消'))
        if (!button) return false
        button.click(); return true
    })()`)
    const dialogClosed = await poll(`!document.querySelector('.workspace-settings') ? 1 : 0`, { timeout: 8000 })
    const afterCancel = await styleSnapshot()
    check('取消设置模态框后恢复已保存的全局 Feature Edges + A Points 覆盖',
        cancelClicked === true && dialogClosed === 1
        && afterCancel.rep.categories?.stratum?.mode === 'Feature Edges'
        && afterCancel.rep.objects?.[keyA]?.mode === 'Points'
        && listMap(afterCancel.effective)[keyA].mode === 'Points'
        && rows.slice(1).every(row => listMap(afterCancel.effective)[row.key].mode === 'Feature Edges')
        && await evaluate('!pref.hasUnsavedChanges && pref.revision === ' + Number(finalRevision)),
        compact({ cat: afterCancel.rep.categories?.stratum?.mode, objA: afterCancel.rep.objects?.[keyA] }))
    await screenshot('14-after-dialog-cancel-1920')

    // ==================== 11. 切版本隔离 ====================
    await evaluate(`__geomine.setVersion(${JSON.stringify(OTHER_VERSION_ID)})`)
    const versionSwitched = await poll(`__geomine.context().versionId === ${JSON.stringify(OTHER_VERSION_ID)} && !pref.loading && pref.revision === ${Number(v8Baseline.revision)} ? 1 : 0`, { timeout: 30000 })
    const v8Rep = await evaluateJson('repState()')
    check('切版本到 v8：上下文、revision 与个人表达方式独立（不继承 v7 全局值/单层覆盖）',
        versionSwitched === 1
        && v8Rep.categories?.stratum?.mode !== 'Feature Edges'
        && !v8Rep.objects?.[keyA]
        && JSON.stringify(v8Rep) === JSON.stringify(v8Baseline.representation),
        compact({ rev: await evaluate('pref.revision'), rep: v8Rep, baseline: v8Baseline }))

    // ==================== 12. 1280×800 布局与截图 ====================
    await send('Page.navigate', { url: PAGE })
    await bootPage({ expectRevision: finalRevision })
    await setViewport(1280, 800)
    const layout1280 = await evaluateJson(`(() => ({
        documentOverflowX: document.documentElement.scrollWidth > innerWidth,
        editor: Boolean(document.querySelector('.inspector-panel .style-editor')),
        editorWidth: document.querySelector('.inspector-panel')?.clientWidth ?? 0,
        canvases: document.querySelectorAll('.scene-canvas canvas').length,
        errors: [],
    }))()`)
    await selectEditorTarget('.inspector-panel .style-editor', labelA, true)
    await poll(`document.querySelector('.inspector-panel .style-editor')?.dataset.target === ${JSON.stringify(keyA)} ? 1 : 0`, { timeout: 4000 })
    const editor1280 = await editorSnapshot()
    const snap1280 = await styleSnapshot()
    check('1280×800 无横向溢出，界面/3D 仍一致显示全局值 + A 单项覆盖',
        layout1280.documentOverflowX === false && layout1280.editor === true && layout1280.canvases >= 1
        && editor1280.mode === 'Points' && editor1280.text.includes('不透明度 40%')
        && mode3D(listMap(snap1280.scene)[keyA], 'Points')
        && listMap(snap1280.effective)[keyA].color === '#aa3366',
        compact(layout1280))
    await screenshot('15-final-1280')

    // 恢复为默认个人配置，避免污染后续回归。
    const latest = await getPrefs(adminToken)
    const restored = await putPrefs(adminToken, latest.body.data.revision, DEFAULT_PREFS, latest.etag)
    check('验收结束恢复默认个人配置', restored.status === 200, `status=${restored.status}`)

    const passed = checks.filter(item => item.ok).length
    const evidence = {
        generatedAt: new Date().toISOString(),
        base: BASE, java: JAVA, projectId: PROJECT_ID, versionId: VERSION_ID,
        viewports: ['1920x1080', '1280x800'],
        passed, total: checks.length,
        failed: checks.filter(item => !item.ok).map(item => item.name),
        screenshots,
        checks,
    }
    writeFileSync(path.join(OUT_DIR, 'representation-override-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\nP7 表达方式全局覆盖: ${passed}/${checks.length} checks passed`)
    process.exitCode = passed === checks.length ? 0 : 1
} catch (error) {
    console.error('[FATAL]', error)
    writeFileSync(path.join(OUT_DIR, 'representation-override-evidence.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), error: String(error), checks, screenshots,
    }, null, 2))
    process.exitCode = 1
} finally {
    try {
        if (adminToken) {
            const latest = await getPrefs(adminToken)
            if (latest.status === 200 && latest.body?.data?.revision > 0) {
                await putPrefs(adminToken, latest.body.data.revision, DEFAULT_PREFS, latest.etag)
            }
        }
    } catch { /* 尽力恢复 */ }
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
