/**
 * 第五章 V2 · P2 三轴剖切验收
 * （移植 verify-scene-integration 的轴向封口/互斥断言到 Java V2 工作台）。
 *
 * 覆盖：
 * 1. 工程 X/Y/Z 三轴各自：滑块/工程坐标输入往返后平面相同；
 * 2. 翻保留侧确实裁另一半（法向取反）；封口三角形非零且覆盖 8 层；
 * 3. 重置释放剖切与封口；网格对齐位置（200 m 的整数倍）不退化；
 * 4. 与 P1 勘探线剖面互斥：任一顺序开启都只剩一个活动裁切平面。
 *
 * 前置：Java 18080（project 7 / version 7）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-v2-clip.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.V2_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.V2_CDP_PORT || 9363)
const BASE = process.env.V2_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.V2_PROJECT_ID || '7'
const VERSION_ID = process.env.V2_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p2')
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`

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

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 180)}`)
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
async function clickModule(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
async function clickTask(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.task-item')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
const SET_INPUT = `(input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
}`

/** 工程轴 → 场景轴 + 工程坐标换算（与 ClipPanel.vue 同一口径） */
const AXES = {
    x: {
        world: 'x',
        toWorld: (value, origin, scale) => value - origin.x,
        toEngineering: (value, origin, scale) => origin.x + value,
    },
    y: {
        world: 'z',
        toWorld: (value, origin, scale) => origin.y - value,
        toEngineering: (value, origin, scale) => origin.y - value,
    },
    z: {
        world: 'y',
        toWorld: (value, origin, scale) => (value - origin.z) * scale,
        toEngineering: (value, origin, scale) => origin.z + value / scale,
    },
}

async function planeSnapshot() {
    return evaluateJson(`(() => {
        const plane = __geomine.handles.clipTool.getPlane()
        return {
            normal: { x: plane.normal.x, y: plane.normal.y, z: plane.normal.z },
            constant: plane.constant,
            position: __geomine.handles.clipTool.getPosition(),
            keepLower: __geomine.handles.clipTool.getKeepLower(),
        }
    })()`)
}
function samePlane(a, b, tol = 1e-6) {
    return a && b
        && Math.abs(a.constant - b.constant) <= tol
        && Math.abs(a.normal.x - b.normal.x) <= tol
        && Math.abs(a.normal.y - b.normal.y) <= tol
        && Math.abs(a.normal.z - b.normal.z) <= tol
}
async function waitCap(afterBuildId = 0, timeout = 90000) {
    return poll(`(() => {
        const info = __geomine.axialCap.info()
        return info && info.built && info.buildId > ${afterBuildId} && info.triangleCount > 0
            ? JSON.stringify(info) : 0
    })()`, { timeout })
}
async function clickAxis(axis) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.clip-panel .axis-tabs button')]
            .find(el => (el.textContent || '').trim().startsWith(${JSON.stringify(axis.toUpperCase())}))
        if (!btn) return false
        btn.click()
        return true
    })()`)
}
async function setEngineeringPosition(value) {
    const before = await evaluate('__geomine.handles.clipTool.getPosition()')
    const set = await evaluate(`(() => {
        const input = document.querySelector('.clip-panel input[aria-label="剖切位置"]')
        if (!input) return false
        const setInput = ${SET_INPUT}
        setInput(input, ${JSON.stringify(String(value))})
        return true
    })()`)
    if (!set) return false
    // el-input-number 的 v-model 在 input 事件后更新；等世界位置真正变化。
    const changed = await poll(`Math.abs(__geomine.handles.clipTool.getPosition() - (${before})) > 1e-9 ? 1 : 0`, { timeout: 8000 })
    return Boolean(changed)
}
async function clickKeep(label) {
    return evaluate(`(() => {
        const radio = [...document.querySelectorAll('.clip-panel .el-radio-button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!radio) return false
        radio.querySelector('input')?.click()
        return true
    })()`)
}
async function clickReset() {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.clip-panel .el-button')]
            .find(el => (el.textContent || '').trim() === '重置')
        if (!btn) return false
        btn.click()
        return true
    })()`)
}

