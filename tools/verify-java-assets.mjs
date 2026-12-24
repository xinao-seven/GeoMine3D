/**
 * Java 交付线资产与 P5-2 浏览器回归。前置 5185/18080，项目 7，正式版本 7 和备用版本 8。
 * 使用真实 Java 快照对照浏览器场景。令牌只用于请求，不写入证据。
 */
import { verifyResources } from './verify-v2-resources.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9375
const BASE = process.env.W6_BASE || 'http://localhost:5185'

const JAVA_BASE = process.env.W6_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.W6_PROJECT_ID || '7'
const VERSION_ID = process.env.W6_VERSION_ID || '7'
const ADMIN_USER = process.env.W6_ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.W6_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD
const PAGE = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.P5B_OUT_DIR || path.join(ROOT, 'docs', 'v2-p5b-fix')

const EXPECTED = {
    assetCount: 8,
    codes: ['L01', 'L02', 'U04F1', 'U04F2', 'U04F3', 'C22', 'L06', 'L07'],
    layerIndexes: [1, 2, 3, 4, 5, 6, 7, 8],
    objectCount: 8,
    ringCount: 27,
    displayZScale: 20,
    origin: { x: 37428072.48500001, y: 4300144.084999999, z: 1149.6585127075148 },
    localHalfExtent: 6400,
}

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok, detail })
}

let auth
/** 直接读 Java 接口得到期望资产清单（与浏览器面板逐项比对） */
async function fetchExpectedAssets() {
    const login = await fetch(`${JAVA_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    }).then(r => r.json())
    const token = login?.data?.accessToken
    if (!token) throw new Error('Java 登录失败，无法读取期望资产清单')
    auth = { Authorization: `Bearer ${token}` }
    const response = await fetch(`${JAVA_BASE}/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets`, {
        headers: { Authorization: `Bearer ${token}` },
    })
    if (!response.ok) throw new Error(`读取 Java 资产清单失败: HTTP ${response.status}`)
    const body = await response.json()
    return (body.data || []).slice().sort((a, b) => a.layerIndex - b.layerIndex)
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1920,1080', 'about:blank'],
    { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const network = { assetList: [], assetFiles: [], traffic: [] }

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error('CDP 求值失败')
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 120)}`)
    return result.result?.value
}

const evaluateJson = async expression => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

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
    check(`截图 ${name}`, true, `${path.relative(ROOT, OUT_DIR).split(path.sep).join("/")}/${name}.png`)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    check(`整页截图 ${name}`, true, `${path.relative(ROOT, OUT_DIR).split(path.sep).join("/")}/${name}.png`)
}

