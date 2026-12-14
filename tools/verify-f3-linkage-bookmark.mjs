/**
 * F3 验证：3D/2D 同线联动 + 剖面书签。
 *
 * 用 Chrome DevTools Protocol 真实驱动页面：
 * 1. 注入接口级 provider，模拟 Java W4-01 对任意端点的响应与网络延迟；
 * 2. 用真实鼠标事件拖动三维端点 B，断言端点、请求、Abort 取消、三维填充面、
 *    保留侧裁剪平面与二维剖面横轴同步更新；
 * 3. 分别点击三维填充对象与二维环，断言高亮来源与两侧状态双向一致；
 * 4. 保存书签 → 改乱视图 → 恢复 → 重新加载页面（重开项目），断言同一视图恢复。
 *
 * 运行前置：`npm run dev`（5173 端口，fixture 模式即可）。
 * 运行：node tools/verify-f3-linkage-bookmark.mjs
 * 产物：docs/f3-captures/ 下的截图，供验证记录引用。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9343
const BASE = process.env.F3_BASE || 'http://localhost:5173'
// 用非 local 路由：local 演示刻意不自动恢复书签，避免与 F1 验证互相干扰
const PROJECT = 'f3-autotest'
const PAGE = `${BASE}/workspace/${PROJECT}`
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'f3-captures')

const BB = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
}

const failures = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
    return ok
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1600,1000', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回（页面可能正在导航）: ${expression.slice(0, 120)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))
/** 读取异步 API 的返回值：JSON.stringify 必须放在 await 之后 */
const evaluateAwaitJson = async (expression) =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 20000, interval = 150 } = {}) {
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

async function waitBridge() {
    const ok = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('远程控制桥就绪', ok === 1)
}

async function saveCanvasCapture(name) {
    const dataUrl = await evaluate(`__geomine.capture({ background: '#0b0f0c', pixelRatio: 1.5 })`)
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
        check(`截图 ${name}`, false, 'capture 未返回 PNG dataURL')
        return
    }
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'))
    check(`截图 ${name}`, true, `docs/f3-captures/${name}.png`)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `docs/f3-captures/${name}.png`)
}