try {
    await sleep(1500)
    const tabs = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    ws = new WebSocket(tabs.find(item => item.type === 'page').webSocketDebuggerUrl)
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
    await send('Page.navigate', { url: PAGE })
    await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })

    const origin = await evaluateJson('__geomine.info().origin')
    const verticalScale = await evaluate('__geomine.info().verticalScale')
    check('工程原点与显示倍率就绪', Boolean(origin) && verticalScale > 0,
        origin ? `${origin.x.toFixed(2)}, ${origin.y.toFixed(2)}, ${origin.z.toFixed(2)} · ${verticalScale}×` : 'null')

    await clickModule('分析')
    await sleep(300)
    await clickTask('实时三轴剖切')
    await sleep(500)
    check('剖切右栏挂载', await evaluate(`Boolean(document.querySelector('.clip-panel'))`))

    // 选择剖切任务会启用剖切；若未启用则用可见开关打开，并断言开关状态与引擎一致。
    let clipOn = await evaluate('__geomine.handles.clipTool.isEnabled() ? 1 : 0')
    if (!clipOn) {
        await evaluate(`(() => {
            const input = document.querySelector('.clip-panel input[aria-label="启用剖切平面"]')
                || document.querySelector('.clip-panel .el-switch input')
            input?.click()
        })()`)
        clipOn = await poll(`__geomine.handles.clipTool.isEnabled() ? 1 : 0`, { timeout: 8000 })
    }
    const switchChecked = await evaluate(`document.querySelector('.clip-panel input[aria-label="启用剖切平面"]')?.getAttribute('aria-checked') === 'true'`)
    check('可见开关状态与剖切引擎一致', clipOn === 1 && switchChecked === true,
        `enabled=${clipOn} checked=${switchChecked}`)

    const axisReports = []
    for (const axis of ['x', 'y', 'z']) {
        const def = AXES[axis]
        const clickedAxis = await clickAxis(axis)
        await sleep(500)
        const activeWorldAxis = await evaluate('__geomine.handles.store.toolState.clipAxis')
        check(`工程 ${axis.toUpperCase()} 轴映射场景 ${def.world.toUpperCase()} 轴`, clickedAxis === true && activeWorldAxis === def.world,
            `clipAxis=${activeWorldAxis}`)

        const baseWorld = axis === 'x' ? 120 : axis === 'y' ? 80 : 25
        // 面板对高程轴保留 2 位小数、平面轴 3 位；先按同一精度取整，往返才可比。
        const axisPrecision = axis === 'z' ? 2 : 3
        const baseEngineering = Number(def.toEngineering(baseWorld, origin, verticalScale).toFixed(axisPrecision))
        const buildIdBefore = (await evaluateJson('__geomine.axialCap.info()'))?.buildId ?? 0
        const built = await setEngineeringPosition(baseEngineering)
        const cap = await waitCap(buildIdBefore)
        await sleep(350)
        const capInfo = await evaluateJson('__geomine.axialCap.info()')
        check(`${axis.toUpperCase()} 轴封口非零并覆盖 8 层`,
            Boolean(capInfo) && capInfo.triangleCount > 0 && capInfo.layerCount === 8,
            capInfo ? `layers=${capInfo.layerCount} loops=${capInfo.loopCount} tris=${capInfo.triangleCount}` : '未生成')

        const planeBase = await planeSnapshot()
        const displayed = await evaluate(`document.querySelector('.clip-panel input[aria-label="剖切位置"]')?.value || ''`)
        check(`${axis.toUpperCase()} 轴工程坐标输入生效`,
            Boolean(built) && Math.abs(planeBase.position - def.toWorld(baseEngineering, origin, verticalScale)) < 1e-3,
            `display=${displayed} world=${planeBase.position?.toFixed(3)}`)

        // 往返：移到 +150 m 再回原值，平面必须相同
        const movedEngineering = Number((baseEngineering + 150).toFixed(axisPrecision))
        const moved = await setEngineeringPosition(movedEngineering)
        await sleep(300)
        const restored = await setEngineeringPosition(baseEngineering)
        await sleep(300)
        const planeRestored = await planeSnapshot()
        check(`${axis.toUpperCase()} 轴位置往返后平面相同`,
            Boolean(moved && restored) && samePlane(planeBase, planeRestored, 1e-5),
            `Δconstant=${Math.abs(planeBase.constant - planeRestored.constant).toExponential(2)}`)

        // 翻保留侧：法向取反（工程 Y 走符号翻转映射）
        await clickKeep('正向 ≥')
        await sleep(350)
        const planePositive = await planeSnapshot()
        await clickKeep('负向 ≤')
        await sleep(350)
        const planeNegative = await planeSnapshot()
        const dot = planePositive.normal.x * planeNegative.normal.x
            + planePositive.normal.y * planeNegative.normal.y
            + planePositive.normal.z * planeNegative.normal.z
        check(`${axis.toUpperCase()} 轴翻保留侧裁另一半`, dot < -0.999,
            `normal·normal=${dot.toFixed(6)}`)

        // 回到正向，供截图/后续轴复验
        await clickKeep('正向 ≥')
        await sleep(250)
        axisReports.push({ axis, capInfo, planeBase, planeRestored, dot })
        if (axis === 'x') await screenshot('07-clip-x')
    }

    // 网格对齐（200 m 整数倍世界坐标）不退化
    const gridWorld = Math.round(120 / 200) * 200
    await clickAxis('x')
    await sleep(300)
    const gridBuildBefore = (await evaluateJson('__geomine.axialCap.info()'))?.buildId ?? 0
    await setEngineeringPosition(AXES.x.toEngineering(gridWorld, origin, verticalScale))
    const gridCap = await waitCap(gridBuildBefore)
    await sleep(350)
    const gridInfo = await evaluateJson('__geomine.axialCap.info()')
    check('网格对齐位置（200 m 整数倍）封口不退化',
        Boolean(gridInfo) && gridInfo.triangleCount > 0,
        gridInfo ? `loops=${gridInfo.loopCount} tris=${gridInfo.triangleCount}` : '未生成')

    // 重置释放
    const resetClicked = await clickReset()
    await sleep(500)
    const released = await evaluateJson(`(() => ({
        enabled: __geomine.handles.clipTool.isEnabled(),
        cap: __geomine.axialCap.info(),
    }))()`)
    check('重置释放剖切与封口',
        resetClicked === true && released.enabled === false && (!released.cap || released.cap.built === false),
        JSON.stringify({ enabled: released.enabled, built: released.cap?.built }))

    // ==================== P1 互斥（两个顺序） ====================
    // 顺序 A：先开轴切，再开勘探线填充面 → 轴切关闭、封口释放
    await evaluate(`__geomine.enableClip({ axis: 'x', position: 100, keepLower: true })`)
    await poll(`__geomine.handles.clipTool.isEnabled() ? 1 : 0`, { timeout: 8000 })
    await evaluate(`__geomine.section.enable(true)`)
    await poll(`__geomine.section.info().built && __geomine.section.info().built.objectCount === 8 ? 1 : 0`, { timeout: 60000 })
    const afterSection = await evaluateJson(`(() => ({
        clip: __geomine.handles.clipTool.isEnabled(),
        section: __geomine.section.info().enabled,
        cap: __geomine.axialCap.info(),
    }))()`)
    check('先轴切后剖面：轴切关闭且封口释放',
        afterSection.clip === false && afterSection.section === true && (!afterSection.cap || afterSection.cap.built === false),
        JSON.stringify({ clip: afterSection.clip, section: afterSection.section, cap: afterSection.cap?.built }))

    // 顺序 B：填充面开启时开轴切 → 填充面关闭，轴切唯一
    await evaluate(`__geomine.enableClip({ axis: 'y', position: 20, keepLower: false })`)
    await poll(`__geomine.handles.clipTool.isEnabled() ? 1 : 0`, { timeout: 8000 })
    await sleep(600)
    const afterClip = await evaluateJson(`(() => ({
        clip: __geomine.handles.clipTool.isEnabled(),
        section: __geomine.section.info().enabled,
        built: __geomine.section.info().built,
    }))()`)
    check('填充面开启时开轴切：填充面关闭且只剩一个裁切面',
        afterClip.clip === true && afterClip.section === false && afterClip.built === null,
        JSON.stringify(afterClip))

    const capAfterClip = await poll(`(() => {
        const info = __geomine.axialCap.info()
        return info && info.built && info.triangleCount > 0 ? JSON.stringify(info) : 0
    })()`, { timeout: 30000 })
    check('互斥后轴切封口仍可生成', Boolean(capAfterClip),
        capAfterClip || JSON.stringify(await evaluateJson(`(() => {
            const plane = __geomine.handles.clipTool.getPlane()
            const models = __geomine.handles.modelManager.getAllModels().filter(m => m.type === 'stratum')
            return {
                cap: __geomine.axialCap.info(),
                clipEnabled: __geomine.handles.clipTool.isEnabled(),
                custom: __geomine.handles.clipTool.isCustomActive(),
                plane: { normal: plane.normal.toArray(), constant: plane.constant },
                capEnabled: __geomine.handles.store.clipCapEnabled,
                stratum: models.map(m => ({ id: m.id, visible: m.object.visible, parent: Boolean(m.object.parent?.visible) })),
            }
        })()`)))

    // ==================== 证据 ====================
    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        page: PAGE,
        origin,
        verticalScale,
        axisReports,
        gridInfo,
        released,
        afterSection,
        afterClip,
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'clip-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) console.error('失败项：', failures.map(item => item.name).join(' | '))
    process.exitCode = failures.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT_DIR, 'clip-evidence.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