try {
    const expectedAssets = await fetchExpectedAssets()
    check('Java 接口返回 8 个资产', expectedAssets.length === EXPECTED.assetCount,
        `count=${expectedAssets.length}`)
    check('资产编码与层序 = 12-04 包 8 对象',
        expectedAssets.map(a => a.code).join(',') === EXPECTED.codes.join(',') &&
        expectedAssets.map(a => a.layerIndex).join(',') === EXPECTED.layerIndexes.join(','),
        expectedAssets.map(a => `${a.code}#${a.layerIndex}`).join(' '))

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
            return
        }
        if (message.method === 'Network.requestWillBeSent') {
            const { url, headers } = message.params.request
            if (/versions\/\d+\/(assets|boreholes|auxiliary-models)|\/static\/models/.test(url)) {
                network.traffic.push({ url, bearer: /^Bearer /.test(headers.Authorization || headers.authorization || '') })
            }
        }
        if (message.method === 'Runtime.exceptionThrown') console.warn(message.params.exceptionDetails.exception?.description)
        if (message.method === 'Network.responseReceived') {
            const { response } = message.params
            if (new RegExp(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets$`).test(response.url)) {
                network.assetList.push({ url: response.url, status: response.status, type: response.headers['content-type'] })
            }
            if (/\/assets\/\d+\/file\?variant=render$/.test(response.url)) {
                network.assetFiles.push({ url: response.url, status: response.status, type: response.headers['content-type'] })
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Emulation.setDeviceMetricsOverride', { width:1920, height:1080, deviceScaleFactor:1, mobile:false })
    await send('Page.navigate' , { url: PAGE })
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`)
    check('远程控制桥就绪', bridgeReady === 1)

    // ---------- 1. 资产面板：8 个 Java 资产 ----------
    const ready = await poll(`document.querySelectorAll('.resource-row.is-loaded').length === 8`)
    check('首屏八个地层自动加载', ready)
    const panelRows = await evaluate(`[...document.querySelectorAll('.resource-row')].map(row => ({
        key: row.dataset.key, color: row.querySelector('.name i').style.backgroundColor,
        name: row.querySelector('.name small')?.textContent
    }))`)
    check('层序、编码、名称和原色与 Java 版本清单一致', panelRows.length === 8 && panelRows.every((r,i) => {
        const asset = expectedAssets[i]
        const hex = '#' + r.color.match(/\d+/g).map(v => Number(v).toString(16).padStart(2,'0')).join('')
        return r.key === 'stratum:' + asset.code && r.name === asset.name && hex === asset.colorHex.toLowerCase()
    }))
    check('初始不取孔或辅助组', !network.traffic.some(t => /boreholes|auxiliary-models/.test(t.url)))
    check('清单只请求一次，文件请求全部带 Bearer', network.assetList.length === 1 &&
        network.traffic.length === 9 && network.traffic.every(t => t.bearer), JSON.stringify(network.traffic))
    await evaluate(`document.querySelector('[data-kind=stratum] header [data-unload]').click()`)
    await sleep(300)
    const geometriesBefore = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    await evaluate(`document.querySelector('[data-quick]').click();document.querySelector('[data-quick]').click()`)
    await poll('__geomine.info().models.length === 8')
    await sleep(400)
    check('双击一键只新增八次下载', network.assetFiles.length === 16)
    const sceneInfo = await evaluateJson('__geomine.info()')
    check('场景中 8 个模型均已注册', sceneInfo.models.length === EXPECTED.assetCount,
        `models=${sceneInfo.models.length}`)
    check('模型名称 = Java 资产名称',
        sceneInfo.models.map(m => m.name).join(',') === expectedAssets.map(a => a.name).join(','),
        sceneInfo.models.map(m => m.name).join(','))

    const modelStats = await evaluateJson(`(() => {
        const V = __geomine.handles.modelManager.getAllModels()[0]?.object.position.constructor
        const out = []
        for (const model of __geomine.handles.modelManager.getAllModels()) {
            model.object.updateMatrixWorld(true)
            const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
            let meshes = 0, triangles = 0
            const v = new V()
            model.object.traverse(node => {
                if (!node.isMesh) return
                meshes++
                const pos = node.geometry.getAttribute('position')
                triangles += (node.geometry.index?.count ?? pos.count) / 3
                for (let i = 0; i < pos.count; i += 1) {
                    v.fromBufferAttribute(pos, i)
                    node.localToWorld(v)
                    for (let k = 0; k < 3; k += 1) {
                        box.min[k] = Math.min(box.min[k], v.getComponent(k))
                        box.max[k] = Math.max(box.max[k], v.getComponent(k))
                    }
                }
            })
            const scaleZ = model.object.scale.z
            out.push({ id: model.id, name: model.name, meshes, triangles, scaleZ, box })
        }
        return out
    })()`)
    check('每个资产都有可见网格且三角化非空',
        modelStats.every(item => item.meshes > 0 && item.triangles > 0),
        modelStats.map(item => `${item.name}:${item.meshes}mesh/${Math.round(item.triangles)}tri`).join(' '))
    check(`8 个模型均乘 ${EXPECTED.displayZScale}× 竖向显示倍率`,
        modelStats.every(item => Math.abs(item.scaleZ - EXPECTED.displayZScale) < 1e-9),
        [...new Set(modelStats.map(item => item.scaleZ))].join(','))

    const union = sceneInfo.box
    check('模型平面范围 = 局部 ±6400 m（同一工程原点）',
        Math.abs(union.min[0] + EXPECTED.localHalfExtent) < 1 &&
        Math.abs(union.max[0] - EXPECTED.localHalfExtent) < 1 &&
        Math.abs(union.min[2] + EXPECTED.localHalfExtent) < 1 &&
        Math.abs(union.max[2] - EXPECTED.localHalfExtent) < 1,
        `x[${union.min[0].toFixed(1)}, ${union.max[0].toFixed(1)}] z[${union.min[2].toFixed(1)}, ${union.max[2].toFixed(1)}]`)
    check('模型竖向范围 = 真实高程 × 20（Z-up 朝向）',
        union.min[1] < 0 && union.max[1] > 2000 && union.max[1] < 5000,
        `y[${union.min[1].toFixed(1)}, ${union.max[1].toFixed(1)}]`)

    check('两轮各 8 个 render GLB（HTTP 200 / model/gltf-binary）',
        network.assetFiles.length === 2 * EXPECTED.assetCount &&
        network.assetFiles.every(item => item.status === 200 && /gltf-binary/.test(item.type || '')),
        `count=${network.assetFiles.length} status=${[...new Set(network.assetFiles.map(i => i.status))].join(',')} type=${[...new Set(network.assetFiles.map(i => i.type))].join(',')}`)
    check('下载地址覆盖全部 8 个资产 ID',
        expectedAssets.every(asset => network.assetFiles.some(file => new RegExp(`/assets/${asset.id}/file\\?variant=render$`).test(file.url))),
        network.assetFiles.map(f => f.url.match(/assets\/(\d+)\//)?.[1]).join(','))

    const geometriesLoaded = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('加载后 GPU 几何数增加', geometriesLoaded > geometriesBefore,
        `${geometriesBefore} → ${geometriesLoaded}`)

    // ---------- 3. 截图：8 层地层模型 ----------
    await evaluate(`__geomine.setView({ azimuth: 55, elevation: 32, distanceFactor: 1.05 })`)
    await sleep(500)
    await saveCanvasCapture('w6-assets-models-3d')
    await savePageShot('w6-assets-panel-java')

    // ---------- 4. B—B′ 填充面仍正常，且与模型同原点 ----------
    await evaluate('__geomine.section.enable(true)')
    const fillJson = await poll(`(() => {
        const i = __geomine.section.info()
        return (i.enabled && i.built && i.built.objectCount === ${EXPECTED.objectCount}) ? JSON.stringify(i) : 0
    })()`, { timeout: 40000 })
    const fill = fillJson ? JSON.parse(fillJson) : null
    check('B—B′ 填充面 8 对象构建完成', Boolean(fill), fill ? `objectCount=${fill.objectCount}` : '构建超时')
    if (fill) {
        check('填充面 27 环 / 三角形非空',
            fill.built.ringCount === EXPECTED.ringCount && fill.built.triangleCount > 0,
            `rings=${fill.built.ringCount} triangles=${fill.built.triangleCount}`)
        check('工作台定位基准 = Java 版本 originM',
            fill.built.originSource === 'project' &&
            ['x', 'y', 'z'].every(key => Math.abs(fill.built.origin[key] - EXPECTED.origin[key]) < 1e-6),
            `originSource=${fill.built.originSource} ${JSON.stringify(fill.built.origin)}`)

        const fillBox = await evaluateJson(`(() => {
            const root = __geomine.handles.sectionFillManager.getRoot()
            root.updateMatrixWorld(true)
            const V = root.position.constructor
            const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
            const v = new V()
            root.traverse(node => {
                if (!node.isMesh || !node.geometry?.getAttribute) return
                const pos = node.geometry.getAttribute('position')
                for (let i = 0; i < pos.count; i += 1) {
                    v.fromBufferAttribute(pos, i)
                    node.localToWorld(v)
                    for (let k = 0; k < 3; k += 1) {
                        box.min[k] = Math.min(box.min[k], v.getComponent(k))
                        box.max[k] = Math.max(box.max[k], v.getComponent(k))
                    }
                }
            })
            return box
        })()`)
        const inside = (value, min, max, tolerance) => value >= min - tolerance && value <= max + tolerance
        check('填充面落在 8 层模型的同一世界坐标范围内（同原点/同 20×）',
            inside(fillBox.min[0], union.min[0], union.max[0], 1) &&
            inside(fillBox.max[0], union.min[0], union.max[0], 1) &&
            inside(fillBox.min[2], union.min[2], union.max[2], 1) &&
            inside(fillBox.max[2], union.min[2], union.max[2], 1) &&
            inside(fillBox.min[1], union.min[1], union.max[1], 1) &&
            inside(fillBox.max[1], union.min[1], union.max[1], 1),
            `fill x[${fillBox.min[0].toFixed(1)},${fillBox.max[0].toFixed(1)}] y[${fillBox.min[1].toFixed(1)},${fillBox.max[1].toFixed(1)}]`)

        // 逐对象三角化面积 = Java 净面积（洞真实扣除）
        const storeObjects = await evaluateJson(
            '__geomine.handles.sectionStore.result.objects.map(o => ({ code: o.objectCode, netAreaM2: o.netAreaM2, ringCount: o.rings.length }))',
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
        check('填充面逐对象面积 = Java 净面积（<0.3%）',
            storeObjects.every(obj => {
                const value = meshAreas?.[obj.code]
                return Number.isFinite(value) && Math.abs(value - obj.netAreaM2) < Math.max(1, obj.netAreaM2 * 3e-3)
            }),
            storeObjects.map(obj => `${obj.code}:${((meshAreas?.[obj.code] ?? NaN) - obj.netAreaM2).toFixed(2)}`).join(' '))

        // 填充面位于地层体内部，正视角会被近侧地层遮住。打开 F3 端点编辑会启用
        // “保留侧”裁剪，切掉近侧一半后即可看到填充面嵌在模型里的真实位置。
        await evaluate('__geomine.section.setLineEditing(true)')
        await sleep(900)
        await evaluate(`__geomine.setView({ azimuth: 90, elevation: 8, distanceFactor: 0.45 })`)
        await sleep(700)
        await saveCanvasCapture('w6-assets-fill-embedded')

        // 再隐藏地层，单独留存填充面轮廓（与 W4-05 的三维填充面口径一致）
        await evaluate('__geomine.section.setLineEditing(false)')
        await evaluate(`__geomine.setLayerVisible('stratum', false)`)
        await sleep(500)
        await evaluate(`__geomine.setView({ azimuth: 90, elevation: 12, distanceFactor: 0.34 })`)
        await sleep(500)
        await saveCanvasCapture('w6-assets-fill-plane')
        await evaluate(`__geomine.setLayerVisible('stratum', true)`)
    }

    // ---------- 5. 二维纵向剖面与三维同源 ----------
    const dockOpened = await poll(`Boolean(document.querySelector('.profile-chart'))`, {timeout:4000})
    check('剖面开启后同屏渲染二维图', dockOpened === true)
    await sleep(1800)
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
            series: option.series.filter(s => !['__corridor_holes__','__borehole_labels__'].includes(s.id)).map(s => ({ id: s.id, name: s.name, first: s.data?.[0] })),
            subpaths: paths.map(e => (e.shape.pathData.match(/M/g) || []).length),
        })
    })()`)
    const chart = chartJson ? JSON.parse(chartJson) : null
    check('二维剖面图 ECharts 实例可读', Boolean(chart && !chart.error), chart?.error ?? '')
    if (chart && !chart.error) {
        check('二维图 8 个对象序列 = Java 资产对象',
            chart.series.length === EXPECTED.objectCount &&
            chart.series.map(s => s.id).join(',') === EXPECTED.codes.join(','),
            chart.series.map(s => s.id).join(','))
        check('二维图逐对象环数合计 27（纵向剖面完整）',
            chart.subpaths.reduce((a, b) => a + b, 0) === EXPECTED.ringCount,
            `M 数 ${chart.subpaths.join(',')}`)
    }
    await savePageShot('w6-assets-2d-profile')

    // ---------- 6. 无泄漏：填充面关闭 → 模型卸载 ----------
    await evaluate('__geomine.section.enable(false)')
    await sleep(800)
    const geometriesFillOff = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('关闭填充面后 GPU 几何数回到“仅模型”基线',
        geometriesFillOff === geometriesLoaded, `${geometriesLoaded} → ${geometriesFillOff}`)

    const unloaded = await evaluate(`(async () => {
        const store = __geomine.handles.store
        for (;;) {
            const model = __geomine.handles.modelManager.getModelsByType('stratum')[0]
            if (!model) return true
            store.requestUnloadModel({ type: 'stratum', id: model.id })
            const deadline = Date.now() + 8000
            while (Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 120))
                if (!__geomine.handles.modelManager.getModel(model.id)) break
            }
        }
    })()`)
    const geometriesUnloaded = await evaluate('__geomine.handles.rendererManager.renderer.info.memory.geometries')
    check('8 个模型全部卸载', unloaded === true &&
        (await evaluate('__geomine.info().models.length')) === 0)
    check('卸载后 GPU 几何数回到页面基线（无泄漏）',
        geometriesUnloaded === geometriesBefore, `${geometriesLoaded} → ${geometriesUnloaded}（基线 ${geometriesBefore}）`)

    const resources = await verifyResources({ evaluate, poll, check, send, savePageShot, network,
        auth, api: `${JAVA_BASE}/projects/${PROJECT_ID}/versions/${VERSION_ID}`, page: PAGE })
    const failures = checks.filter(item => !item.ok)
    const evidence = {
        capturedAt: new Date().toISOString(),
        page: PAGE,
        java: { base: JAVA_BASE, projectId: PROJECT_ID, versionId: VERSION_ID },
        expected: {
            ...EXPECTED,
            assets: expectedAssets.map(a => ({
                id: a.id, code: a.code, name: a.name, layerIndex: a.layerIndex, colorHex: a.colorHex,
            })),
        },
        resources, panelRows,
        modelStats,
        sceneBox: union,
        fill: fill ? { objectCount: fill.objectCount, ringCount: fill.ringCount, built: fill.built } : null,
        chart: chart && !chart.error ? { series: chart.series.map(s => s.id), subpaths: chart.subpaths } : chart,
        network: {
            assetList: network.assetList,
            assetFileCount: network.assetFiles.length,
            assetFiles: network.assetFiles.map(f => f.url),
        },
        geometries: { before: geometriesBefore, loaded: geometriesLoaded, fillOff: geometriesFillOff, unloaded: geometriesUnloaded },
        checks,
        failures: failures.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'p5b-evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
    if (failures.length) {
        console.error('失败项：', failures.map(item => item.name).join(' | '))
        process.exitCode = 1
    }
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
