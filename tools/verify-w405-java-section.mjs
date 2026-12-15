/**
 * W4-05 浏览器接入取证：java 模式下真实驱动页面，断言三维填充面与二维剖面
 * 都消费 Java W4-01 剖面接口的同一份响应，并留存截图与网络记录。
 *
 * 运行前置：
 *   - Java 后端 18080（12-04 包已导入并发布）；
 *   - `npm run dev:java -- --port 5178`（.env.java.local 指向 project/version）。
 *
 * 运行：node tools/verify-w405-java-section.mjs
 * 产物：docs/java-backend/captures/*.png 与 w405-browser-evidence.json；
 *       完整响应体另存 .w405/browser-section-response.json（临时目录）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9342
const BASE = process.env.W405_BASE || 'http://localhost:5178'
const PAGE = `${BASE}/workspace/local`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'java-backend', 'captures')
const SCRATCH = path.join(ROOT, '.w405')

/** 期望值：与 W4-ACCEPTANCE §3.1 / Golden 一致（Java 全精度面积） */
const EXPECTED = {
    modelVersionId: process.env.W405_VERSION_ID || '7',
    lengthM: 12800.0,
    objectCount: 8,
    ringCount: 27,
    zMin: 1041.0,
    zMax: 1293.34,
    netAreaM2: 2262880.1877499926,
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
    origin: { x: 37428072.48500001, y: 4300144.084999999, z: 1149.6585127075148, displayZScale: 20 },
}

const checks = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok, detail })
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1600,1000', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { requests: new Map(), analysis: null }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 120)}`)
    return result.result?.value
}

