/**
 * P4 正式版模拟沉陷场验收（真机 project 7 / version 7）。
 *
 * 覆盖：
 * 1. Java 场清单驱动入口能力：8 对象 / 344047 顶点 / 4 阶段 / dataKind=simulated；
 * 2. 启用后 GPU 绑定 8 个对象（RGBA32F 位移纹理），阶段 0/3/6/12 只改 uniform；
 * 3. 同机位切基线/当前：基线关闭位移与着色，position 校验和恒定；
 * 4. |dz| 色带、图例与曲线读数都是真实米，界面标注“模拟数据 · 非实测”；
 * 5. 沿当前勘探线采样：B—B′ 12,800 m 与重画短线，曲线含方向/阶段/里程/来源；
 * 6. 退出沉陷释放纹理、移除 aSettleUv 并恢复原材质；
 * 7. 1920×1080 / 1280×800 两档截图；浏览器零静态沉陷目录请求。
 *
 * 前置：Java 18080（project 7 / version 7 已登记沉陷场）+ `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-settlement-formal.mjs
 * 证据：docs/v2-p4/
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P4_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P4_CDP_PORT || 9372)
const BASE = process.env.P4_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.P4_PROJECT_ID || '7'
const VERSION_ID = process.env.P4_VERSION_ID || '7'
const FIELD_ID = process.env.P4_FIELD_ID || '1'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p4')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail: String(detail) })
    return Boolean(ok)
}
function near(a, b, tol = 1e-6) { return Number.isFinite(a) && Math.abs(a - b) <= tol }
const sha = buffer => createHash('sha256').update(buffer).digest('hex')

mkdirSync(OUT_DIR, { recursive: true })

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { settlement: [], staticSettlement: [], all: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) {
        throw new Error(`eval failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 200)}`)
    }
    return result.result?.value
}
const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
async function poll(expression, { timeout = 60000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression)
            if (value) return value
        } catch { /* 导航/重载期间 */ }
        await sleep(interval)
    }
    return null
}
async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    const buffer = Buffer.from(shot.data, 'base64')
    writeFileSync(path.join(OUT_DIR, `${name}.png`), buffer)
    return { name, sha256: sha(buffer), bytes: buffer.length }
}
async function screenshotCanvas(name) {
    const rect = await evaluateJson(`(() => {
        const el = document.querySelector('.scene canvas')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height }
    })()`)
    if (!rect) throw new Error(`未找到场景 canvas: ${name}`)
    const shot = await send('Page.captureScreenshot', {
        format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 },
    })
    const buffer = Buffer.from(shot.data, 'base64')
    writeFileSync(path.join(OUT_DIR, `${name}.png`), buffer)
    return { name, sha256: sha(buffer), bytes: buffer.length }
}
async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}

const POSITION_CHECKSUM = `(() => {
    const mm = __geomine.handles.modelManager
    let sum = 0, count = 0, settleUv = 0
    for (const model of mm.getAllModels().filter(m => m.type === 'stratum')) {
        model.object.traverse(child => {
            if (!child.isMesh || !child.geometry) return
            const attr = child.geometry.getAttribute('position')
            if (!attr) return
            count += attr.count
            const a = attr.array
            for (let i = 0; i < a.length; i += 97) sum += a[i]
            if (child.geometry.getAttribute('aSettleUv')) settleUv += 1
        })
    }
    return { sum: Math.round(sum * 1e6) / 1e6, count, settleUv }
})()`

