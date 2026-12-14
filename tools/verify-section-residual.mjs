/**
 * 勘探线残留回归：关闭勘探线（含右侧「3D 填充开关」直接 v-model 路径）后，
 * 再关闭主模型显示，场景中不得残留剖面填充、剖面线、透明剖面片、端点手柄或裁剪平面。
 *
 * 运行：node tools/verify-section-residual.mjs
 * 证据：docs/v2-borehole-fix/section-residual/（截图、scene-before/after.json、RESULT.json）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.SR_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.SR_CDP_PORT || 9349)
const BASE = process.env.SR_BASE || 'http://localhost:5185'
const PAGE = `${BASE}/workspace/7?version=7&remote=1`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'v2-borehole-fix', 'section-residual')
mkdirSync(OUT, { recursive: true })

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1920,1080', '--force-device-scale-factor=1',
    '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise(resolve => pending.set(id, resolve))
}
const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAsyncJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))
async function poll(expression, { timeout = 60000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try { if (await evaluate(expression)) return true } catch { /* page switching */ }
        await sleep(interval)
    }
    return false
}
async function canvasShot(name) {
    const url = await evaluate(`__geomine.capture({ background: '#0b0f0c', pixelRatio: 1 })`)
    writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'))
    return { name, url }
}
async function pageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(shot.data, 'base64'))
    return `docs/v2-borehole-fix/section-residual/${name}.png`
}

/** 场景级不变量：剖面对象、线管理器、裁剪平面、GPU 资源、模型可见性 */
const sceneState = `(() => {
    const h = __geomine.handles
    const sectionObjects = []
    h.sceneManager.scene.traverse(o => {
        const name = String(o.name || '')
        if (name === '__section_fill_root__' || name === '__section_line_root__' ||
            name.startsWith('section_fill_') || o.userData?.sectionLineVisual) {
            sectionObjects.push({ name, type: o.type, visible: o.visible, parent: o.parent?.name || '' })
        }
    })
    const line = __geomine.section.line()
    const stats = __geomine.section.info()
    const renderer = h.rendererManager.renderer
    const modelMaterials = []
    for (const model of h.modelManager.getAllModels()) {
        model.object.traverse(o => {
            if (!o.material) return
            const list = Array.isArray(o.material) ? o.material : [o.material]
            for (const m of list) modelMaterials.push(m.clippingPlanes?.length || 0)
        })
    }
    return {
        sectionObjects,
        sectionEnabled: h.sectionStore?.enabled === true,
        built: Boolean(stats.built),
        objectCount: stats.objectCount,
        ringCount: stats.ringCount,
        line: line ? { active: line.active, handleCount: line.handleCount,
            planeVisible: line.planeVisible, clipMaterialCount: line.clipMaterialCount } : null,
        modelsVisible: h.modelManager.getAllModels().map(m => ({ type: m.type, visible: m.object.visible })),
        stratumHidden: h.modelManager.getModelsByType('stratum').every(m => !m.object.visible),
        modelClipPlaneCounts: modelMaterials,
        maxModelClipPlanes: modelMaterials.reduce((n, v) => Math.max(n, v), 0),
        memory: { ...renderer.info.memory },
        render: { ...renderer.info.render },
        sectionProfile: document.querySelectorAll('.section-profile').length,
        sectionChart: document.querySelectorAll('.section-profile .profile-chart canvas').length,
        selectedType: h.store.selectedObject?.type ?? null,
    }
})()`

/** 两张 canvas PNG 的逐像素差（背景、网格、相机完全一致时应为 0） */
const pixelDiff = `(async () => {
    const load = async url => {
        const blob = await (await fetch(url)).blob()
        const bitmap = await createImageBitmap(blob)
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width; canvas.height = bitmap.height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(bitmap, 0, 0)
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height)
    }
    const a = await load(window.__residualBaseline)
    const b = await load(window.__residualAfter)
    let diffPixels = 0, maxDelta = 0, nonBackground = 0
    for (let i = 0; i < a.data.length; i += 4) {
        const d = Math.abs(a.data[i]-b.data[i]) + Math.abs(a.data[i+1]-b.data[i+1]) + Math.abs(a.data[i+2]-b.data[i+2])
        if (d > 0) { diffPixels += 1; if (d > maxDelta) maxDelta = d }
        if (a.data[i+3] > 8 && (a.data[i] > 20 || a.data[i+1] > 20 || a.data[i+2] > 20)) nonBackground += 1
    }
    return { width: a.width, height: a.height, totalPixels: a.width * a.height,
        diffPixels, maxDelta, nonBackground }
})()`