/** CDP returnByValue 对深层嵌套会截断，读 store 一律走 JSON 往返 */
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
        return null
    }
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'))
    check(`截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
    return true
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `docs/java-backend/captures/${name}.png`)
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
    mkdirSync(SCRATCH, { recursive: true })
    await sleep(1800)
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
        // 收集网络证据：剖面请求的请求体、状态码、traceId 与响应体
        if (message.method === 'Network.requestWillBeSent') {
            const { requestId, request } = message.params
            network.requests.set(requestId, { url: request.url, method: request.method, postData: request.postData })
        }
        if (message.method === 'Network.responseReceived') {
            const record = network.requests.get(message.params.requestId)
            if (record && /\/analysis\/section$/.test(record.url)) {
                network.analysis = {
                    ...record,
                    status: message.params.response.status,
                    traceId: message.params.response.headers['x-trace-id'] ?? null,
                    contentType: message.params.response.headers['content-type'] ?? null,
                    requestId: message.params.requestId,
                }
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.navigate', { url: PAGE })
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('远程控制桥就绪', bridgeReady === 1)

    const geometriesBefore = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')

    // 启用剖面填充面（触发 section.ts → java 接口）
    await evaluate('__geomine.section.enable(true)')
    const infoJson = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === 8) ? JSON.stringify(i) : 0
    })()`, { timeout: 30000 })
    const info = infoJson ? JSON.parse(infoJson) : null
    check('B—B′ 8 对象全部构建', Boolean(info), info ? `objectCount=${info.objectCount}` : '构建超时')
    if (!info) throw new Error('填充面构建失败')

    // ---------- 数据源 = Java，版本与端点逐项核对 ----------
    check('数据源为 Java W4 分析接口', info.source?.source === 'java', JSON.stringify(info.source))
    check(`响应 modelVersionId = ${EXPECTED.modelVersionId}`,
        String(info.modelVersionId) === String(EXPECTED.modelVersionId), `modelVersionId=${info.modelVersionId}`)
    check('响应端点 A = 请求端点 A',
        Math.abs(info.a.x - EXPECTED.a.x) < 1e-9 && Math.abs(info.a.y - EXPECTED.a.y) < 1e-9,
        `${info.a.x}, ${info.a.y}`)
    check('响应端点 B = 请求端点 B',
        Math.abs(info.b.x - EXPECTED.b.x) < 1e-9 && Math.abs(info.b.y - EXPECTED.b.y) < 1e-9,
        `${info.b.x}, ${info.b.y}`)
    check('剖面长度 = 12800.00 m', Math.abs(info.lengthM - EXPECTED.lengthM) < 1e-6, `lengthM=${info.lengthM}`)
    check('8 对象 / 27 环', info.objectCount === EXPECTED.objectCount && info.ringCount === EXPECTED.ringCount,
        `${info.objectCount} 对象 / ${info.ringCount} 环`)
    check('净面积 = Java/Golden 全精度值',
        Math.abs(info.netAreaM2 - EXPECTED.netAreaM2) < 1e-6, `netAreaM2=${info.netAreaM2}`)
    check('标高范围 1041.00 ~ 1293.34 m',
        Math.abs(info.zRangeM[0] - EXPECTED.zMin) < 1e-9 && Math.abs(info.zRangeM[1] - EXPECTED.zMax) < 1e-9,
        `${info.zRangeM[0]} ~ ${info.zRangeM[1]}`)
    check('27 环全部重建（场景网格口径）', info.built.ringCount === 27, `built.ringCount=${info.built.ringCount}`)
    check('三角化产出非空', info.built.triangleCount > 0, `triangles=${info.built.triangleCount}`)

    // 三角化面积：Java 顶点为两位小数，earcut 会合并重复点（三角形数少于夹具），
    // 但逐对象填充面积必须仍等于 Java 的 netAreaM2，否则说明洞被填平或环丢失。
    const storeObjects = await evaluateJson(
        '__geomine.handles.sectionStore.result.objects.map(o => ({ code: o.objectCode, name: o.name, netAreaM2: o.netAreaM2, ringCount: o.rings.length }))',
    )
    const meshAreas = await evaluateJson(`(() => {
        const root = __geomine.handles.sectionFillManager?.getRoot()
        if (!root) return null
        const areas = {}
        root.traverse(node => {
            const parentName = String(node.parent?.name || '')
            if (!node.isMesh || !parentName.startsWith('section_fill_')) return
            const code = parentName.slice('section_fill_'.length)
            const pos = node.geometry.getAttribute('position')
            let area = 0
            for (let i = 0; i < pos.count; i += 3) {
                const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i)
                const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1)
                const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2)
                const ux = bx - ax, uy = by - ay, uz = bz - az
                const vx = cx - ax, vy = cy - ay, vz = cz - az
                const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
                area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2
            }
            areas[code] = (areas[code] ?? 0) + area
        })
        return areas
    })()`)
    const areaDiffs = storeObjects.map(obj => ({
        code: obj.code,
        value: meshAreas?.[obj.code] ?? NaN,
        diff: (meshAreas?.[obj.code] ?? NaN) - obj.netAreaM2,
        tolerance: Math.max(1, obj.netAreaM2 * 3e-3),
    }))
    check('逐对象三角化面积 = Java 净面积（洞真实扣除）',
        areaDiffs.every(item => Math.abs(item.diff) < item.tolerance),
        areaDiffs.map(item => `${item.code}:${item.diff.toFixed(2)}`).join(' '))

    // ---------- 全精度顶点：浏览器 store vs 论文夹具（修复前为 0.01 m 口径） ----------
    // P7a：交付服务不再提供 /fixtures 静态夹具；直接从仓库读取论文 Golden 夹具用于精度比对。
    const fixtureJson = readFileSync(path.join(ROOT, 'GeoMine3D', 'public', 'fixtures', 'section-bb-prime.json'), 'utf8')
    const precisionJson = await evaluate(`(async () => {
        const fixture = JSON.parse(${JSON.stringify(fixtureJson)})
        const result = __geomine.handles.sectionStore.result
        const fm = Object.fromEntries(fixture.objects.map(o => [o.objectCode, o]))
        let maxFullVsGolden = 0, maxRoundedVsGolden = 0, maxFullVsRounded = 0
        let different = 0, total = 0, roundedMissing = 0, l01Different = 0, l01Total = 0
        for (const o of result.objects) {
            const f = fm[o.objectCode]
            o.rings.forEach((ring, index) => {
                const gr = f.rings[index]
                if (!Array.isArray(ring.verticesRounded)) { roundedMissing++; return }
                ring.vertices.forEach((v, i) => {
                    const full = gr.vertices[i], rounded = gr.verticesRounded[i]
                    maxFullVsGolden = Math.max(maxFullVsGolden, Math.abs(v[0] - full[0]), Math.abs(v[1] - full[1]))
                    maxRoundedVsGolden = Math.max(maxRoundedVsGolden,
                        Math.abs(ring.verticesRounded[i][0] - rounded[0]),
                        Math.abs(ring.verticesRounded[i][1] - rounded[1]))
                    maxFullVsRounded = Math.max(maxFullVsRounded,
                        Math.abs(v[0] - rounded[0]), Math.abs(v[1] - rounded[1]))
                    total++
                    if (v[0] !== rounded[0] || v[1] !== rounded[1]) {
                        different++
                        if (o.objectCode === 'L01') l01Different++
                    }
                    if (o.objectCode === 'L01') l01Total++
                })
            })
        }
        return JSON.stringify({ maxFullVsGolden, maxRoundedVsGolden, maxFullVsRounded,
            different, total, roundedMissing, l01Different, l01Total })
    })()`)
    const precision = precisionJson ? JSON.parse(precisionJson) : null
    // 全精度口径是“未被两位小数舍入”（与 verticesRounded 相差约 0.005 m），
    // 允许 1e-9 m 的浮点噪声：命中 section_results 的 MySQL JSON 冷缓存时，
    // 双精度往返可能出现 ~1e-12 的末位差，物理上不可见。
    check('浏览器 vertices = 论文 Golden 全精度（逐位一致）',
        precision && precision.maxFullVsGolden < 1e-9, `maxDiff=${precision?.maxFullVsGolden}`)
    check('浏览器 verticesRounded = Golden 两位小数（逐点一致）',
        precision?.maxRoundedVsGolden === 0 && precision?.roundedMissing === 0,
        `maxDiff=${precision?.maxRoundedVsGolden} missing=${precision?.roundedMissing}`)
    check('全精度与两位小数确为两套值（L01 261/261 不同）',
        precision?.l01Different === 261 && precision?.l01Total === 261 && precision?.different === precision?.total,
        `L01 ${precision?.l01Different}/${precision?.l01Total}，全部 ${precision?.different}/${precision?.total}`)
    check('全精度≠两位小数最大偏差 ≈ 0.005 m',
        precision?.maxFullVsRounded > 0.0049 && precision?.maxFullVsRounded < 0.0051,
        `max=${precision?.maxFullVsRounded}`)

    // local 演示无项目上下文：定位基准应来自 Java 版本 originM
    check('local 演示定位基准 = Java 版本原点', info.built.originSource === 'java', `originSource=${info.built.originSource}`)
    check('原点数值 = 版本 originM / displayZScale=20',
        info.built.origin && ['x', 'y', 'z', 'displayZScale'].every(key =>
            Math.abs(info.built.origin[key] - EXPECTED.origin[key]) < 1e-6),
        JSON.stringify(info.built.origin))

    // ---------- 网络证据：浏览器实际发出的 Java 请求 ----------
    const netDeadline = Date.now() + 10000
    while (!network.analysis && Date.now() < netDeadline) await sleep(200)
    check('捕获浏览器发往 Java 的 POST /analysis/section',
        Boolean(network.analysis && network.analysis.method === 'POST'),
        network.analysis ? `${network.analysis.status} ${network.analysis.url}` : '未捕获')
    if (network.analysis) {
        const body = JSON.parse(network.analysis.postData || '{}')
        check('请求 modelVersionId = 目标版本',
            String(body.modelVersionId) === String(EXPECTED.modelVersionId), `modelVersionId=${body.modelVersionId}`)
        check('请求端点 A/B 为 B—B′ 精确值',
            Math.abs(body.a?.x - EXPECTED.a.x) < 1e-9 && Math.abs(body.a?.y - EXPECTED.a.y) < 1e-9 &&
            Math.abs(body.b?.x - EXPECTED.b.x) < 1e-9 && Math.abs(body.b?.y - EXPECTED.b.y) < 1e-9,
            JSON.stringify({ a: body.a, b: body.b }))
        check('请求走廊半宽 = 300 m', body.corridorHalfWidthM === 300, `corridorHalfWidthM=${body.corridorHalfWidthM}`)
        check('响应 HTTP 200 且带 X-Trace-Id', network.analysis.status === 200 && Boolean(network.analysis.traceId),
            `HTTP ${network.analysis.status} traceId=${network.analysis.traceId}`)
        const responseBody = await send('Network.getResponseBody', { requestId: network.analysis.requestId })
        if (responseBody?.body) {
            const saved = path.join(SCRATCH, 'browser-section-response.json')
            writeFileSync(saved, responseBody.body)
            const payload = JSON.parse(responseBody.body).data
            check('浏览器收到的响应 = 8 对象 / 27 环',
                payload.objectCount === 8 && payload.ringCount === 27,
                `${payload.objectCount} / ${payload.ringCount}`)
            check('浏览器收到的响应无跳过层', Array.isArray(payload.skipped) && payload.skipped.length === 0,
                `skipped=${JSON.stringify(payload.skipped)}`)
        }
    }

    const geometriesEnabled = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('启用后 GPU 几何数增加', geometriesEnabled > geometriesBefore, `${geometriesBefore} → ${geometriesEnabled}`)

    // ---------- 截图 1：三维填充面正视 ----------
    await evaluate('__geomine.setView({ azimuth: 90, elevation: 12, distanceFactor: 0.55 })')
    await sleep(500)
    await saveCanvasCapture('w405-3d-section-fill-java')

    // 高亮 U04F3，证明对象级交互仍基于同一份 Java 环数据
    await evaluate(`__geomine.section.highlight('U04F3')`)
    await sleep(400)
    await saveCanvasCapture('w405-3d-highlight-u04f3')
    await evaluate(`__geomine.section.highlight(null)`)

    // ---------- 截图 2：二维剖面页签（P1 起页签更名为「勘探线剖面」） ----------
    const dockOpened = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.dock-tabs button')]
            .find(b => {
                const text = b.textContent || ''
                return text.includes('勘探线剖面') || text.includes('剖面填充')
            })
        if (!btn) return false
        btn.click()
        return true
    })()`)
    check('打开「勘探线剖面」二维页签', dockOpened === true)
    await sleep(1800)

    // 二维图必须与三维消费同一份 Java 环数据：8 序列、27 条子路径
    const chartJson = await evaluate(`(async () => {
        const url = performance.getEntriesByType('resource').map(e => e.name)
            .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
        if (!url) return JSON.stringify({ error: '未找到 echarts 模块资源' })
        const mod = await import(url)
        const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
        const inst = getInstance && getInstance(document.querySelector('.profile-chart'))
        if (!inst) return JSON.stringify({ error: '未取到 ECharts 实例' })
        const option = inst.getOption()
        const paths = inst.getZr().storage.getDisplayList()
            .filter(e => e.type === 'path' && typeof e.shape?.pathData === 'string')
        return JSON.stringify({
            // P1 起同一张图还画走廊实测孔（__corridor_holes__ / __borehole_labels__），
            // 只剔除这两条专用序列；其余（含高亮叠层）保持原断言。
            series: option.series
                .filter(s => s.id !== '__corridor_holes__' && s.id !== '__borehole_labels__')
                .map(s => ({ id: s.id, name: s.name, first: s.data?.[0] })),
            subpaths: paths.map(e => (e.shape.pathData.match(/M/g) || []).length),
        })
    })()`)
    const chart = chartJson ? JSON.parse(chartJson) : null
    check('二维剖面图 ECharts 实例可读', Boolean(chart && !chart.error), chart?.error ?? '')
    if (chart && !chart.error) {
        check('二维图 8 个对象序列 = Java 响应对象',
            chart.series.map(s => s.id).join(',') === storeObjects.map(o => o.code).join(','),
            chart.series.map(s => s.id).join(','))
        check('二维图对象名称 = Java 响应名称',
            chart.series.map(s => s.name).join(',') === storeObjects.map(o => o.name).join(','))
        check('二维图逐对象环数 = Java 响应（合计 27 子路径）',
            chart.subpaths.join(',') === storeObjects.map(o => o.ringCount).join(','),
            `M 数 ${chart.subpaths.join(',')} 合计 ${chart.subpaths.reduce((a, b) => a + b, 0)}`)
        // 首点比对：从 store 直接读该对象第一个环的首顶点，与 ECharts 数据一致
        const firstPoints = await evaluateJson('__geomine.handles.sectionStore.result.objects.map(o => o.rings[0]?.vertices[0] ?? null)')
        check('二维图取点 = Java 响应环首顶点（二维/三维同源）',
            chart.series.every((series, index) => {
                const point = firstPoints[index]
                return point && series.first && Math.abs(series.first[0] - point[0]) < 1e-9 && Math.abs(series.first[1] - point[1]) < 1e-9
            }))
    }
    await savePageShot('w405-2d-profile-java')

    // ---------- 截图 3：三维 + 二维并排（同一版本、同一响应） ----------
    await evaluate('__geomine.setView({ azimuth: 72, elevation: 20, distanceFactor: 0.62 })')
    await evaluate(`__geomine.section.highlight('U04F3')`)
    await sleep(700)
    await savePageShot('w405-3d-and-2d-java')

    // ---------- 泄漏复核：关 → 开 ----------
    await evaluate('__geomine.section.enable(false)')
    await sleep(600)
    const geometriesDisabled = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('关闭后 GPU 几何数回落到基线', geometriesDisabled === geometriesBefore,
        `${geometriesEnabled} → ${geometriesDisabled}（基线 ${geometriesBefore}）`)

    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        page: PAGE,
        expected: EXPECTED,
        section: info,
        precision,
        meshAreaDiffs: areaDiffs,
        network: network.analysis ? {
            url: network.analysis.url,
            method: network.analysis.method,
            postData: network.analysis.postData,
            status: network.analysis.status,
            traceId: network.analysis.traceId,
        } : null,
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'w405-browser-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) {
        console.error('失败项：', failures.map(item => item.name).join(' | '))
        process.exitCode = 1
    }
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