async function mouseClick(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

/** 读取二维 ECharts 实例：序列、custom path 子路径数与横轴上限 */
async function readChart() {
    const json = await evaluate(`(async () => {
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
            // P1 起二维图还会画走廊孔（Java 模式）；这里只剔除走廊专用序列，
            // __section_highlight__ 高亮叠层仍要参与断言。
            series: option.series
                .filter(s => s.id !== '__corridor_holes__' && s.id !== '__borehole_labels__')
                .map(s => ({ id: s.id, name: s.name })),
            subpaths: paths.map(e => (e.shape.pathData.match(/M/g) || []).length),
            xAxisMax: option.xAxis?.[0]?.max,
        })
    })()`)
    return json ? JSON.parse(json) : { error: '读取失败' }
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
    await waitBridge()
    // 清掉上一次运行留下的书签/最后视图，再重载，保证从干净状态开始
    await evaluate('localStorage.clear()')
    await send('Page.reload')
    await sleep(1000)
    await waitBridge()

    // ---------- 1) 启用填充面并打开二维页签 ----------
    await evaluate('__geomine.section.enable(true)')
    const initial = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === 8) ? JSON.stringify(i) : 0
    })()`, { timeout: 30000 })
    check('B—B′ 8 对象构建', Boolean(initial), initial ? 'objectCount=8' : '超时')
    if (!initial) throw new Error('填充面构建失败')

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
    await sleep(1200)

    // ---------- 2) 注入 provider，模拟 Java 任意线响应 + 260ms 延迟 ----------
    const provider = await evaluate(`(async () => {
        window.__f3Calls = []
        window.__f3DelayMs = 260
        if (!window.__f3Fixture) {
            window.__f3Fixture = await (await fetch('/fixtures/section-bb-prime.json')).json()
        }
        __geomine.section.setProvider(async (req, opts) => {
            const call = {
                index: window.__f3Calls.length,
                a: { x: req.a.x, y: req.a.y }, b: { x: req.b.x, y: req.b.y },
                aborted: false, resolvedAt: 0,
            }
            window.__f3Calls.push(call)
            const signal = opts && opts.signal
            await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, window.__f3DelayMs)
                if (signal) signal.addEventListener('abort', () => {
                    clearTimeout(timer)
                    call.aborted = true
                    reject(new DOMException('Aborted', 'AbortError'))
                }, { once: true })
            })
            call.resolvedAt = performance.now()
            const fixture = window.__f3Fixture
            const a = { x: req.a.x, y: req.a.y }
            const b = { x: req.b.x, y: req.b.y }
            const dx = b.x - a.x, dy = b.y - a.y
            const length = Math.hypot(dx, dy) || 1
            return {
                ...fixture, a, b, lengthM: length,
                plane: {
                    anchor: { x: a.x, y: a.y },
                    normal: { x: -dy / length, y: dx / length, z: 0 },
                    intersectionOffsetM: 0.001,
                },
                algorithmVersion: 'f3-test-provider',
                objects: fixture.objects.map(o => ({ ...o })),
            }
        })
        const i = __geomine.section.info()
        return JSON.stringify({ canEditLine: i.canEditLine, hasProvider: i.hasCustomProvider })
    })()`)
    check('注入任意线 provider 后允许端点编辑',
        Boolean(provider) && JSON.parse(provider).canEditLine === true, provider ?? '')

    // ---------- 3) 启用端点拖拽，读取拖动前状态 ----------
    await evaluate('__geomine.fitView(1.8)')
    await evaluate('__geomine.section.setLineEditing(true)')
    const lineReady = await poll(`(() => {
        const l = __geomine.section.line()
        return (l && l.active && l.handleCount === 2) ? JSON.stringify(l) : 0
    })()`, { timeout: 15000 })
    check('剖面线管理器和 A/B 手柄就绪', Boolean(lineReady), lineReady ? 'handleCount=2' : '超时')
    if (!lineReady) throw new Error('剖面线未激活')
    const lineBefore = JSON.parse(lineReady)
    check('初始端点 = B—B′ 精确值',
        Math.abs(lineBefore.a.x - BB.a.x) < 1e-6 && Math.abs(lineBefore.b.x - BB.b.x) < 1e-6,
        `${lineBefore.a.x},${lineBefore.b.x}`)

    const endpoint = JSON.parse(await evaluate(`JSON.stringify(__geomine.section.endpointScreen('B'))`))
    check('端点 B 屏幕坐标可投影',
        Boolean(endpoint) && endpoint.x > 0 && endpoint.x < 1600 && endpoint.y > 60 && endpoint.y < 1000,
        endpoint ? `${endpoint.x.toFixed(0)}, ${endpoint.y.toFixed(0)}` : 'null')
    if (!endpoint) throw new Error('端点不可见，无法拖拽')

    const beforeDrag = await evaluateJson('__geomine.section.info()')

    // ---------- 4) 真实鼠标拖动端点 B ----------
    const dragDx = -170
    const dragDy = 70
    await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: endpoint.x, y: endpoint.y, button: 'none', buttons: 0,
    })
    await send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: endpoint.x, y: endpoint.y, button: 'left', buttons: 1, clickCount: 1,
    })
    for (let step = 1; step <= 6; step += 1) {
        await send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: endpoint.x + (dragDx * step) / 6,
            y: endpoint.y + (dragDy * step) / 6,
            button: 'left',
            buttons: 1,
        })
        await sleep(100)
    }
    await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: endpoint.x + dragDx, y: endpoint.y + dragDy,
        button: 'left', buttons: 0, clickCount: 1,
    })

    const afterDragJson = await poll(`(() => {
        const i = __geomine.section.info()
        if (!i.line || i.loading) return 0
        const lineLength = Math.hypot(i.line.b.x - i.line.a.x, i.line.b.y - i.line.a.y)
        if (Math.abs((i.lengthM ?? 0) - lineLength) > 0.01) return 0
        if (i.requestInfo.applied <= ${beforeDrag.requestInfo.applied}) return 0
        return JSON.stringify(i)
    })()`, { timeout: 20000 })
    check('拖动后最终响应已应用（结果长度 = 当前线长度）', Boolean(afterDragJson), afterDragJson ? '' : '超时')
    if (!afterDragJson) throw new Error('拖动联动超时')
    const afterDrag = JSON.parse(afterDragJson)

    const moved = Math.hypot(afterDrag.line.b.x - BB.b.x, afterDrag.line.b.y - BB.b.y)
    check('端点 B 已随拖动改变', moved > 1, `位移 ${moved.toFixed(2)} m`)
    const lineInfo = await evaluateJson('__geomine.section.line()')
    check('三维手柄与 store 端点一致',
        Math.abs(lineInfo.b.x - afterDrag.line.b.x) < 1e-6 && Math.abs(lineInfo.b.y - afterDrag.line.b.y) < 1e-6)
    check('请求记录：至少 3 次发起、至少 1 次取消、0 次过期丢弃',
        afterDrag.requestInfo.issued >= 3 && afterDrag.requestInfo.aborted >= 1 &&
        afterDrag.requestInfo.dropped === 0,
        JSON.stringify(afterDrag.requestInfo))
    const calls = await evaluateJson('window.__f3Calls')
    check('provider 侧确认旧请求被 abort',
        calls.filter(call => call.aborted).length >= 1,
        `calls=${calls.length} aborted=${calls.filter(call => call.aborted).length}`)
    check('最终响应端点 = 松手端点',
        Math.abs(afterDrag.a.x - afterDrag.line.a.x) < 1e-6 &&
        Math.abs(afterDrag.b.x - afterDrag.line.b.x) < 1e-6 &&
        Math.abs(afterDrag.b.y - afterDrag.line.b.y) < 1e-6,
        `respB=${afterDrag.b.x.toFixed(2)}, lineB=${afterDrag.line.b.x.toFixed(2)}`)

    const clipBefore = beforeDrag && lineBefore.clipPlane
    check('保留侧裁剪平面随线更新',
        Boolean(lineInfo.clipPlane) &&
        Math.abs(Math.hypot(lineInfo.clipPlane.normal.x, lineInfo.clipPlane.normal.y, lineInfo.clipPlane.normal.z) - 1) < 1e-6 &&
        (lineInfo.clipPlane.constant !== clipBefore?.constant || lineInfo.clipPlane.normal.y !== clipBefore?.normal.y),
        `normal=(${lineInfo.clipPlane.normal.x.toFixed(3)}, ${lineInfo.clipPlane.normal.y.toFixed(3)}, ${lineInfo.clipPlane.normal.z.toFixed(3)}) constant=${lineInfo.clipPlane.constant.toFixed(2)}`)
    check('三维填充面按新线重建（8 对象）',
        afterDrag.built?.objectCount === 8 && afterDrag.built?.ringCount === 27,
        `objectCount=${afterDrag.built?.objectCount} ringCount=${afterDrag.built?.ringCount}`)

    // 二维横轴同步到新线长度（允许 ECharts 一帧重绘延迟）
    const chartAfterDrag = await poll(`(async () => {
        const length = Math.hypot(
            __geomine.section.info().line.b.x - __geomine.section.info().line.a.x,
            __geomine.section.info().line.b.y - __geomine.section.info().line.a.y)
        return length
    })()`, { timeout: 2000 })
    await sleep(300)
    const chartDrag = await readChart()
    check('二维剖面横轴 = 拖动后线长度',
        Boolean(chartAfterDrag) && Math.abs((chartDrag.xAxisMax ?? 0) - chartAfterDrag) < 0.05,
        `xAxisMax=${chartDrag.xAxisMax} line=${chartAfterDrag}`)
    await saveCanvasCapture('f3-drag-line-3d')

    // ---------- 5) 双向高亮 ----------
    await evaluate('__geomine.section.highlight(null)')
    await evaluate(`__geomine.setView({ azimuth: 90, elevation: 8, distanceFactor: 0.75 })`)
    await sleep(500)
    // 候选中选一个屏幕位置不被工具箱/面板遮挡的对象
    const candidates = ['U04F3', 'L01', 'L02', 'C22', 'L06']
    let pick = null
    for (const code of candidates) {
        const point = JSON.parse(await evaluate(`JSON.stringify(__geomine.section.objectScreen('${code}'))`))
        if (point && point.x > 40 && point.x < 1250 && point.y > 90 && point.y < 690) {
            pick = { code, point }
            break
        }
    }
    check('找到可点击的三维填充对象', Boolean(pick), pick ? `${pick.code} @ ${pick.point.x.toFixed(0)},${pick.point.y.toFixed(0)}` : '无')
    if (pick) {
        await sleep(700) // 越过拖动后的 click 抑制窗口
        await mouseClick(pick.point.x, pick.point.y)
        const hit3d = await poll(`(() => {
            const i = __geomine.section.info()
            return (i.highlighted === '${pick.code}' && i.highlightSource === '3d') ? JSON.stringify(i) : 0
        })()`, { timeout: 8000 })
        check('点击三维对象 → 二维同步高亮（来源 3d）', Boolean(hit3d),
            hit3d ? JSON.parse(hit3d).highlighted : '未触发')
        const chartHighlight = await readChart()
        const rings = (await evaluateJson(`window.__f3Fixture.objects.find(o => o.objectCode === '${pick.code}').rings.length`))
        check('二维图出现高亮环叠层（对象环数 + 总环数）',
            chartHighlight.series.some(series => series.id === '__section_highlight__') &&
            chartHighlight.subpaths.reduce((sum, value) => sum + value, 0) === 27 + rings,
            `series=${chartHighlight.series.map(s => s.id).join(',')} M=${chartHighlight.subpaths.reduce((a, b) => a + b, 0)}`)
        await savePageShot('f3-3d-to-2d-highlight')

        // 二维 → 三维：先高亮别的对象，再在二维图里点击目标环。
        // 说明：二维填充按非零环绕规则绘制，重合区域的命中对象由 ECharts 决定，
        // 因此这里不断言“点到的必须是 U04F3”，而是断言点击确实由二维侧发起，
        // 并且三维填充面镜像到完全相同的对象（双向联动成立）。
        await evaluate(`__geomine.section.highlight('L07')`)
        const pixelJson = await evaluate(`(async () => {
            const url = performance.getEntriesByType('resource').map(e => e.name)
                .find(n => /deps\\/echarts\\.js\\?v=/.test(n))
            const mod = await import(url)
            const getInstance = mod.getInstanceByDom || mod.default?.getInstanceByDom
            const inst = getInstance && getInstance(document.querySelector('.profile-chart'))
            if (!inst) return JSON.stringify({ error: 'no chart' })
            const pos = __geomine.section.objectScreen('${pick.code}')
            const pixel = inst.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [pos.sectionPoint.sM, pos.sectionPoint.zM])
            const rect = document.querySelector('.profile-chart').getBoundingClientRect()
            return JSON.stringify({ x: rect.left + pixel[0], y: rect.top + pixel[1] })
        })()`)
        const pixel = JSON.parse(pixelJson)
        check('二维目标环屏幕坐标可计算', !pixel.error, pixel.error ?? `${pixel.x.toFixed(0)},${pixel.y.toFixed(0)}`)
        if (!pixel.error) {
            await mouseClick(pixel.x, pixel.y)
            const hit2d = await poll(`(() => {
                const i = __geomine.section.info()
                return (i.highlightSource === '2d' && i.highlighted && i.highlighted !== 'L07') ? JSON.stringify(i) : 0
            })()`, { timeout: 8000 })
            check('点击二维环 → 高亮来源为 2d', Boolean(hit2d),
                hit2d ? `${JSON.parse(hit2d).highlighted} / ${JSON.parse(hit2d).highlightSource}` : '未触发')
            if (hit2d) {
                const info2d = JSON.parse(hit2d)
                const fillHighlight = await evaluateJson('__geomine.section.info().built')
                check('三维填充面高亮状态 = 二维点击对象',
                    fillHighlight?.highlighted === info2d.highlighted,
                    `3d=${fillHighlight?.highlighted} 2d=${info2d.highlighted}`)
                const chart2d = await readChart()
                const rings2d = await evaluateJson(
                    `window.__f3Fixture.objects.find(o => o.objectCode === '${info2d.highlighted}').rings.length`)
                check('二维高亮叠层 = 被点击对象的环数',
                    chart2d.series.some(series => series.id === '__section_highlight__') &&
                    chart2d.subpaths.reduce((sum, value) => sum + value, 0) === 27 + rings2d,
                    `object=${info2d.highlighted} rings=${rings2d} M=${chart2d.subpaths.reduce((a, b) => a + b, 0)}`)
            }
        }
    }

    // ---------- 6) 书签：保存 / 恢复 / 重开项目 ----------
    // 书签恢复时 fixture 只支持 B—B′，先把线复位
    await evaluate(`__geomine.section.setLine(${JSON.stringify(BB.a)}, ${JSON.stringify(BB.b)})`)
    await poll(`(() => {
        const i = __geomine.section.info()
        return (i.line && Math.abs(i.lengthM - 12800) < 0.01 && !i.loading) ? 1 : 0
    })()`, { timeout: 10000 })
    await evaluate(`__geomine.section.setRetainedSide('RIGHT')`)
    await evaluate('__geomine.setVerticalScale(40)')
    await sleep(250) // 让竖向倍率 watcher 先作用到 geoRoot，再记录相机
    await evaluate(`__geomine.setView({ azimuth: 62, elevation: 24, distanceFactor: 1.1 })`)
    await evaluate(`__geomine.section.setVisible('L01', false)`)
    await evaluate(`__geomine.section.setOpacity('L02', 0.4)`)
    await evaluate(`__geomine.setLayerVisible('borehole', false)`)
    await evaluate('__geomine.setShowEdges(true)')
    await sleep(250)
    const savedView = await evaluateJson('__geomine.getView()')
    const saved = await evaluateAwaitJson(`__geomine.bookmarks.save('F3 书签 A')`)
    if (!saved?.id) {
        const info = await evaluate('JSON.stringify(__geomine.bookmarks.info())')
        console.log('  书签状态:', info, '视图捕获:', await evaluate('JSON.stringify(__geomine.section.info().enabled)'))
    }
    check('保存书签成功', Boolean(saved?.id), saved?.id ?? '返回 null（见上方书签状态）')
    if (!saved?.id) throw new Error('书签保存失败')
    check('书签端点 = B—B′', Math.abs(saved.a.x - BB.a.x) < 1e-6 && Math.abs(saved.b.x - BB.b.x) < 1e-6)
    check('书签保留侧 = RIGHT', saved.retainedSide === 'RIGHT', saved.retainedSide)
    check('书签竖向倍率 = 40', Math.abs(saved.displayZScale - 40) < 1e-9, String(saved.displayZScale))
    check('书签相机为工程坐标（非局部小坐标）',
        saved.camera?.positionM?.x > 1000000 && saved.camera?.positionM?.z > 0,
        JSON.stringify(saved.camera?.positionM))
    check('书签图层状态：L01 隐藏 / L02 0.4',
        saved.layerStates?.find(item => item.objectCode === 'L01')?.visible === false &&
        Math.abs((saved.layerStates?.find(item => item.objectCode === 'L02')?.opacity ?? 0) - 0.4) < 1e-9,
        `states=${saved.layerStates?.length}`)

    const storage = await evaluateJson(`(() => {
        const key = 'geomine.section-bookmarks.v1.${PROJECT}'
        const viewKey = 'geomine.section-bookmark-view.v1.${PROJECT}'
        const lastKey = 'geomine.last-section-bookmark.v1.${PROJECT}'
        return {
            list: JSON.parse(localStorage.getItem(key) || '[]'),
            view: JSON.parse(localStorage.getItem(viewKey) || '{}'),
            last: localStorage.getItem(lastKey),
        }
    })()`)
    check('书签已落本机存储（契约字段完整）',
        storage.list.length === 1 &&
        storage.list[0].a && storage.list[0].b && storage.list[0].camera &&
        Array.isArray(storage.list[0].layerStates),
        `count=${storage.list.length}`)
    check('viewState 旁路已保存（场景图层/倍率之外的状态）',
        storage.view?.[saved.id]?.layerVisible?.borehole === false &&
        storage.view?.[saved.id]?.showEdges === true,
        JSON.stringify(storage.view?.[saved.id] ?? null))
    check('记录“最后视图”指针（重开项目恢复用）', storage.last === saved.id, String(storage.last))

    // 改乱视图后再恢复
    await evaluate(`__geomine.section.setRetainedSide('LEFT')`)
    await evaluate('__geomine.setVerticalScale(20)')
    await evaluate(`__geomine.section.setVisible('L01', true)`)
    await evaluate(`__geomine.section.setOpacity('L02', 1)`)
    await evaluate(`__geomine.setLayerVisible('borehole', true)`)
    await evaluate('__geomine.setShowEdges(false)')
    await evaluate(`__geomine.setView({ azimuth: 20, elevation: 60, distanceFactor: 1.6 })`)
    await sleep(250)

    const restored = await evaluateAwaitJson(`__geomine.bookmarks.restore('${saved.id}')`)
    const restoreStateJson = await poll(`(() => {
        const i = __geomine.section.info()
        const b = __geomine.bookmarks.info()
        if (!i.built || i.loading || b.lastRestoredId !== '${saved.id}') return 0
        return JSON.stringify({
            section: i,
            verticalScale: __geomine.info().verticalScale,
            view: __geomine.getView(),
            layers: __geomine.handles.store.layerVisible,
            showEdges: __geomine.handles.store.showEdges,
        })
    })()`, { timeout: 20000 })
    check('恢复书签调用成功', restored === true, String(restored))
    check('恢复后剖面会话可读', Boolean(restoreStateJson), restoreStateJson ? '' : '超时')
    if (restoreStateJson) {
        const state = JSON.parse(restoreStateJson)
        check('恢复端点 = B—B′',
            Math.abs(state.section.line.b.x - BB.b.x) < 1e-6 && Math.abs(state.section.line.b.y - BB.b.y) < 1e-6)
        check('恢复保留侧 = RIGHT', state.section.line.retainedSide === 'RIGHT', state.section.line.retainedSide)
        check('恢复竖向倍率 = 40', Math.abs(state.verticalScale - 40) < 1e-9, String(state.verticalScale))
        check('恢复图层状态：L01 隐藏 / L02 0.4',
            state.section.objectStates.L01?.visible === false &&
            Math.abs((state.section.objectStates.L02?.opacity ?? 0) - 0.4) < 1e-9)
        check('恢复场景图层：钻孔隐藏、边缘线开启',
            state.layers?.borehole === false && state.showEdges === true,
            `borehole=${state.layers?.borehole} edges=${state.showEdges}`)
        const cameraDiff = Math.max(
            ...state.view.position.map((value, index) => Math.abs(value - savedView.position[index])),
            ...state.view.target.map((value, index) => Math.abs(value - savedView.target[index])),
        )
        check('恢复相机位姿 = 保存时位姿', cameraDiff < 1, `maxDiff=${cameraDiff.toExponential(2)}`)
    }
    await savePageShot('f3-bookmark-restored')

    // 重开项目：整页重载，自动恢复同一视图（provider 不再注入，B—B′ 夹具可直接加载）
    await send('Page.reload')
    await sleep(1000)
    await waitBridge()
    const autoJson = await poll(`(() => {
        const b = __geomine.bookmarks.info()
        const i = __geomine.section.info()
        if (b.autoRestoredId !== '${saved.id}' || !i.built) return 0
        if (i.loading) return 0
        return JSON.stringify({
            bookmark: b,
            section: i,
            verticalScale: __geomine.info().verticalScale,
            view: __geomine.getView(),
            layers: __geomine.handles.store.layerVisible,
            showEdges: __geomine.handles.store.showEdges,
        })
    })()`, { timeout: 30000 })
    check('重开项目自动恢复上次书签', Boolean(autoJson), autoJson ? '' : '超时')
    if (autoJson) {
        const auto = JSON.parse(autoJson)
        check('自动恢复：8 对象填充面已重建', auto.section.built?.objectCount === 8,
            `objectCount=${auto.section.built?.objectCount}`)
        check('自动恢复：保留侧 RIGHT / 倍率 40',
            auto.section.line.retainedSide === 'RIGHT' && Math.abs(auto.verticalScale - 40) < 1e-9,
            `${auto.section.line.retainedSide} / ${auto.verticalScale}`)
        check('自动恢复：图层状态 L01 隐藏 / L02 0.4',
            auto.section.objectStates.L01?.visible === false &&
            Math.abs((auto.section.objectStates.L02?.opacity ?? 0) - 0.4) < 1e-9)
        check('自动恢复：钻孔隐藏、边缘线开启',
            auto.layers?.borehole === false && auto.showEdges === true,
            `borehole=${auto.layers?.borehole} edges=${auto.showEdges}`)
        const autoCameraDiff = Math.max(
            ...auto.view.position.map((value, index) => Math.abs(value - savedView.position[index])),
            ...auto.view.target.map((value, index) => Math.abs(value - savedView.target[index])),
        )
        check('自动恢复：相机位姿 = 保存时位姿', autoCameraDiff < 1,
            `maxDiff=${autoCameraDiff.toExponential(2)}`)
    }
    await saveCanvasCapture('f3-bookmark-auto-restore-3d')
    await savePageShot('f3-bookmark-auto-restore-page')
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