const SETTLE_INFO = '__geomine.settlement.info()'
const SETTLE_STAGE = stage => `__geomine.settlement.set({ stage: ${stage} })`
const SETTLE_BASELINE = value => `__geomine.settlement.set({ baseline: ${value} })`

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
            network.all.push(url)
            if (url.includes('/settlement-fields/')) network.settlement.push(url)
            if (url.includes('/static/models/settlement') || url.includes('formal_8obj')) {
                network.staticSettlement.push(url)
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    // ==================== 1. 工作台与真实能力 ====================
    await setViewport(1920, 1080)
    await send('Page.navigate', { url: `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1` })
    const ready = await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof __geomine === 'object' ? 1 : 0`, { timeout: 45000 })
    check('V2 工作台与远程桥就绪', ready === 1, await evaluate('location.pathname + location.search'))
    const eight = await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    check('8 个正式地层对象已加载', eight === 1, `models=${await evaluate('__geomine.info().models.length')}`)
    const capability = await poll(`__geomine.settlement.info().capability === 'ready' ? 1 : 0`, { timeout: 60000 })
    check('Java 场清单驱动入口为可用', capability === 1, JSON.stringify(await evaluateJson(SETTLE_INFO)))
    const info0 = await evaluateJson(SETTLE_INFO)
    check('场名 / 阶段 / 对象 / 顶点与登记一致',
        info0.fieldName === 'formal_8obj_pim_v1' && info0.stageCount === 4
        && info0.boundLayers === 0 && info0.dataKind === 'simulated',
        JSON.stringify({ field: info0.fieldName, stages: info0.stageCount, dataKind: info0.dataKind }))
    const fieldMeta = await evaluateJson(`(() => {
        const s = __geomine.handles.settlementStore
        return { fieldName: s.fieldName, stageCount: s.stages.length, max: s.maxSubsidenceM,
                 capability: s.capability, gpu: s.gpuState }
    })()`)
    check('入口能力与 GPU 浮点纹理可用', fieldMeta.capability === 'ready' && fieldMeta.gpu === 'supported',
        JSON.stringify(fieldMeta))

    // 分析模块 → 沉陷页签：入口不再是 P4 占位，且强制显示模拟数据水印
    const moduleClicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.module-rail button')].find(el => el.textContent.includes('分析'))
        if (!btn) return false
        btn.click(); return true
    })()`)
    check('左侧模块导航含「分析」', moduleClicked === true)
    await sleep(500)
    const taskClicked = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.task-item')].find(el => el.textContent.includes('沉陷对比'))
        if (!item) return false
        item.click(); return true
    })()`)
    check('左侧「分析 → 沉陷对比」入口可点击', taskClicked === true)
    await sleep(600)
    const panelText = await evaluate(`document.querySelector('.settlement-panel')?.innerText || ''`)
    check('右侧沉陷面板出现且标注模拟数据·非实测',
        panelText.includes('模拟数据') && panelText.includes('非实测'), panelText.slice(0, 80))
    check('入口不再显示 P4 占位', !panelText.includes('P4') && !(await evaluate(
        `[...document.querySelectorAll('.task-item')].some(el => el.textContent.includes('沉陷对比') && el.textContent.includes('P4'))`)))

    // ==================== 2. 启用 GPU 场 ====================
    const beforeEnable = await evaluateJson(POSITION_CHECKSUM)
    const texturesBefore = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.textures')
    const shotBefore = await screenshotCanvas('01-before-settlement-canvas-1920')
    await evaluate('__geomine.settlement.enable(true)')
    const bound = await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 120000 })
    const infoBound = await evaluateJson(SETTLE_INFO)
    check('启用后绑定 8 个对象', bound === 1, JSON.stringify({
        boundLayers: infoBound.boundLayers, boundVertices: infoBound.boundVertices,
    }))
    check('绑定 344047 个顶点', infoBound.boundVertices === 344047, String(infoBound.boundVertices))
    check('GPU 位移纹理 8 份 / 约 22.5 MB',
        infoBound.gpu?.meshes === 8 && infoBound.gpu?.bytes > 20 * 1024 * 1024,
        JSON.stringify(infoBound.gpu))
    const texturesOn = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.textures')
    check('启用后纹理数增加（位移常驻显存）', texturesOn >= texturesBefore + 8,
        `${texturesBefore} → ${texturesOn}`)
    const stage0 = await evaluateJson(POSITION_CHECKSUM)
    check('GPU 路径不改写基线 position', stage0.sum === beforeEnable.sum,
        `${beforeEnable.sum} / ${stage0.sum}`)

    // ==================== 3. 阶段与同机位 ====================
    const camera0 = await evaluateJson('__geomine.info().camera')
    await evaluate(SETTLE_STAGE(0))
    await sleep(800)
    const shotStage0 = await screenshotCanvas('02-stage0-canvas-1920')
    await evaluate(SETTLE_STAGE(1))
    await sleep(800)
    const shotStage1 = await screenshotCanvas('03-stage3-canvas-1920')
    await evaluate(SETTLE_STAGE(2))
    await sleep(800)
    const shotStage2 = await screenshotCanvas('04-stage6-canvas-1920')
    await evaluate(SETTLE_STAGE(3))
    await sleep(900)
    const shotStage3 = await screenshotCanvas('05-stage12-canvas-1920')
    check('0/3/6/12 月四张画面哈希不同',
        new Set([shotStage0.sha256, shotStage1.sha256, shotStage2.sha256, shotStage3.sha256]).size === 4,
        [shotStage0, shotStage1, shotStage2, shotStage3].map(s => s.sha256.slice(0, 8)).join(' / '))
    const camera3 = await evaluateJson('__geomine.info().camera')
    check('阶段切换保持同机位',
        near(camera0.position[0], camera3.position[0], 0.001)
        && near(camera0.position[1], camera3.position[1], 0.001)
        && near(camera0.target[0], camera3.target[0], 0.001))
    const info3 = await evaluateJson(SETTLE_INFO)
    check('12 月阶段最大 |dz| 约 3.906 m（真实米）', near(info3.stageMaxSubsidenceM, 3.90597, 1e-4),
        String(info3.stageMaxSubsidenceM))
    check('阶段切换不改写 position', (await evaluateJson(POSITION_CHECKSUM)).sum === beforeEnable.sum)

    // ==================== 4. 基线/当前同机位 ====================
    await evaluate(SETTLE_BASELINE(true))
    await sleep(800)
    const shotBaseline = await screenshotCanvas('06-baseline-canvas-1920')
    const infoBaseline = await evaluateJson(SETTLE_INFO)
    check('基线开关关闭位移与着色', infoBaseline.baselineCompare === true && infoBaseline.appliedMaxDz === 0,
        JSON.stringify({ baseline: infoBaseline.baselineCompare, applied: infoBaseline.appliedMaxDz }))
    check('基线与当前阶段画面不同', shotBaseline.sha256 !== shotStage3.sha256)
    await evaluate(SETTLE_BASELINE(false))
    await sleep(900)
    const shotRestored = await screenshotCanvas('07-stage12-again-canvas-1920')
    check('关闭基线后回到当前阶段画面', shotRestored.sha256 === shotStage3.sha256,
        `${shotRestored.sha256.slice(0, 8)} / ${shotStage3.sha256.slice(0, 8)}`)

    // ==================== 5. 沿勘探线曲线 ====================
    const sampleButton = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.settlement-panel button')]
        const target = buttons.find(btn => btn.textContent.includes('沿当前勘探线采样'))
        if (!target) return false
        target.click(); return true
    })()`)
    check('面板提供「沿当前勘探线采样」按钮', sampleButton === true)
    const profileReady = await poll(`__geomine.handles.settlementStore.profile ? 1 : 0`, { timeout: 90000 })
    const profile = await evaluateJson(`(() => {
        const p = __geomine.handles.settlementStore.profile
        return p ? { fieldName: p.fieldName, stageLabel: p.stageLabel, lengthM: p.lengthM,
            direction: p.direction, directionLabel: p.directionLabel, source: p.source,
            points: p.points.length, minDzM: p.minDzM, maxAbsDzM: p.maxAbsDzM,
            firstS: p.points[0].s, lastS: p.points[p.points.length - 1].s, dataKind: p.dataKind } : null
    })()`)
    check('B—B′ 曲线按当前勘探线采样', profileReady === 1 && profile && near(profile.lengthM, 12800, 1e-3),
        JSON.stringify({ lengthM: profile?.lengthM, points: profile?.points }))
    check('曲线含方向/阶段/里程/来源',
        profile?.direction === 'downward' && profile?.stageLabel === '12 个月'
        && near(profile?.firstS, 0, 1e-6) && near(profile?.lastS, profile?.lengthM, 0.5)
        && profile?.source.includes('Java') && profile?.source.includes('模拟'),
        JSON.stringify({ direction: profile?.direction, stage: profile?.stageLabel, source: profile?.source }))
    check('12 月沿线出现下沉（dz<0）', profile?.minDzM < -0.1 && profile?.maxAbsDzM > 0.1,
        `${profile?.minDzM} / ${profile?.maxAbsDzM}`)
    const chartReady = await poll(`document.querySelector('.settlement-profile .sp-chart canvas') ? 1 : 0`, { timeout: 30000 })
    check('底部结果区绘制 ECharts 下沉曲线', chartReady === 1)
    await screenshot('08-profile-bb-prime-1920')
    await screenshot('08b-panel-1920')

    // 阶段 0：曲线全零
    await evaluate(SETTLE_STAGE(0))
    await sleep(900)
    await poll(`__geomine.handles.settlementStore.profile?.stageIndex === 0 ? 1 : 0`, { timeout: 60000 })
    const profileZero = await evaluateJson(`(() => {
        const p = __geomine.handles.settlementStore.profile
        return p ? { stageIndex: p.stageIndex, minDzM: p.minDzM, maxAbsDzM: p.maxAbsDzM, direction: p.direction } : null
    })()`)
    check('0 月曲线全零且方向为 none',
        profileZero?.stageIndex === 0 && profileZero?.minDzM === 0 && profileZero?.maxAbsDzM === 0
        && profileZero?.direction === 'none', JSON.stringify(profileZero))

    // 重画短线：曲线长度随勘探线变化
    await evaluate(`(() => {
        const line = __geomine.handles.sectionStore.line
        line.a.x = 37428000; line.a.y = 4300144.085
        line.b.x = 37430000; line.b.y = 4300144.085
        return true
    })()`)
    await sleep(300)
    await evaluate(SETTLE_STAGE(3))
    await sleep(600)
    await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.settlement-panel button')]
        const target = buttons.find(btn => btn.textContent.includes('沿当前勘探线采样'))
        if (target) target.click()
        return true
    })()`)
    await poll(`__geomine.handles.settlementStore.profile?.lengthM < 5000 ? 1 : 0`, { timeout: 60000 })
    const profileShort = await evaluateJson(`(() => {
        const p = __geomine.handles.settlementStore.profile
        return p ? { lengthM: p.lengthM, stageIndex: p.stageIndex, points: p.points.length } : null
    })()`)
    check('曲线随勘探线变化（短线 2,000 m）',
        profileShort && near(profileShort.lengthM, 2000, 1) && profileShort.stageIndex === 3,
        JSON.stringify(profileShort))
    await screenshot('09-profile-short-line-1920')

    // ==================== 6. 退出释放 ====================
    await evaluate('__geomine.settlement.enable(false)')
    await sleep(1200)
    const afterDisable = await evaluateJson(POSITION_CHECKSUM)
    const texturesAfter = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.textures')
    const shotAfter = await screenshotCanvas('10-after-settlement-canvas-1920')
    check('退出后移除 aSettleUv 采样属性', afterDisable.settleUv === 0, String(afterDisable.settleUv))
    check('退出后释放 8 份位移纹理', texturesAfter <= texturesBefore + 1,
        `${texturesOn} → ${texturesAfter}（启用前 ${texturesBefore}）`)
    check('退出后恢复原材质画面', shotAfter.sha256 === shotBefore.sha256,
        `${shotAfter.sha256.slice(0, 8)} / ${shotBefore.sha256.slice(0, 8)}`)
    check('退出后 position 校验和不变', afterDisable.sum === beforeEnable.sum)

    // ==================== 7. 静态回退与网络 ====================
    check('浏览器零静态沉陷目录请求', network.staticSettlement.length === 0,
        `${network.staticSettlement.length} 条`)
    check('manifest/data/profile 均走 Java 接口',
        network.settlement.some(url => url.includes('/manifest'))
        && network.settlement.some(url => url.includes('/data'))
        && network.settlement.some(url => url.includes('/profile')),
        `${network.settlement.length} 条 settlement-fields 请求`)
    check('未发出旧 Python 沉陷业务请求',
        !network.all.some(url => /\/api\/v1\/projects\/\d+\/settlement-fields/.test(url) && !url.includes('/java-api/')),
        '')

    // ==================== 8. 1280×800 ====================
    await setViewport(1280, 800)
    await evaluate('__geomine.settlement.enable(true)')
    await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 90000 })
    await sleep(700)
    const narrowOverflow = await evaluate(
        'document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1')
    check('1280×800 无横向溢出', narrowOverflow === true,
        `scrollWidth=${await evaluate('document.documentElement.scrollWidth')}`)
    const narrowPanel = await evaluate(`(() => {
        const el = document.querySelector('.settlement-panel')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { width: r.width, height: r.height, visible: getComputedStyle(el).visibility }
    })()`)
    check('1280×800 右侧沉陷面板可见', Boolean(narrowPanel) && narrowPanel.width > 200 && narrowPanel.height > 300,
        JSON.stringify(narrowPanel))
    await screenshot('11-settlement-1280')
    await evaluate('__geomine.settlement.enable(false)')

    // ==================== 9. 切版本释放与复原 ====================
    await setViewport(1920, 1080)
    await evaluate('__geomine.settlement.enable(true)')
    await poll(`__geomine.settlement.info().boundLayers === 8 ? 1 : 0`, { timeout: 90000 })
    const texturesV7On = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.textures')
    await evaluate(`(async () => { await __geomine.setVersion('8'); return 1 })()`)
    const switchedV8 = await poll(`__geomine.context().versionId === '8' ? 1 : 0`, { timeout: 60000 })
    await poll(`__geomine.info().models.filter(m => m.type === 'stratum').length === 8 ? 1 : 0`, { timeout: 120000 })
    const capabilityV8 = await poll(`__geomine.settlement.info().capability === 'missing' ? 1 : 0`, { timeout: 60000 })
    const infoV8 = await evaluateJson(SETTLE_INFO)
    const attrsV8 = await evaluateJson(POSITION_CHECKSUM)
    const texturesV8 = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.textures')
    check('切到无场版本后沉陷会话重置', switchedV8 === 1 && capabilityV8 === 1
        && infoV8.enabled === false && infoV8.boundLayers === 0,
        JSON.stringify({ version: await evaluate('__geomine.context().versionId'),
            capability: infoV8.capability, enabled: infoV8.enabled, bound: infoV8.boundLayers }))
    check('切版本不残留沉陷采样属性/纹理', attrsV8.settleUv === 0 && texturesV8 <= texturesBefore + 1,
        `aSettleUv=${attrsV8.settleUv}, textures ${texturesV7On}→${texturesV8}`)
    await evaluate(`(async () => { await __geomine.setVersion('${VERSION_ID}'); return 1 })()`)
    const backV7 = await poll(`__geomine.context().versionId === '${VERSION_ID}' ? 1 : 0`, { timeout: 60000 })
    await poll(`__geomine.settlement.info().capability === 'ready' ? 1 : 0`, { timeout: 60000 })
    check('回到正式版后入口恢复可用且默认关闭', backV7 === 1
        && (await evaluateJson(SETTLE_INFO)).enabled === false,
        JSON.stringify(await evaluateJson(SETTLE_INFO)))

    const summary = {
        generatedUtc: new Date().toISOString(),
        base: BASE, projectId: PROJECT_ID, versionId: VERSION_ID, fieldId: FIELD_ID,
        checks, passed: checks.every(item => item.ok),
        info: { before: info0, bound: infoBound, stage3: info3, baseline: infoBaseline },
        profile: { bBPrime: profile, stage0: profileZero, shortLine: profileShort },
        versionSwitch: { v8: infoV8, attrsV8, texturesV7On, texturesV8 },
        screenshots: [shotBefore, shotStage0, shotStage1, shotStage2, shotStage3,
            shotBaseline, shotRestored, shotAfter],
        network: { settlement: network.settlement.length, staticSettlement: network.staticSettlement.length },
    }
    writeFileSync(path.join(OUT_DIR, 'settlement-browser-evidence.json'),
        JSON.stringify(summary, null, 2) + '\n')
    console.log(`\n证据: docs/v2-p4/settlement-browser-evidence.json`)
    const failed = checks.filter(item => !item.ok)
    console.log(`合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`)
    if (failed.length) {
        console.log('失败项:', failed.map(item => item.name).join('; '))
        process.exitCode = 1
    }
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
