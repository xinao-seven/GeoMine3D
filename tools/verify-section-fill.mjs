/**
 * F1 剖面填充面验证：用 Chrome DevTools Protocol 真实驱动页面，
 * 断言 B—B′ 27 环全部渲染、与二维剖面图共用同一份环数据、
 * 以及关闭/重开不泄漏（renderer.info.memory.geometries 不增长）。
 *
 * 运行前置：GeoMine3D dev server 已在 5173 端口（npm run dev）。
 * 运行：node tools/verify-section-fill.mjs
 * 端口冲突时用 F1_BASE 指向其它 dev server，例如：
 *   F1_BASE=http://localhost:5176 node tools/verify-section-fill.mjs
 *
 * 产物：docs/section-fill-captures/ 下三张 PNG（3D 填充面、高亮/显隐对比、
 * 含二维剖面图的整页截图），供验证记录引用。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9341
const BASE = process.env.F1_BASE || 'http://localhost:5173'
const PAGE = `${BASE}/workspace/local`
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'section-fill-captures')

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
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 120)}`)
    return result.result?.value
}

/**
 * 深层嵌套数据读取。CDP returnByValue 的深序列化会截断三层以上的嵌套
 * (数组也会变成下标对象),读 store/统计这类结构一律走 JSON 往返保真。
 */
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 20000, interval = 200 } = {}) {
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

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `${OUT_DIR}/${name}.png`)
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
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
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url: PAGE })
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('远程控制桥就绪', bridgeReady === 1)

    // ---------- 1) 启用前基线 ----------
    const geometriesBefore = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')

    // ---------- 2) 启用剖面填充面并等待构建完成 ----------
    await evaluate('__geomine.section.enable(true)')
    const info = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === 8) ? JSON.stringify(i) : 0
    })()`, { timeout: 30000 })
    const sectionInfo = info ? JSON.parse(info) : null
    check('B—B′ 8 对象全部构建', Boolean(sectionInfo), sectionInfo ? `objectCount=${sectionInfo.objectCount}` : '构建超时')
    if (!sectionInfo) throw new Error('填充面构建失败')

    check('27 环全部重建（环数据口径）', sectionInfo.ringCount === 27, `ringCount=${sectionInfo.ringCount}`)
    check('27 环全部重建（场景网格口径）', sectionInfo.built.ringCount === 27, `built.ringCount=${sectionInfo.built.ringCount}`)
    check('三角化产出非空', sectionInfo.built.triangleCount > 0, `triangles=${sectionInfo.built.triangleCount}`)
    check('净面积 = 2,262,880.18 m²', Math.abs(sectionInfo.netAreaM2 - 2262880.18) < 0.005, `netAreaM2=${sectionInfo.netAreaM2}`)
    check('标高范围 1041.00 ~ 1293.34 m',
        Math.abs(sectionInfo.zRangeM[0] - 1041.0) < 0.005 && Math.abs(sectionInfo.zRangeM[1] - 1293.34) < 0.005,
        // 注意: CDP returnByValue 会把嵌套数组序列化成下标对象,不能用 Array 方法
        `zRangeM=${sectionInfo.zRangeM[0]}~${sectionInfo.zRangeM[1]}`)
    check('剖面长度 12800.00 m', Math.abs(sectionInfo.lengthM - 12800.0) < 0.005, `lengthM=${sectionInfo.lengthM}`)

    // 与夹具逐项核对（同一份环数据进二维与三维）
    const fixture = await (await fetch(`${BASE}/fixtures/section-bb-prime.json`)).json()
    const perObjectOk = sectionInfo.objectStates && Object.keys(sectionInfo.objectStates).length === fixture.objectCount
    check('按对象状态与夹具对象一致', Boolean(perObjectOk),
        `${Object.keys(sectionInfo.objectStates ?? {}).length}/${fixture.objectCount}`)
    const holeRings = fixture.objects.flatMap(o => o.rings).filter(r => r.role === 'HOLE')
    check('洞环保留（U04F3 泥岩透镜孔在列）',
        holeRings.length === 1 && holeRings[0].ringId === 'U04F3:0',
        `HOLE 环: ${holeRings.map(r => r.ringId).join(',')}`)

    // local 演示没有项目上下文，定位基准应退回夹具 provenance 的 origin_restore
    const fixtureOrigin = fixture.provenance.originRestore
    check('local 演示定位基准 = 夹具 provenance',
        sectionInfo.built.originSource === 'fixture',
        `originSource=${sectionInfo.built.originSource}`)
    check('local 演示原点数值 = 夹具 origin_restore',
        sectionInfo.built.origin &&
        ['x', 'y', 'z', 'displayZScale'].every(key =>
            Math.abs(sectionInfo.built.origin[key] - fixtureOrigin[key]) < 1e-6),
        JSON.stringify(sectionInfo.built.origin))

    // 几何面积核验：三角化直接在全精度 (s,z) 环坐标上做，逐对象三角形面积和
    // 必须等于夹具净面积。洞若被错误填平，U04F3 会多出约 2330 m²。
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
                const nx = uy * vz - uz * vy
                const ny = uz * vx - ux * vz
                const nz = ux * vy - uy * vx
                area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2
            }
            areas[code] = (areas[code] ?? 0) + area
        })
        return areas
    })()`)
    // 夹具面积按两位小数顶点计算，三角化用全精度顶点，允许 0.3% 的舍入口径差；
    // 该阈值远小于一个洞的面积（U04F3 洞约 2330 m²），洞若被填平必然超差。
    const areaDiffs = fixture.objects.map(obj => ({
        code: obj.objectCode,
        diff: meshAreas?.[obj.objectCode] == null ? Infinity : meshAreas[obj.objectCode] - obj.netAreaM2,
        tolerance: Math.max(1, obj.netAreaM2 * 3e-3),
    }))
    check('逐对象三角化面积 = 夹具净面积（洞真实扣除）',
        areaDiffs.every(item => Math.abs(item.diff) < item.tolerance),
        areaDiffs.map(item => `${item.code}:${item.diff.toFixed(2)}`).join(' '))
    const meshAreaTotal = Object.values(meshAreas ?? {}).reduce((sum, value) => sum + value, 0)
    check('三角化总面积 = 净面积 2,262,880.18 m²', Math.abs(meshAreaTotal - fixture.netAreaM2) < 500,
        `${meshAreaTotal.toFixed(2)} m²（差 ${(meshAreaTotal - fixture.netAreaM2).toFixed(2)}）`)

    const geometriesEnabled = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('启用后 GPU 几何数增加（填充面已建）', geometriesEnabled > geometriesBefore,
        `${geometriesBefore} → ${geometriesEnabled}`)

    // ---------- 3) 正视填充面截图 ----------
    await evaluate('__geomine.setView({ azimuth: 90, elevation: 12, distanceFactor: 0.55 })')
    await sleep(400)
    await saveCanvasCapture('section-fill-3d-bbprime')

    // ---------- 4) 高亮 + 按对象显隐/透明度 ----------
    await evaluate(`__geomine.section.highlight('U04F3')`)
    await evaluate(`__geomine.section.setVisible('L01', false)`)
    await evaluate(`__geomine.section.setOpacity('L02', 0.3)`)
    await sleep(400)
    const stateInfo = await evaluateJson('__geomine.section.info()')
    check('高亮同步 U04F3', stateInfo.highlighted === 'U04F3', `highlighted=${stateInfo.highlighted}`)
    check('L01 隐藏 / L02 半透明',
        stateInfo.objectStates.L01?.visible === false && Math.abs(stateInfo.objectStates.L02?.opacity - 0.3) < 1e-9,
        `L01.visible=${stateInfo.objectStates.L01?.visible} L02.opacity=${stateInfo.objectStates.L02?.opacity}`)
    await saveCanvasCapture('section-fill-3d-highlight-visibility')

    // 恢复状态
    await evaluate(`__geomine.section.setVisible('L01', true)`)
    await evaluate(`__geomine.section.setOpacity('L02', 1)`)
    await evaluate(`__geomine.section.highlight(null)`)

    // ---------- 5) 二维剖面图（同一份环数据） ----------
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
    await sleep(1600)
    // 二维图与三维共用同一 store 的环数据。这里直接读 ECharts 实例：
    // 序列 id/名称必须与夹具逐项一致，每条自定义 path 的子路径数（M 指令个数）
    // 必须等于该对象的环数——合计 27，证明二维端确实画出了同一份环数据。
    // echarts 资源带 Vite 版本参数，按 performance 里真实 URL 动态 import
    // 才能拿到应用同一个模块实例（否则 URL 不同会新建一份，取不到图表）。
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
            // 走廊孔/孔号序列不参与环对象比对；夹具模式本来也没有走廊。
            series: option.series
                .filter(s => s.id !== '__corridor_holes__' && s.id !== '__borehole_labels__')
                .map(s => ({ id: s.id, name: s.name, data: s.data })),
            subpaths: paths.map(e => (e.shape.pathData.match(/M/g) || []).length),
        })
    })()`)
    const chart = chartJson ? JSON.parse(chartJson) : null
    check('二维剖面图 ECharts 实例可读', Boolean(chart && !chart.error), chart?.error ?? '')
    if (chart && !chart.error) {
        check('二维图 8 个对象序列与夹具一致',
            chart.series.map(s => s.id).join(',') === fixture.objects.map(o => o.objectCode).join(','),
            chart.series.map(s => s.id).join(','))
        check('二维图对象名称与夹具一致',
            chart.series.map(s => s.name).join(',') === fixture.objects.map(o => o.name).join(','))
        const sameSource = chart.series.every((series, index) => {
            const [s, z] = fixture.objects[index].rings[0].vertices[0]
            const point = series.data?.[0]
            return point && Math.abs(point[0] - s) < 1e-6 && Math.abs(point[1] - z) < 1e-6
        })
        check('二维图取点 = 夹具环首顶点（与三维同源）', sameSource)
        check('二维图逐对象环数一致（合计 27 path 子路径）',
            chart.subpaths.join(',') === fixture.objects.map(o => o.rings.length).join(','),
            `M 数 ${chart.subpaths.join(',')} 合计 ${chart.subpaths.reduce((a, b) => a + b, 0)}`)
    }
    await savePageShot('section-2d-profile-page')

    // ---------- 6) 泄漏验证：关 → 开，几何数回落且不增长 ----------
    await evaluate('__geomine.section.enable(false)')
    await sleep(600)
    const geometriesDisabled = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('关闭后 GPU 几何数回落到基线', geometriesDisabled === geometriesBefore,
        `${geometriesEnabled} → ${geometriesDisabled}（基线 ${geometriesBefore}）`)

    await evaluate('__geomine.section.enable(true)')
    const rebuilt = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === 8) ? JSON.stringify(i) : 0
    })()`, { timeout: 30000 })
    check('重开再次构建 8 对象', Boolean(rebuilt))
    const geometriesReenabled = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('重开几何数与首次一致（无泄漏增长）', geometriesReenabled === geometriesEnabled,
        `${geometriesEnabled} → ${geometriesReenabled}`)

    // 循环三次关开，进一步确认稳定
    for (let round = 0; round < 3; round++) {
        await evaluate('__geomine.section.enable(false)')
        await evaluate('__geomine.section.enable(true)')
        await poll(`__geomine.section.info().built ? 1 : 0`, { timeout: 20000 })
        await sleep(300)
    }
    const geometriesFinal = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('连续 3 轮开关后几何数稳定', geometriesFinal === geometriesEnabled,
        `${geometriesEnabled} → ${geometriesFinal}`)

    // ---------- 7) 原点基准优先级：真实项目 > 夹具 provenance ----------
    // 业主已确认：真实项目一律用项目 coordinateOrigin，夹具原点只服务 local 演示。
    // 这里模拟一个项目原点后重建，断言实际采用的基准随之切换。
    const projectOrigin = { x: 37428000, y: 4300100, z: 1100.5, verticalScale: 20 }
    await evaluate(`__geomine.handles.store.setCoordinateOrigin(${JSON.stringify(projectOrigin)})`)
    await evaluate('__geomine.section.enable(false)')
    await evaluate('__geomine.section.enable(true)')
    const projectBuiltJson = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === 8) ? JSON.stringify(i.built) : 0
    })()`, { timeout: 30000 })
    const projectBuilt = projectBuiltJson ? JSON.parse(projectBuiltJson) : null
    check('真实项目优先使用 project coordinateOrigin',
        projectBuilt?.originSource === 'project',
        `originSource=${projectBuilt?.originSource ?? '未构建'}`)
    // 注意：项目侧字段名是 verticalScale，填充面基准里叫 displayZScale
    const expectedOrigin = {
        x: projectOrigin.x, y: projectOrigin.y, z: projectOrigin.z,
        displayZScale: projectOrigin.verticalScale,
    }
    check('项目原点数值进入填充面定位',
        projectBuilt?.origin &&
        ['x', 'y', 'z', 'displayZScale'].every(key =>
            Math.abs(projectBuilt.origin[key] - expectedOrigin[key]) < 1e-6),
        JSON.stringify(projectBuilt?.origin))

    // 恢复 local 状态，确认关开后仍然回到基线（不残留几何）
    await evaluate('__geomine.section.enable(false)')
    await evaluate('__geomine.handles.store.setCoordinateOrigin(null)')
    await sleep(400)
    const geometriesRestored = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('原点用例结束后几何数回到基线', geometriesRestored === geometriesBefore,
        `${geometriesRestored}（基线 ${geometriesBefore}）`)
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