async function clickModule(label) {
    return evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')]
            .find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
        if (!btn) return false; btn.click(); return true
    })()`)
}
async function toggleTool(toolId) {
    return evaluate(`(() => {
        const root = document.querySelector('[data-testid="tool-switch-${toolId}"]')
        const target = root?.querySelector('.el-switch') || root
        if (!target) return false; target.click(); return true
    })()`)
}
async function toggleMainModelEye() {
    await clickModule('模型')
    await sleep(500)
    const ok = await evaluate(`(() => {
        const btn = document.querySelector('[data-kind=stratum] header [data-eye]')
        if (!btn) return false; btn.click(); return true
    })()`)
    await poll(`__geomine.handles.modelManager.getModelsByType('stratum').length === 8`)
    return ok
}

try {
    await sleep(1600)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message.result)
            pending.delete(message.id)
        }
    }
    await send('Page.enable'); await send('Runtime.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: PAGE })
    check('工作台与三维桥就绪', await poll(`typeof window.__geomine === 'object'`))
    check('首屏 8 地层加载完成', await poll(`document.querySelectorAll('.resource-row.is-loaded').length === 8`))
    await sleep(1000)
    await evaluate(`(async () => {
        window.__pref = (await import('/src/stores/visualPreferencesStore.ts')).useVisualPreferencesStore()
        return true
    })()`)

    // 先开启再关闭一次勘探线，消除 buildSectionFill 移除网格对像素基线的影响。
    await clickModule('分析'); await sleep(400)
    await toggleTool('section')
    await poll(`__geomine.section.info().built && __geomine.section.info().objectCount === 8`)
    await toggleTool('section')
    await poll(`!__geomine.section.info().enabled && !__geomine.section.info().built`)

    // 基线：主模型关闭、无勘探线。
    await toggleMainModelEye()
    check('基线：主模型关闭', await poll(`(() => {
        const h = __geomine.handles
        return h.modelManager.getModelsByType('stratum').every(m => !m.object.visible) &&
            __pref.preferences.representation.categories.stratum?.visible === false
    })()`))
    await sleep(600)
    const baselineState = await evaluateJson(sceneState)
    const baselineShot = await canvasShot('00-baseline-model-hidden')
    await evaluate(`window.__residualBaseline = ${JSON.stringify(baselineShot.url)}`)

    // 路径 A：右侧「3D 填充开关」直接关闭（原 bug 的入口）。
    await toggleMainModelEye()
    await clickModule('分析'); await sleep(400)
    await toggleTool('section')
    await poll(`__geomine.section.info().built && __geomine.section.info().objectCount === 8`)
    check('开启后存在剖面填充与剖面线', await evaluate(`(() => {
        const s = __geomine.handles.sceneManager.scene
        let fill = 0, line = 0
        s.traverse(o => { if (o.name === '__section_fill_root__') fill += 1; if (o.name === '__section_line_root__') line += 1 })
        return fill === 1 && line === 1
    })()`))
    const switchClicked = await evaluate(`(() => {
        const sw = document.querySelector('[aria-label="3D 填充开关"] .el-switch') ||
            document.querySelector('[aria-label="3D 填充开关"]')
        if (!sw) return false; sw.click(); return true
    })()`)
    check('右侧「3D 填充开关」可点击关闭', switchClicked === true)
    check('关闭填充后立刻无剖面对象', await poll(`(() => {
        const h = __geomine.handles
        if (h.sectionStore.enabled) return false
        let n = 0
        h.sceneManager.scene.traverse(o => {
            if (o.name === '__section_fill_root__' || o.name === '__section_line_root__' ||
                String(o.name).startsWith('section_fill_') || o.userData?.sectionLineVisual) n += 1
        })
        return n === 0
    })()`, { timeout: 10000 }))
    const fillOffState = await evaluateJson(sceneState)
    check('路径 A：填充面/线框/手柄/裁剪全部释放',
        fillOffState.sectionObjects.length === 0 && fillOffState.line?.active === false &&
        fillOffState.line?.handleCount === 0 && fillOffState.line?.planeVisible === false &&
        fillOffState.line?.clipMaterialCount === 0 && fillOffState.maxModelClipPlanes === 0,
        JSON.stringify({ objects: fillOffState.sectionObjects.length, line: fillOffState.line,
            maxClip: fillOffState.maxModelClipPlanes }))
    check('路径 A：2D 剖面图按 P5-1 约定保留', fillOffState.sectionChart === 1)
    await pageShot('01-fill-switch-off')

    await toggleMainModelEye()
    check('路径 A：关闭主模型后无任何剖面残留', await poll(`(() => {
        const h = __geomine.handles
        let n = 0
        h.sceneManager.scene.traverse(o => {
            if (o.name === '__section_fill_root__' || o.name === '__section_line_root__' ||
                String(o.name).startsWith('section_fill_') || o.userData?.sectionLineVisual) n += 1
        })
        return n === 0 && h.modelManager.getModelsByType('stratum').every(m => !m.object.visible)
    })()`))
    await sleep(700)
    const afterA = await evaluateJson(sceneState)
    const afterAShot = await canvasShot('02-fill-switch-off-model-hidden')
    await evaluate(`window.__residualAfter = ${JSON.stringify(afterAShot.url)}`)
    const diffA = await evaluateAsyncJson(pixelDiff)
    check('路径 A：与基线逐像素一致（无剖面残留）',
        diffA.diffPixels === 0 && diffA.maxDelta === 0, JSON.stringify(diffA))
    check('路径 A：GPU 几何/纹理数回到基线',
        afterA.memory.geometries === baselineState.memory.geometries &&
        afterA.memory.textures === baselineState.memory.textures,
        `${JSON.stringify(baselineState.memory)} → ${JSON.stringify(afterA.memory)}`)

    // 路径 B：左侧工具总开关关闭，再关主模型；要求环数据/2D 图也释放。
    await toggleMainModelEye()
    await clickModule('分析'); await sleep(400)
    await toggleTool('section')
    await poll(`__geomine.section.info().built && __geomine.section.info().objectCount === 8`)
    await toggleTool('section')
    check('路径 B：工具关闭后环数据/填充/2D 图全部释放', await poll(`(() => {
        const h = __geomine.handles
        const i = __geomine.section.info()
        return !i.enabled && !i.built && i.objectCount === 0 &&
            document.querySelectorAll('.section-profile').length === 0
    })()`, { timeout: 30000 }))
    const toolOffState = await evaluateJson(sceneState)
    check('路径 B：线管理器失活且无裁剪',
        toolOffState.sectionObjects.length === 0 && toolOffState.line?.active === false &&
        toolOffState.line?.clipMaterialCount === 0 && toolOffState.maxModelClipPlanes === 0,
        JSON.stringify(toolOffState.line))
    await toggleMainModelEye()
    await sleep(700)
    const afterB = await evaluateJson(sceneState)
    const afterBShot = await canvasShot('03-tool-off-model-hidden')
    await evaluate(`window.__residualAfter = ${JSON.stringify(afterBShot.url)}`)
    const diffB = await evaluateAsyncJson(pixelDiff)
    check('路径 B：与基线逐像素一致（无剖面残留）',
        diffB.diffPixels === 0 && diffB.maxDelta === 0, JSON.stringify(diffB))
    check('路径 B：GPU 几何/纹理数回到基线',
        afterB.memory.geometries === baselineState.memory.geometries &&
        afterB.memory.textures === baselineState.memory.textures,
        `${JSON.stringify(baselineState.memory)} → ${JSON.stringify(afterB.memory)}`)
    check('选中对象不是残留的剖面填充', afterA.selectedType !== 'section-fill' && afterB.selectedType !== 'section-fill')

    const result = {
        page: PAGE, viewport: [1920, 1080], capturedAt: new Date().toISOString(),
        baseline: baselineState, fillSwitchOff: fillOffState, afterFillSwitchOffModelHidden: afterA,
        toolOff: toolOffState, afterToolOffModelHidden: afterB,
        pixelDiffA: diffA, pixelDiffB: diffB,
        checks,
    }
    writeFileSync(path.join(OUT, 'RESULT.json'), JSON.stringify(result, null, 2))
    const failed = checks.filter(item => !item.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    process.exitCode = failed.length ? 1 : 0
} catch (error) {
    console.error('残留回归脚本异常：', error)
    writeFileSync(path.join(OUT, 'RESULT.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
