/**
 * 论文截图取证：图 5-8（GPU 沉陷位移着色，旧 14 层包历史演示）。
 *
 * 用 Chrome DevTools Protocol 真实驱动 Python 交付包模式页面：
 * 1. 打开 /workspace/<projectId>?toolbox=settlement&remote=1；
 * 2. 从左侧「资源」面板逐个加载 L01~L14 共 14 个分层 GLB；
 * 3. 启用沉陷对比，参数固定为 t=1、夸大 10×、着色=沉降；
 * 4. **CPU 路径**截图 fig5-8-settlement-cpu-before.png，并记录 position 校验和；
 * 5. 切到 **GPU 路径**（DataTexture + 顶点/片元着色器）：
 *    - 断言 position 校验和回到基线（基线几何确实没被改写）；
 *    - 断言位移纹理数量/字节数、uniform 值、着色器无编译错误；
 *    - 同视角截图 fig5-8-settlement-gpu-after.png 与工具箱面板
 *      fig5-8-settlement-gpu-panel.png；
 * 6. 输出 JSON 证据 docs/java-backend/captures/fig5-8-browser-evidence.json。
 *
 * 运行前置（本机已验证）：
 *   - MySQL 可用；backend 以
 *     DATABASE_URL=mysql+asyncmy://geomine:geomine@127.0.0.1:3306/geomine3d_py?charset=utf8mb4
 *     启动在 8000，并已执行 scripts/import_server_data.py；
 *   - GeoMine3D 以 `npm run dev -- --port 5173 --strictPort` 启动（Vite 代理 /api /static）。
 * 运行：node tools/verify-fig5-8-settlement-gpu.mjs
 *
 * 说明：沉陷位移数组只对旧 14 层基线包生成，12-04 正式融合包没有配套数组，
 * 所以本图在论文中必须标注“旧 14 层基线包历史演示”。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9348
const BASE = process.env.FIG58_BASE || 'http://localhost:5173'
const PROJECT_ID = process.env.FIG58_PROJECT_ID || ''
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'java-backend', 'captures')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok, detail })
}

async function resolveProjectId() {
    if (PROJECT_ID) return PROJECT_ID
    const body = await fetch(`${BASE}/api/v1/projects`).then(r => r.json())
    const project = (body.data || []).find(item => String(item.name).includes('锦界'))
    if (!project) throw new Error('未找到“锦界矿区三维地质项目”，请先执行 scripts/import_server_data.py')
    return project.id
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1680,1050', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const consoleErrors = []

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回（页面可能正在导航）: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}

const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
const evaluateAwaitJson = async expression =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 30000, interval = 200 } = {}) {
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

/** 同视角整页截图（含工具箱、图例、左右面板） */
async function capturePage(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

/** 元素级截图（工具箱里的沉陷参数与读数） */
async function captureElement(name, selector, scale = 1.5) {
    const rect = await evaluateJson(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height }
    })()`)
    if (!rect) { check(`元素截图 ${name}`, false, `未找到 ${selector}`); return }
    const shot = await send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale },
    })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`元素截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

/** 所有已绑定 mesh 的 position 分量校验和（用于证明 GPU 路径没有改写基线几何） */
const POSITION_CHECKSUM = `(() => {
    const sm = __geomine.handles.settlementManager
    let sum = 0, count = 0, hasSettleUv = 0
    for (const st of sm.states) {
        const arr = st.mesh.geometry.getAttribute('position').array
        for (let i = 0; i < arr.length; i += 1) sum += arr[i]
        count += arr.length / 3
        if (st.mesh.geometry.getAttribute('aSettleUv')) hasSettleUv += 1
    }
    return { sum: Number(sum.toFixed(3)), vertices: count, meshesWithSettleUv: hasSettleUv }
})()`

async function waitFrames(n = 4) {
    await evaluate(`new Promise(resolve => {
        let left = ${n}
        const tick = () => (--left <= 0 ? resolve(1) : requestAnimationFrame(tick))
        requestAnimationFrame(tick)
    })`)
}

