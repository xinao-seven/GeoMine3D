/**
 * 场景整合验证（2026-12 权威口径）：
 *
 * 1. 辅助模型一键加载：正式 12-04 合并浏览模型 + QA 运行时巷道/工作面，
 *    三个开关独立显隐；
 * 2. 轴向三轴剖切封口面：X/Z 竖直面与 Y 水平面都要生成 cap polygon，
 *    不再依赖“带内部面”的合并模型（正式包没有该产物）；
 * 3. 剖面填充面与轴向剖切互斥：开启填充面后轴向剖切自动关闭、封口面释放。
 *
 * 运行前置：
 * - GeoMine3D dev server 在 5173（npm run dev）；
 * - Python 后端在 8000，且项目已导入正式 12-04 包并用
 *   POST /projects/<id>/auxiliary-models 导入 QA 巷道/工作面。
 *   （本次验证项目 ID 通过环境变量 VERIFY_PROJECT 指定）
 *
 * 产物：docs/scene-integration-captures/ 下 4 张 PNG。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9347
const BASE = process.env.VERIFY_BASE || 'http://localhost:5173'
const PROJECT = process.env.VERIFY_PROJECT || '74ff92c3-f241-4341-acef-6ef56cf1fd09'
const PAGE = `${BASE}/workspace/${PROJECT}?remote=1`
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'scene-integration-captures')

const failures = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1600,1000', 'about:blank'],
    { stdio: 'ignore' })

let ws, msgId = 0
const pending = new Map()
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 30000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const value = await evaluate(expr)
        if (value) return value
        await sleep(interval)
    }
    return null
}

async function saveCanvasCapture(name) {
    const dataUrl = await evaluate(`__geomine.capture({ background: '#0b0f0c', pixelRatio: 1.5 })`)
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
        check(`截图 ${name}`, false, 'capture 未返回 PNG dataURL')
        return
    }
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'))
    check(`截图 ${name}`, true, `${OUT_DIR}/${name}.png`)
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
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
    await send('Page.navigate', { url: PAGE })
    check('远程控制桥就绪', await poll(`typeof window.__geomine === 'object' ? 1 : 0`) === 1)

    // ---------- 1) 辅助模型一键加载 ----------
    const auxBar = await poll(`document.querySelector('.auxiliary-bar') ? 1 : 0`)
    check('资源面板出现辅助模型一键入口', auxBar === 1)
    const clicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.aux-head button')]
            .find(b => (b.textContent || '').includes('一键加载'))
        if (!btn) return false
        btn.click()
        return true
    })()`)
    check('点击一键加载', clicked === true)

    const auxReady = await poll(`(() => {
        const models = __geomine.info().models
        const types = models.map(m => m.type)
        const hasCombined = models.some(m => m.name.includes('完整地层模型'))
        return (hasCombined && types.includes('roadway') && types.includes('workingface')) ? JSON.stringify(models) : 0
    })()`, { timeout: 120000 })
    const auxModels = auxReady ? JSON.parse(auxReady) : []
    check('合并地层 + 巷道 + 工作面已加载', auxModels.length >= 3,
        auxModels.map(m => `${m.type}:${m.name}`).join(' | '))

    const combined = auxModels.find(m => m.name.includes('完整地层模型'))
    check('合并模型是正式 12-04 版本（非旧 hybrid5 5 层）',
        Boolean(combined) && !combined.name.includes('20×'), combined?.name ?? '—')

    // 封口面口径：正式包合并模型 8 个 mesh（L01/L02/U04F1…L07），
    // GLTF 场景根是 world 包一层，因此递归统计 mesh 而不是只看直接子节点。
    const combinedMeshes = await evaluateJson(`(() => {
        const model = __geomine.handles.modelManager.getModel(${JSON.stringify(combined?.id ?? '')})
        if (!model) return []
        const names = []
        model.object.traverse(child => { if (child.isMesh) names.push(child.name) })
        return names
    })()`)
    check('合并模型含正式包 8 个对象', combinedMeshes.length === 8, `meshes=${combinedMeshes.join(',')}`)
    check('合并模型对象名 = 正式包编码（无旧包 L03/L04/L05）',
        ['L01', 'L02', 'U04F1', 'U04F2', 'U04F3', 'C22', 'L06', 'L07']
            .every(code => combinedMeshes.includes(code)),
        combinedMeshes.join(','))

    await evaluate(`__geomine.setView({ azimuth: 35, elevation: 25, distanceFactor: 1.15 })`)
    await sleep(500)
    await saveCanvasCapture('auxiliary-overlay')

    // 巷道/工作面在井下，被合并地层包住；隐藏合并模型单独取证一次
    await evaluate(`__geomine.handles.store.setModelVisible(${JSON.stringify(combined.id)}, false)`)
    await sleep(500)
    await evaluate(`__geomine.setView({ azimuth: 35, elevation: 12, distanceFactor: 0.95 })`)
    await sleep(500)
    await saveCanvasCapture('auxiliary-roadway-workingface')
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 70, distanceFactor: 1.0 })`)
    await sleep(500)
    await saveCanvasCapture('auxiliary-workingface-top')
    await evaluate(`__geomine.handles.store.setModelVisible(${JSON.stringify(combined.id)}, true)`)
    await sleep(300)

    // ---------- 2) 三个开关独立显隐 ----------
    // Vue watcher 在下一拍才把 modelVisibility 落到 object.visible，脚本要等一拍
    const toggleRaw = await evaluate(`(async () => {
        const store = __geomine.handles.store
        const manager = __geomine.handles.modelManager
        const model = manager.getModel(${JSON.stringify(combined.id)})
        const tick = () => new Promise(resolve => setTimeout(resolve, 80))
        store.setModelVisible(${JSON.stringify(combined.id)}, false)
        await tick()
        const hidden = model.object.visible === false
        store.setModelVisible(${JSON.stringify(combined.id)}, true)
        await tick()
        const shown = model.object.visible === true
        return JSON.stringify({ hidden, shown })
    })()`)
    const toggleResult = JSON.parse(toggleRaw)
    check('合并地层开关独立隐藏/恢复', toggleResult.hidden && toggleResult.shown,
        JSON.stringify(toggleResult))
    const auxSwitchCount = await evaluate(`document.querySelectorAll('.aux-row .el-switch').length`)
    check('辅助模型行提供独立显隐开关', auxSwitchCount >= 3, `switches=${auxSwitchCount}`)

    // ---------- 3) 轴向剖切封口面（X 竖直面） ----------
    await evaluate(`__geomine.enableClip({ axis: 'x', position: 0, keepLower: true })`)
    const capX = await poll(`(() => {
        const info = __geomine.axialCap.info()
        return info && info.built && info.triangleCount > 0 ? JSON.stringify(info) : 0
    })()`, { timeout: 60000 })
    const capXInfo = capX ? JSON.parse(capX) : null
    check('X 轴剖切生成封口面', Boolean(capXInfo), capXInfo
        ? `layers=${capXInfo.layerCount} triangles=${capXInfo.triangleCount} buildMs=${capXInfo.buildMs.toFixed(1)}`
        : '超时')
    check('封口面覆盖正式包 8 个对象', capXInfo?.layerCount === 8, `layerCount=${capXInfo?.layerCount}`)
    check('封口面三角形数量合理（非空且不过量）',
        Boolean(capXInfo) && capXInfo.triangleCount > 100 && capXInfo.triangleCount < 200000,
        `triangles=${capXInfo?.triangleCount}`)
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 10, distanceFactor: 0.55 })`)
    await sleep(600)
    await saveCanvasCapture('axial-clip-cap-x')

    // ---------- 4) 水平剖切封口面（Y = 高程） ----------
    const previousBuildId = capXInfo?.buildId ?? 0
    await evaluate(`__geomine.enableClip({ axis: 'y', position: -50, keepLower: false })`)
    // 等待一次“新平面”的构建，避免读到上一个轴线留下的 stats
    const capY = await poll(`(() => {
        const info = __geomine.axialCap.info()
        return info && info.built && info.buildId > ${previousBuildId} && info.triangleCount > 0
            ? JSON.stringify(info) : 0
    })()`, { timeout: 60000 })
    const capYInfo = capY ? JSON.parse(capY) : null
    check('Y 轴（水平面）剖切生成封口面', Boolean(capYInfo), capYInfo
        ? `layers=${capYInfo.layerCount} triangles=${capYInfo.triangleCount} buildMs=${capYInfo.buildMs.toFixed(1)}`
        : '超时')
    await evaluate(`__geomine.setView({ azimuth: 35, elevation: 45, distanceFactor: 1.05 })`)
    await sleep(600)
    await saveCanvasCapture('axial-clip-cap-y')

    // ---------- 5) 剖面填充面与轴向剖切互斥 ----------
    await evaluate(`__geomine.section.enable(true)`)
    const sectionReady = await poll(`(() => {
        const info = __geomine.section.info()
        return info.enabled && info.built && info.built.objectCount >= 8 ? JSON.stringify(info) : 0
    })()`, { timeout: 90000 })
    const sectionInfo = sectionReady ? JSON.parse(sectionReady) : null
    check('剖面填充面在 Python 项目下构建成功', Boolean(sectionInfo),
        sectionInfo ? `objects=${sectionInfo.objectCount} rings=${sectionInfo.ringCount}` : '超时')
    check('开启填充面后轴向剖切自动关闭',
        await evaluate(`__geomine.handles.clipTool.isEnabled() === false`))
    check('开启填充面后封口面释放',
        await evaluate(`(() => { const i = __geomine.axialCap.info(); return !i || i.built === false })()`))
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 12, distanceFactor: 0.7 })`)
    await sleep(600)
    await saveCanvasCapture('section-fill-mutual-exclusion')

    // 关闭填充面，确认不泄漏
    await evaluate(`__geomine.section.enable(false)`)
    await sleep(1200)

    console.log(`\n${failures.length ? `失败 ${failures.length} 项：${failures.join('；')}` : '全部验证通过。'}`)
    process.exitCode = failures.length ? 1 : 0
} catch (error) {
    console.error('[FATAL]', error)
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