try {
    const projectId = await resolveProjectId()
    console.log(`projectId = ${projectId}`)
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
            return
        }
        if (message.method === 'Runtime.consoleAPICalled') {
            const text = (message.params.args || []).map(a => a.value ?? a.description ?? '').join(' ')
            if (message.params.type === 'error' && /Shader|WebGL|THREE/i.test(text)) {
                consoleErrors.push(text.slice(0, 500))
            }
        }
        if (message.method === 'Log.entryAdded') {
            const entry = message.params.entry
            if (entry.level === 'error' && /Shader|WebGL|THREE/i.test(entry.text || '')) {
                consoleErrors.push(String(entry.text).slice(0, 500))
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Log.enable')
    await send('Page.navigate', { url: `${BASE}/workspace/${projectId}?toolbox=settlement&remote=1` })

    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`)
    check('远程控制桥就绪', bridgeReady === 1)

    // ---------- 1. 从资源面板加载 14 个分层 GLB ----------
    const assetTab = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.panel-tabs button')]
        const target = buttons.find(b => (b.textContent || '').includes('资源'))
        if (!target) return false
        target.click()
        return true
    })()`)
    check('切到「资源」页签', assetTab === true)
    const layerRows = await poll(`(() => {
        const rows = [...document.querySelectorAll('.resource-row')]
            .filter(row => /^层序/.test((row.querySelector('small')?.textContent || '').trim()))
        return rows.length === 14 ? 1 : 0
    })()`, { timeout: 30000 })
    check('资源面板列出 14 个分层对象', layerRows === 1,
        `rows=${await evaluate(`[...document.querySelectorAll('.resource-row')].filter(row => /^层序/.test((row.querySelector('small')?.textContent || '').trim())).length`)}`)

    for (let i = 0; i < 14; i += 1) {
        const clicked = await evaluate(`(() => {
            const rows = [...document.querySelectorAll('.resource-row')]
                .filter(row => /^层序/.test((row.querySelector('small')?.textContent || '').trim()))
            // 旧 14 层包同时提供 shell,行内是「含壁 / 空心壳」分段控件;
            // 选「含壁」轨道(第一个按钮),并跳过已加载行(再点会卸载)。
            const row = rows.find(r => !r.classList.contains('is-loaded'))
            if (!row) return false
            const wall = row.querySelector('.variant-seg button')
            if (wall) wall.click()
            else row.querySelector('.resource-main')?.click()
            return true
        })()`)
        if (!clicked) { check(`加载第 ${i + 1}/14 个分层`, false, '未找到可加载行'); break }
        const loaded = await poll(`(() => {
            const rows = [...document.querySelectorAll('.resource-row')]
                .filter(row => /^层序/.test((row.querySelector('small')?.textContent || '').trim()))
            const done = rows.filter(r => r.classList.contains('is-loaded')).length
            const models = __geomine.info().models.filter(m => m.type === 'stratum').length
            return done === ${i + 1} && models === ${i + 1} ? 1 : 0
        })()`, { timeout: 120000 })
        check(`加载第 ${i + 1}/14 个分层`, loaded === 1, loaded ? '' : '超时')
    }

    // ---------- 2. 固定视角与沉陷参数 ----------
    // 最后一次模型加载会启动约 900ms 的相机适配动画；必须等它结束再定机位，
    // 否则 setView 会被动画帧覆盖（表现为截图机位与 distanceFactor 无关）。
    await sleep(1500)
    await evaluate(`__geomine.settlement.enable(true)`)
    const bound = await poll(`__geomine.settlement.info().boundLayers === 14 ? 1 : 0`, { timeout: 120000 })
    if (!bound) {
        const info = await evaluateJson('__geomine.settlement.info()')
        check('沉陷位移绑定 14 层', false, JSON.stringify(info))
        throw new Error('沉陷绑定失败，终止取证')
    }
    const info = await evaluateJson('__geomine.settlement.info()')
    check('沉陷位移绑定 14 层', info.boundLayers === 14,
        `vertices=${info.boundVertices} maxSubsidence=${info.maxSubsidenceM}`)
    check('位移场最大沉降 = 3.20 m（旧 14 层包）',
        Math.abs(info.maxSubsidenceM - 3.1985573155389795) < 1e-6,
        String(info.maxSubsidenceM))

    // 相机动画结束后再固定视角（同视角前后对比的前提）
    await evaluate(`__geomine.setView({ azimuth: 35, elevation: 42, distanceFactor: 0.62 })`)
    await waitFrames(6)
    await evaluate(`__geomine.settlement.set({ time: 0, exaggeration: 10, colorMode: 'dz', renderMode: 'cpu' })`)
    await waitFrames(4)
    const baseChecksum = await evaluateJson(POSITION_CHECKSUM)

    await evaluate(`__geomine.settlement.set({ time: 1, exaggeration: 10, colorMode: 'dz', renderMode: 'cpu' })`)
    await poll(`__geomine.settlement.info().renderMode === 'cpu' ? 1 : 0`)
    await waitFrames(6)

    // ---------- 3. CPU 路径：逐顶点改写 position/color ----------
    const cpuInfo = await evaluateJson('__geomine.settlement.info()')
    const cpuChecksum = await evaluateJson(POSITION_CHECKSUM)
    const statsBefore = await evaluateJson('__geomine.renderStats()')
    check('CPU 路径已把 position 改为沉陷后（t=1 校验和 ≠ t=0 基线）',
        Number.isFinite(cpuChecksum.sum) && cpuChecksum.sum !== baseChecksum.sum,
        `base=${baseChecksum.sum} settled=${cpuChecksum.sum} vertices=${cpuChecksum.vertices}`)
    check('CPU 路径未创建位移纹理（GPU 资源为 0）',
        (cpuInfo.gpu?.meshes ?? 0) === 0, JSON.stringify(cpuInfo.gpu))
    // 只留画布本身（不含 UI），用于下面逐像素比对 CPU/GPU 两条路径
    await evaluate(`window.__fig58CpuShot = __geomine.capture({ pixelRatio: 1 })`)
    await capturePage('fig5-8-settlement-cpu-before')

    // ---------- 4. 切到 GPU 路径 ----------
    await evaluate(`__geomine.settlement.set({ renderMode: 'gpu' })`)
    const gpuReady = await poll(`(() => {
        const s = __geomine.settlement.info()
        return s.renderMode === 'gpu' && s.gpu && s.gpu.meshes === 14 ? 1 : 0
    })()`, { timeout: 30000 })
    check('GPU 路径已绑定 14 个 mesh', gpuReady === 1)
    await waitFrames(8)

    const gpuInfo = await evaluateJson('__geomine.settlement.info()')
    const gpuChecksum = await evaluateJson(POSITION_CHECKSUM)
    const uniforms = await evaluateJson(`(() => {
        const sm = __geomine.handles.settlementManager
        const u = sm.gpuShared
        return {
            time: u.uSettleTime.value,
            exaggeration: u.uSettleExaggeration.value,
            colorMode: u.uSettleColorMode.value,
            colorActive: u.uSettleColorActive.value,
            maxDz: u.uSettleMaxDz.value,
            maxMag: u.uSettleMaxMag.value,
        }
    })()`)
    const statsAfter = await evaluateJson('__geomine.renderStats()')
    const shaderErrors = consoleErrors.filter(text => /Shader Error|WebGLProgram/i.test(text))

    check('GPU 统计：14 张位移纹理且像素覆盖全部顶点',
        gpuInfo.gpu.meshes === 14 && gpuInfo.gpu.texels >= gpuInfo.boundVertices,
        `texels=${gpuInfo.gpu.texels} bytes=${gpuInfo.gpu.bytes} vertices=${gpuInfo.boundVertices}`)
    check('GPU 统计：14 个材质已注入着色器',
        gpuInfo.gpu.patchedPrograms >= 14, `patched=${gpuInfo.gpu.patchedPrograms}`)
    check('GPU uniform：t=1 / 夸大=10 / 着色=沉降',
        uniforms.time === 1 && uniforms.exaggeration === 10 && uniforms.colorMode === 1 && uniforms.colorActive === 1,
        JSON.stringify(uniforms))
    check('GPU 路径不改写基线 position（回到 t=0 基线校验和）',
        Math.abs(gpuChecksum.sum - baseChecksum.sum) < 1e-3,
        `base=${baseChecksum.sum} gpu=${gpuChecksum.sum}（实数差 ${Math.abs(gpuChecksum.sum - baseChecksum.sum).toExponential(3)}）`)
    check('GPU 路径每个 mesh 都带 aSettleUv 采样属性',
        gpuChecksum.meshesWithSettleUv === 14, `count=${gpuChecksum.meshesWithSettleUv}`)
    check('位移纹理使纹理数净增 ≥14',
        statsAfter.memory.textures - statsBefore.memory.textures >= 14,
        `${statsBefore.memory.textures} → ${statsAfter.memory.textures}`)
    check('着色器无编译错误', shaderErrors.length === 0, shaderErrors.join(' | '))

    // 位移模长着色：只改 uniform(colorMode=2)，不重新上传纹理/不遍历顶点
    await evaluate(`__geomine.settlement.set({ colorMode: 'magnitude' })`)
    await waitFrames(3)
    const magnitudeUniform = await evaluate(`__geomine.handles.settlementManager.gpuShared.uSettleColorMode.value`)
    check('切到位移模长着色只改 uniform（colorMode=2）', magnitudeUniform === 2, `uniform=${magnitudeUniform}`)
    await evaluate(`__geomine.settlement.set({ colorMode: 'dz' })`)
    await waitFrames(3)

    // 画布逐像素比对：GPU 路径应当复现 CPU 路径的位移与色带（同相机、同参数）
    const parity = await evaluateAwaitJson(`(async () => {
        window.__fig58GpuShot = __geomine.capture({ pixelRatio: 1 })
        const load = async url => {
            const bitmap = await createImageBitmap(await (await fetch(url)).blob())
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
            const ctx = canvas.getContext('2d')
            ctx.drawImage(bitmap, 0, 0)
            return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
        }
        const a = await load(window.__fig58CpuShot)
        const b = await load(window.__fig58GpuShot)
        let sum = 0, max = 0, changed = 0
        for (let i = 0; i < a.length; i += 4) {
            let pixelChanged = false
            for (let k = 0; k < 3; k += 1) {
                const d = Math.abs(a[i + k] - b[i + k])
                sum += d
                if (d > max) max = d
                if (d > 2) pixelChanged = true
            }
            if (pixelChanged) changed += 1
        }
        return {
            meanAbs: sum / (a.length / 4 * 3),
            maxAbs: max,
            changedPixelRatio: changed / (a.length / 4),
        }
    })()`)
    check('CPU / GPU 画布逐像素一致（平均差 < 1 灰阶）',
        parity.meanAbs < 1, `meanAbs=${parity.meanAbs.toFixed(4)} maxAbs=${parity.maxAbs} changedPixels=${(parity.changedPixelRatio * 100).toFixed(3)}%`)

    // 往返切换：GPU → CPU 应精确回到 CPU 的沉陷后 position，再回 GPU 回到基线
    await evaluate(`__geomine.settlement.set({ renderMode: 'cpu' })`)
    await waitFrames(4)
    const cpuAgain = await evaluateJson(POSITION_CHECKSUM)
    const statsCpuAgain = await evaluateJson('__geomine.renderStats()')
    check('GPU → CPU 往返：position 回到 CPU 沉陷后校验和',
        Math.abs(cpuAgain.sum - cpuChecksum.sum) < 1e-3,
        `cpu=${cpuChecksum.sum} again=${cpuAgain.sum}`)
    check('GPU → CPU 往返：位移纹理已释放',
        statsCpuAgain.memory.textures <= statsBefore.memory.textures,
        `${statsAfter.memory.textures} → ${statsCpuAgain.memory.textures}`)
    await evaluate(`__geomine.settlement.set({ renderMode: 'gpu' })`)
    await waitFrames(4)
    const gpuAgain = await evaluateJson(POSITION_CHECKSUM)
    check('CPU → GPU 再切换：基线 position 仍不变',
        Math.abs(gpuAgain.sum - baseChecksum.sum) < 1e-3, `again=${gpuAgain.sum}`)

    // ---------- 5. 截图与证据 ----------
    // 注意：不能点左侧导轨的「沉陷」按钮——rail-toggle 会直接开关沉陷对比，
    // 导致截图时对比被关闭、色带消失。工具箱在 ?toolbox=settlement 下已是展开状态。
    await waitFrames(2)
    await capturePage('fig5-8-settlement-gpu-after')
    await captureElement('fig5-8-settlement-gpu-panel', '.toolbox')

    const evidence = {
        projectId,
        generatedAt: new Date().toISOString(),
        dataNote: '位移场来自旧 14 层基线包，正式 12-04 融合包无配套位移数组；论文标注“历史演示”。',
        camera: await evaluateJson('__geomine.getView()'),
        settlement: gpuInfo,
        uniforms,
        checksum: { base: baseChecksum, cpuPath: cpuChecksum, gpuPath: gpuChecksum },
        pixelParityCpuVsGpu: parity,
        renderStats: { before: statsBefore, after: statsAfter },
        shaderErrors,
        checks,
    }
    writeFileSync(path.join(OUT_DIR, 'fig5-8-browser-evidence.json'),
        JSON.stringify(evidence, null, 2))
    console.log(`\n证据：docs/java-backend/captures/fig5-8-browser-evidence.json`)

    const failed = checks.filter(item => !item.ok)
    console.log(`\n${checks.length - failed.length}/${checks.length} 项通过`)
    if (failed.length) process.exitCode = 1
} catch (error) {
    console.error('[FAIL] 取证中断:', error)
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { }
    chrome.kill()
}
