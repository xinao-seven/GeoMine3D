/**
 * P6a 数据与基准验收（方案 §2 / §5）。
 *
 * 1. 直连 Java 18080 读取项目 7 / 版本 7 的 P、V、A、H（全量 RESOURCE 与冻结 SNAPSHOT）、
 *    E（auxiliary-models）、F（settlement-fields），用脚本内独立实现复算 §5 对账数字；
 * 2. 打开交付前端 5185 的统计页，核对页面/统计 store 与独立复算一致（默认全量，可切冻结），
 *    并确认统计只请求元数据端点（无 GLB 下载、无位移二进制、无分析请求、无 Python 代理）；
 * 3. 在浏览器中动态 import 纯函数模块，注入异常输入验证分箱/缺失/负厚/未识别层位/空数组等规则。
 *
 * 前置：Java 18080（project 7 / version 7）+ 交付前端 5185 运行中。
 * 运行：node tools/verify-p6-data.mjs
 * 产物：docs/v2-p6-redesign/p6a-reconciliation.json
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.P6A_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P6A_CDP_PORT || 9385)
const BASE = process.env.P6A_BASE || 'http://localhost:5185'
const JAVA = process.env.P6A_JAVA_BASE || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.P6A_PROJECT_ID || '7'
const VERSION_ID = process.env.P6A_VERSION_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'docs', 'v2-p6-redesign')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '') })
    return Boolean(ok)
}
function close(a, b, tol = 1e-6) {
    return typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol
}
function round(value, digits = 3) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return null
    const f = 10 ** digits
    return Math.round(Number(value) * f) / f
}
function nearArray(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
        && a.every((item, index) => close(Number(item), Number(b[index]), 1e-6))
}

mkdirSync(OUT_DIR, { recursive: true })

// ==================== Java 登录与读取 ====================
let token = ''
async function login() {
    const response = await fetch(`${JAVA}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })
    const body = await response.json()
    if (!response.ok || !body?.data?.accessToken) throw new Error(`Java 登录失败 HTTP ${response.status}`)
    token = body.data.accessToken
    return token
}
async function javaGet(pathname) {
    const response = await fetch(`${JAVA}${pathname}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`Java GET ${pathname} HTTP ${response.status}`)
    return (await response.json()).data
}

// ==================== 独立复算（不引用前端实现） ====================
function finite(raw) {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
    if (typeof raw === 'string') {
        const text = raw.trim()
        if (!text) return null
        const value = Number(text)
        return Number.isFinite(value) ? value : null
    }
    return null
}
function independentHistogram(values, bins = 8) {
    const valid = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b)
    if (!valid.length) return { valid: 0, min: null, max: null, mean: null, counts: [] }
    const min = valid[0]
    const max = valid[valid.length - 1]
    const mean = valid.reduce((s, v) => s + v, 0) / valid.length
    if (max - min <= 1e-12) return { valid: valid.length, min, max, mean, counts: [valid.length] }
    const step = (max - min) / bins
    const counts = new Array(bins).fill(0)
    for (const value of valid) {
        const index = Math.min(bins - 1, Math.max(0, Math.floor((value - min) / step)))
        counts[index] += 1
    }
    return { valid: valid.length, min, max, mean, counts }
}
function independentSource(boreholes) {
    let segments = 0
    let thicknessMissing = 0
    let negative = 0
    let zero = 0
    const thickness = []
    const collar = []
    let collarMissing = 0
    const depths = []
    let depthMissing = 0
    let xyValid = 0
    let xyMissing = 0
    const xs = []
    const ys = []
    const sourceVersions = new Set()
    let incomplete = 0
    for (const hole of boreholes) {
        if (hole.modelVersionId) sourceVersions.add(String(hole.modelVersionId))
        const z = finite(hole.collarZM)
        if (z === null) collarMissing += 1
        else collar.push(z)
        const d = finite(hole.totalDepthM)
        if (d === null) depthMissing += 1
        else depths.push(d)
        const x = finite(hole.xM)
        const y = finite(hole.yM)
        if (x === null || y === null) xyMissing += 1
        else { xyValid += 1; xs.push(x); ys.push(y) }
        if (!Array.isArray(hole.segments) || !hole.segments.length) incomplete += 1
        for (const seg of hole.segments ?? []) {
            segments += 1
            const top = finite(seg.topDepthM)
            const bottom = finite(seg.bottomDepthM)
            if (top === null || bottom === null) { thicknessMissing += 1; continue }
            const diff = bottom - top
            if (!Number.isFinite(diff)) { thicknessMissing += 1; continue }
            if (diff < 0) { negative += 1; continue }
            if (diff === 0) zero += 1
            thickness.push(diff === 0 ? 0 : diff)
        }
    }
    const sum = depths.reduce((s, v) => s + v, 0)
    return {
        holes: boreholes.length,
        segments,
        sourceVersions: [...sourceVersions],
        depth: {
            valid: depths.length,
            missing: depthMissing,
            sum,
            mean: depths.length ? sum / depths.length : null,
            min: depths.length ? Math.min(...depths) : null,
            max: depths.length ? Math.max(...depths) : null,
        },
        collar: {
            valid: collar.length,
            missing: collarMissing,
            min: collar.length ? Math.min(...collar) : null,
            max: collar.length ? Math.max(...collar) : null,
            mean: collar.length ? collar.reduce((s, v) => s + v, 0) / collar.length : null,
            histogram: independentHistogram(collar, 8),
        },
        thickness: {
            valid: thickness.length,
            missing: thicknessMissing,
            negative,
            zero,
            min: thickness.length ? Math.min(...thickness) : null,
            max: thickness.length ? Math.max(...thickness) : null,
            mean: thickness.length ? thickness.reduce((s, v) => s + v, 0) / thickness.length : null,
            histogram: independentHistogram(thickness, 8),
        },
        xy: {
            valid: xyValid,
            missing: xyMissing,
            xMin: xs.length ? Math.min(...xs) : null,
            xMax: xs.length ? Math.max(...xs) : null,
            yMin: ys.length ? Math.min(...ys) : null,
            yMax: ys.length ? Math.max(...ys) : null,
        },
        incomplete,
    }
}
function independentAssets(assets) {
    const blocked = new Set(['roadway', 'roadways', 'workingface', 'working_face', 'workingfaces', 'working_faces', 'auxiliary', 'settlement'])
    const strata = assets.filter(asset => !blocked.has(String(asset.kind ?? '').trim().toLowerCase()))
    const kindCount = { explicit: 0, implicit: 0, other: 0 }
    let hashesComplete = 0
    let sharedGeometry = 0
    let unidentified = 0
    const layers = new Set()
    const catalog = []
    for (const asset of strata) {
        const kind = String(asset.kind ?? '').trim().toLowerCase()
        if (kind === 'explicit') kindCount.explicit += 1
        else if (kind === 'implicit') kindCount.implicit += 1
        else kindCount.other += 1
        if (String(asset.renderSha256 ?? '').trim() && String(asset.shellSha256 ?? '').trim()) hashesComplete += 1
        if (asset.sharedGeometry === true) sharedGeometry += 1
        const formal = String(asset.layerCode ?? asset.layer_code ?? asset.metadata?.layerCode ?? '').trim()
        const name = String(asset.name ?? '').trim()
        const code = String(asset.code ?? '').trim()
        let key
        if (!formal && !name && !code) { unidentified += 1; key = `unidentified:${asset.id ?? catalog.length}` }
        else if (formal) key = `code:${formal}`
        else if (name) key = `name:${name}`
        else key = `code:${code}`
        layers.add(key)
        catalog.push({
            id: String(asset.id ?? ''), code, name, kind: String(asset.kind ?? ''), layerIndex: asset.layerIndex,
            layerKey: key, hasRender: Boolean(String(asset.renderSha256 ?? '').trim()),
            hasShell: Boolean(String(asset.shellSha256 ?? '').trim()), sharedGeometry: asset.sharedGeometry === true,
            unidentified: !formal && !name && !code,
        })
    }
    catalog.sort((a, b) => (a.layerIndex ?? Number.MAX_SAFE_INTEGER) - (b.layerIndex ?? Number.MAX_SAFE_INTEGER))
    return {
        objects: strata.length,
        layers: layers.size,
        kindCount,
        hashesComplete,
        sharedGeometry,
        unidentified,
        catalog,
        sample: strata.map(asset => ({ code: asset.code, name: asset.name, kind: asset.kind, layerIndex: asset.layerIndex })),
    }
}
function independentAuxiliary(aux) {
    const rows = aux.map(item => ({
        id: String(item.id), kind: String(item.kind ?? ''), code: String(item.code ?? ''),
        shiftM: finite(item.shiftM), shiftApplied: typeof item.shiftApplied === 'boolean' ? item.shiftApplied : null,
    }))
    const roadways = rows.filter(row => ['roadway', 'roadways'].includes(row.kind.toLowerCase()))
    const workingFaces = rows.filter(row => ['workingface', 'working_face', 'workingfaces', 'working_faces'].includes(row.kind.toLowerCase()))
    return { total: rows.length, roadways, workingFaces, rows }
}
function independentSettlement(fields) {
    return fields.map(field => ({
        id: String(field.id),
        fieldName: String(field.fieldName ?? ''),
        dataKind: String(field.dataKind ?? ''),
        maxSubsidenceM: finite(field.maxSubsidenceM),
        stageCount: finite(field.stageCount),
        layerCount: finite(field.layerCount),
        vertexCount: finite(field.vertexCount),
        dataSha256: String(field.dataSha256 ?? ''),
        stages: (Array.isArray(field.stages) ? field.stages : []).map(stage => ({
            index: finite(stage.index),
            months: finite(stage.months),
            maxSubsidenceM: finite(stage.maxSubsidenceM),
            affectedVertices: finite(stage.affectedVertices),
        })).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)),
    }))
}

// ==================== CDP ====================
const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const consoleErrors = []
const requests = []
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
const evaluateJson = async expr => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expr})))()`))
async function poll(expr, { timeout = 40000, interval = 180 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航中 */ }
        await sleep(interval)
    }
    return null
}
async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 30000 })
    await sleep(400)
}
function attrNumber(value) {
    if (value === '' || value === undefined || value === null) return null
    const n = Number(value)
    return Number.isFinite(n) ? n : null
}
function assertSourceAgainstJava(label, dom, info, expected) {
    check(`${label}：孔/段/来源版本 = ${expected.holes} / ${expected.segments} / ${expected.sourceVersions.join(',')}`,
        dom.holes === String(expected.holes) && dom.segments === String(expected.segments)
        && info?.holes?.count === expected.holes && info?.holes?.segmentCount === expected.segments
        && expected.sourceVersions.every(v => info?.holes?.sourceVersionIds?.includes(v))
        && info?.holes?.sourceVersion === expected.sourceVersions.join(','),
        JSON.stringify({ dom: [dom.holes, dom.segments], info: [info?.holes?.count, info?.holes?.segmentCount, info?.holes?.sourceVersion] }))
    check(`${label}：总进尺 ${expected.depth.sum.toFixed(2)} m / 均值 ${expected.depth.mean.toFixed(3)} / 范围`,
        close(info?.holes?.depth?.sum, expected.depth.sum, 0.02)
        && close(info?.holes?.depth?.mean, expected.depth.mean, 0.001)
        && close(info?.holes?.depth?.min, expected.depth.min, 0.001)
        && close(info?.holes?.depth?.max, expected.depth.max, 0.001)
        && info?.holes?.depth?.validCount === expected.depth.valid
        && info?.holes?.depth?.missingCount === expected.depth.missing,
        JSON.stringify(info?.holes?.depth))
    check(`${label}：孔口高程范围/均值与 8 箱`,
        close(info?.holes?.collar?.min, expected.collar.min, 0.001)
        && close(info?.holes?.collar?.max, expected.collar.max, 0.001)
        && close(info?.holes?.collar?.mean, expected.collar.mean, 0.001)
        && info?.holes?.collar?.validCount === expected.collar.valid
        && info?.holes?.collar?.missingCount === expected.collar.missing
        && nearArray(info?.elevation?.counts, expected.collar.histogram.counts)
        && info?.elevation?.binTotal === expected.collar.histogram.valid
        && nearArray(dom.elevationBins.map(bin => bin.count), expected.collar.histogram.counts),
        JSON.stringify({ counts: info?.elevation?.counts, expected: expected.collar.histogram.counts }))
    check(`${label}：层厚范围/均值/有效/缺失/负厚/零厚与 8 箱`,
        close(info?.holes?.thickness?.min, expected.thickness.min, 0.001)
        && close(info?.holes?.thickness?.max, expected.thickness.max, 0.001)
        && close(info?.holes?.thickness?.mean, expected.thickness.mean, 0.001)
        && info?.holes?.thickness?.validCount === expected.thickness.valid
        && info?.holes?.thickness?.missingCount === expected.thickness.missing
        && info?.holes?.thickness?.negativeCount === expected.thickness.negative
        && info?.holes?.thickness?.zeroCount === expected.thickness.zero
        && nearArray(info?.thickness?.counts, expected.thickness.histogram.counts)
        && info?.thickness?.binTotal === expected.thickness.histogram.valid
        && nearArray(dom.thicknessBins.map(bin => bin.count), expected.thickness.histogram.counts),
        JSON.stringify({ counts: info?.thickness?.counts, expected: expected.thickness.histogram.counts }))
    check(`${label}：孔位有效/缺坐标与 XY 范围`,
        info?.holes?.xy?.validCount === expected.xy.valid
        && info?.holes?.xy?.missingCount === expected.xy.missing
        && close(info?.holes?.xy?.xMin, expected.xy.xMin, 0.001)
        && close(info?.holes?.xy?.xMax, expected.xy.xMax, 0.001)
        && close(info?.holes?.xy?.yMin, expected.xy.yMin, 0.001)
        && close(info?.holes?.xy?.yMax, expected.xy.yMax, 0.001)
        && info?.holes?.xy?.points?.length === expected.xy.valid,
        JSON.stringify(info?.holes?.xy && { x: [info.holes.xy.xMin, info.holes.xy.xMax], y: [info.holes.xy.yMin, info.holes.xy.yMax] }))
    // 分箱边界：逐箱 start/end 米制与 `floor((v-min)/step)` 一致，末箱含最大值
    const stepT = expected.thickness.histogram.counts.length > 1
        ? (expected.thickness.max - expected.thickness.min) / 8 : 0
    const stepE = expected.collar.histogram.counts.length > 1
        ? (expected.collar.max - expected.collar.min) / 8 : 0
    check(`${label}：直方图米制左闭右开边界与末箱含最大值`,
        info?.thickness?.bins?.length === 8
        && close(info.thickness.bins[0].startM, expected.thickness.min, 0.001)
        && close(info.thickness.bins[7].endM, expected.thickness.max, 0.001)
        && (!stepT || close(info.thickness.bins[1].startM, expected.thickness.min + stepT, 0.002))
        && info?.elevation?.bins?.length === 8
        && close(info.elevation.bins[0].startM, expected.collar.min, 0.001)
        && close(info.elevation.bins[7].endM, expected.collar.max, 0.001)
        && (!stepE || close(info.elevation.bins[1].startM, expected.collar.min + stepE, 0.002)),
        JSON.stringify({
            thickness: info?.thickness?.bins?.[0],
            elevation: info?.elevation?.bins?.[0],
        }))
}

try {
    await login()
    const [project, version, assets, snapshotHoles, resourceHoles, auxiliary, settlementFields] = await Promise.all([
        javaGet(`/projects/${PROJECT_ID}`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/assets`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/boreholes`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/boreholes?scope=RESOURCE`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/auxiliary-models`),
        javaGet(`/projects/${PROJECT_ID}/versions/${VERSION_ID}/settlement-fields`),
    ])
    const expected = {
        project: { id: String(project.id), name: project.name, activeVersionId: String(project.activeVersionId), crsKey: project.crsKey },
        version: {
            id: String(version.id), versionNo: version.versionNo, state: version.state, crsKey: version.crsKey,
            originM: version.originM, displayZScale: version.displayZScale,
            catalogSha256: version.catalogSha256, packageManifestSha256: version.packageManifestSha256,
            boreholeSnapshotSha256: version.boreholeSnapshotSha256,
        },
        assets: independentAssets(assets),
        snapshot: independentSource(snapshotHoles),
        resource: independentSource(resourceHoles),
        auxiliary: independentAuxiliary(auxiliary),
        settlement: independentSettlement(settlementFields),
    }

    // 先核对脚本自身对 §5 基准的复算（数值变化时保留新旧摘要便于排查）
    check('Java 项目/版本身份与 §5 基准一致（锦界 / activeVersionId=7 / V7 READY / GK / 20×）',
        expected.project.name === '锦界煤矿三维地质模型' && expected.project.activeVersionId === '7'
        && expected.version.id === '7' && expected.version.state === 'READY'
        && expected.version.crsKey === 'Gauss-Kruger' && expected.version.displayZScale === 20
        && close(expected.version.originM?.x, 37428072.485, 0.001)
        && close(expected.version.originM?.y, 4300144.085, 0.001)
        && close(expected.version.originM?.z, 1149.659, 0.001)
        && expected.version.catalogSha256.startsWith('0f335cc82a03')
        && expected.version.packageManifestSha256.startsWith('ebb32e1c6e93')
        && expected.version.boreholeSnapshotSha256.startsWith('6dbdabd62f34'),
        JSON.stringify({ project: expected.project, versionId: expected.version.id, origin: expected.version.originM }))
    check('Java 独立复算 §5.2 全量 182/3268、冻结 12/268、总进尺 25399.53 / 1871.32 m',
        expected.resource.holes === 182 && expected.resource.segments === 3268
        && expected.snapshot.holes === 12 && expected.snapshot.segments === 268
        && round(expected.resource.depth.sum, 2) === 25399.53
        && round(expected.snapshot.depth.sum, 2) === 1871.32,
        JSON.stringify({
            resource: [expected.resource.holes, expected.resource.segments, round(expected.resource.depth.sum, 2)],
            snapshot: [expected.snapshot.holes, expected.snapshot.segments, round(expected.snapshot.depth.sum, 2)],
        }))
    check('Java 独立复算 §5.2 高程/厚度 8 箱与 §5 表一致（全量/冻结）',
        nearArray(expected.resource.collar.histogram.counts, [11, 23, 39, 35, 35, 23, 10, 6])
        && nearArray(expected.snapshot.collar.histogram.counts, [3, 0, 2, 3, 1, 2, 0, 1])
        && nearArray(expected.resource.thickness.histogram.counts, [2746, 329, 100, 36, 31, 16, 8, 2])
        && nearArray(expected.snapshot.thickness.histogram.counts, [207, 37, 11, 5, 2, 4, 1, 1])
        && expected.resource.thickness.zero === 4 && expected.snapshot.thickness.zero === 0
        && expected.resource.thickness.negative === 0 && expected.snapshot.thickness.negative === 0,
        JSON.stringify({
            eRes: expected.resource.collar.histogram.counts,
            tRes: expected.resource.thickness.histogram.counts,
            eSnap: expected.snapshot.collar.histogram.counts,
            tSnap: expected.snapshot.thickness.histogram.counts,
        }))
    check('Java 独立复算 §5.1 地层资产 8 对象 / 8 层 / 显式 5 / 隐式 3 / 其他 0 / 哈希齐备 8 / 共享 8',
        expected.assets.objects === 8 && expected.assets.layers === 8
        && expected.assets.kindCount.explicit === 5 && expected.assets.kindCount.implicit === 3
        && expected.assets.kindCount.other === 0
        && expected.assets.hashesComplete === 8 && expected.assets.sharedGeometry === 8
        && expected.assets.unidentified === 0,
        JSON.stringify({ objects: expected.assets.objects, layers: expected.assets.layers, kinds: expected.assets.kindCount }))
    check('Java 独立复算 §5.1 分层目录顺序与编码',
        expected.assets.catalog.map(row => row.code).join(',') === 'L01,L02,U04F1,U04F2,U04F3,C22,L06,L07'
        && expected.assets.catalog.map(row => row.name).join(',') === '风积砂层,土层,砂岩,粉砂岩,泥岩,局部煤2-2,煤3-1,下伏岩层（理论层）',
        expected.assets.catalog.map(row => `${row.code}:${row.name}`).join(' | '))
    check('Java 独立复算 §5.1 工程资产：roadway/workingFace 各 1 份，shiftM=0.321506，shiftApplied=true',
        expected.auxiliary.total === 2
        && expected.auxiliary.roadways.length === 1 && expected.auxiliary.workingFaces.length === 1
        && expected.auxiliary.rows.every(row => close(row.shiftM, 0.321506, 1e-6) && row.shiftApplied === true)
        && expected.auxiliary.rows.some(row => row.code === 'roadways')
        && expected.auxiliary.rows.some(row => row.code === 'working_faces'),
        JSON.stringify(expected.auxiliary.rows))
    check('Java 独立复算 §5.1 沉陷场 1 场（formal_8obj_pim_v1 / simulated / 8 层 / 344047 顶点 / 4 期 / 峰值 3.905972）',
        expected.settlement.length === 1
        && expected.settlement[0].id === '1' && expected.settlement[0].fieldName === 'formal_8obj_pim_v1'
        && expected.settlement[0].dataKind === 'simulated' && expected.settlement[0].layerCount === 8
        && expected.settlement[0].vertexCount === 344047 && expected.settlement[0].stageCount === 4
        && expected.settlement[0].dataSha256.startsWith('413309872fdd')
        && round(expected.settlement[0].maxSubsidenceM, 3) === 3.906
        && nearArray(expected.settlement[0].stages.map(s => s.months), [0, 3, 6, 12])
        && nearArray(expected.settlement[0].stages.map(s => round(s.maxSubsidenceM, 3)), [0, 1.823, 3.084, 3.906])
        && nearArray(expected.settlement[0].stages.map(s => s.affectedVertices), [0, 195512, 206014, 209513]),
        JSON.stringify(expected.settlement))

    // ==================== 浏览器页面核对 ====================
    await sleep(1200)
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
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'exception')
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            consoleErrors.push((message.params.args || []).map(arg => arg.value || arg.description || '').join(' '))
        }
        if (message.method === 'Network.requestWillBeSent') {
            const request = message.params.request
            requests.push({ url: request.url, method: request.method })
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    const pageUrl = `${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&mode=statistics&stat=mine&scope=RESOURCE&remote=1`
    requests.length = 0
    await navigate(pageUrl)
    const ready = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.loaded === '1' && p.dataset.loading !== '1'
            && p.dataset.view === 'mine' && p.dataset.source === 'RESOURCE'
            && p.dataset.boreholesCount === '182' && p.dataset.segmentsCount === '3268' ? 1 : 0
    })()`, { timeout: 60000 })
    check('统计页默认进入 stat=mine & scope=RESOURCE 并加载全量实测数据', ready === 1,
        await evaluate('location.pathname + location.search'))
    await sleep(500)

    const readDom = () => evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return {
            view: p?.dataset.view, source: p?.dataset.source, unit: p?.dataset.unit,
            binCount: p?.dataset.binCount, loading: p?.dataset.loading,
            assets: p?.dataset.assetsCount, layers: p?.dataset.layersCount,
            holes: p?.dataset.boreholesCount, segments: p?.dataset.segmentsCount,
            thicknessValid: Number(p?.dataset.thicknessValid),
            thicknessMissing: Number(p?.dataset.thicknessMissing),
            thicknessNegative: Number(p?.dataset.thicknessNegative),
            thicknessZero: Number(p?.dataset.thicknessZero),
            thicknessBinTotal: Number(p?.dataset.thicknessBinTotal),
            thicknessBins: JSON.parse(p?.dataset.thicknessBins || '[]'),
            elevationValid: Number(p?.dataset.elevationValid),
            elevationMissing: Number(p?.dataset.elevationMissing),
            elevationBinTotal: Number(p?.dataset.elevationBinTotal),
            elevationBins: JSON.parse(p?.dataset.elevationBins || '[]'),
            sourceVersion: p?.dataset.sourceVersion,
            roadways: p?.dataset.roadwaysCount, workingFaces: p?.dataset.workingfacesCount,
            settlement: p?.dataset.settlementCount,
        }
    })()`)
    const domRes = await readDom()
    const infoRes = await evaluateJson('window.__geomine.statistics.info()')
    check('页面根节点与 Java 独立复算基础计数一致（8/8/182/3268/2 工程/1 场）',
        domRes.view === 'mine' && domRes.source === 'RESOURCE'
        && domRes.assets === '8' && domRes.layers === '8'
        && domRes.holes === '182' && domRes.segments === '3268'
        && domRes.roadways === '1' && domRes.workingFaces === '1' && domRes.settlement === '1'
        && domRes.thicknessValid === 3268 && domRes.thicknessBinTotal === 3268
        && domRes.elevationValid === 182 && domRes.elevationBinTotal === 182,
        JSON.stringify({ dom: [domRes.assets, domRes.layers, domRes.holes, domRes.segments], eng: [domRes.roadways, domRes.workingFaces], field: domRes.settlement }))
    assertSourceAgainstJava('全量 RESOURCE', domRes, infoRes, expected.resource)
    check('全量 RESOURCE：页面标注来源版本 8（当前模型 7，不切换工作台版本）',
        domRes.sourceVersion === '8' && infoRes?.version?.id === '7'
        && infoRes?.sourceVersion === '8'
        && await evaluate(`document.body.innerText.includes('当前模型 7') && document.body.innerText.includes('全量实测来自版本 8')`),
        `sourceVersion=${domRes.sourceVersion} version=${infoRes?.version?.id}`)

    // 工程/沉陷元数据与 Java 一致性（从 store debugInfo 与页面核对）
    check('页面工程资产元数据：roadway/workingFace 各 1 份，shiftM=0.321506，shiftApplied=true',
        infoRes?.engineering?.total === 2
        && infoRes?.engineering?.roadways?.count === 1
        && infoRes?.engineering?.workingFaces?.count === 1
        && infoRes?.engineering?.rows?.length === 2
        && infoRes.engineering.rows.every(row => close(row.shiftM, 0.321506, 1e-6) && row.shiftApplied === true),
        JSON.stringify(infoRes?.engineering?.rows))
    check('页面沉陷场元数据：1 场 4 期，峰值 3.905972 / 3.906 m，阶段与 affectedVertices 一致',
        infoRes?.settlement?.count === 1
        && infoRes?.settlement?.fields?.[0]?.fieldName === 'formal_8obj_pim_v1'
        && infoRes?.settlement?.fields?.[0]?.dataKind === 'simulated'
        && infoRes?.settlement?.fields?.[0]?.stageCount === 4
        && infoRes?.settlement?.fields?.[0]?.layerCount === 8
        && infoRes?.settlement?.fields?.[0]?.vertexCount === 344047
        && close(infoRes?.settlement?.fields?.[0]?.maxSubsidenceM, 3.9059722423553467, 1e-6)
        && nearArray(infoRes?.settlement?.fields?.[0]?.stages?.map(s => s.months), [0, 3, 6, 12])
        && nearArray(infoRes?.settlement?.fields?.[0]?.stages?.map(s => s.affectedVertices), [0, 195512, 206014, 209513]),
        JSON.stringify(infoRes?.settlement?.fields?.[0]?.stages?.map(s => [s.months, s.maxSubsidenceM, s.affectedVertices])))

    // 统计加载网络：只读元数据端点，无 GLB/位移二进制/分析请求
    const statsRequests = requests.slice()
    const forbidden = statsRequests.filter(req => {
        const url = req.url
        return /\/assets\/[^/]+\/file/.test(url)
            || /\/settlement-fields\/[^/]+\/(data|manifest|profile)/.test(url)
            || /\/auxiliary-models\/[^/]+\/file/.test(url)
            || /\/java-api\/v1\/projects\/[^/]+\/analysis\//.test(url)
    })
    const allowedMeta = statsRequests.filter(req => /\/java-api\/v1\/projects\/7(\/versions\/7)?(\/(assets|boreholes|auxiliary-models|settlement-fields))?(\?|$)/.test(req.url))
    check('统计首屏只请求 Java 元数据端点（无 GLB / 位移二进制 / 分析请求）',
        forbidden.length === 0 && allowedMeta.length >= 5,
        `forbidden=${forbidden.map(r => r.url).join(' | ')}`)
    const pythonProxyRequests = statsRequests.filter(req => {
        try {
            const pathname = new URL(req.url).pathname
            return (pathname.startsWith('/api/') && !pathname.startsWith('/api/v1/remote'))
                || pathname.startsWith('/static/') || pathname.startsWith('/data/')
        } catch { return false }
    })
    check('统计首屏无 Python 业务代理 / 静态目录请求',
        pythonProxyRequests.length === 0,
        pythonProxyRequests.map(r => r.url).join(' | '))

    // 切冻结快照
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('冻结'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    const snapReady = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.source === 'SNAPSHOT' && p.dataset.loading !== '1'
            && p.dataset.boreholesCount === '12' && p.dataset.segmentsCount === '268' ? 1 : 0
    })()`, { timeout: 30000 })
    check('切换冻结快照：地址 scope=SNAPSHOT，其他卡片不闪空，12 孔 / 268 段', snapReady === 1,
        await evaluate('location.search'))
    await sleep(300)
    const domSnap = await readDom()
    const infoSnap = await evaluateJson('window.__geomine.statistics.info()')
    assertSourceAgainstJava('冻结 SNAPSHOT', domSnap, infoSnap, expected.snapshot)
    check('冻结 SNAPSHOT：页面标注来源版本 7，来源切换清选孔/选箱', domSnap.sourceVersion === '7'
        && infoSnap?.version?.id === '7' && infoSnap?.source === 'SNAPSHOT'
        && infoSnap?.selectedHoleCode === null && infoSnap?.selectedBin === null,
        `sourceVersion=${domSnap.sourceVersion}`)

    // 切回默认全量
    await evaluate(`(() => {
        const label = [...document.querySelectorAll('[data-testid="stat-source-select"] .el-radio-button')]
            .find(el => el.textContent.includes('全量'))
        ;(label?.querySelector('.el-radio-button__inner') || label)?.click()
        return true
    })()`)
    const backRes = await poll(`(() => {
        const p = document.querySelector('[data-testid="statistics-panel"]')
        return p && p.dataset.source === 'RESOURCE' && p.dataset.loading !== '1'
            && p.dataset.boreholesCount === '182' ? 1 : 0
    })()`, { timeout: 30000 })
    check('可切回全量实测 182 孔', backRes === 1)

    // ==================== 异常输入纯函数测试（浏览器动态 import Vite 模块） ====================
    const abnormal = await evaluateJson(`(async () => {
        const stats = await import('/src/analysis/statistics.ts')
        const geology = await import('/src/domain/geology.ts')
        const cases = []
        const add = (name, ok, detail) => cases.push({ name, ok: Boolean(ok), detail })
        const near = (a, b, t = 1e-9) => Math.abs(a - b) <= t

        // 1) 严格数值解析：null/空串/布尔/非有限 → null，真实 0 保留
        add('parseFiniteNumber：0 与 "0" 有效，null/空串/布尔/非有限为 null',
            stats.parseFiniteNumber(0) === 0
            && stats.parseFiniteNumber('0') === 0
            && stats.parseFiniteNumber(' 12.5 ') === 12.5
            && stats.parseFiniteNumber(null) === null
            && stats.parseFiniteNumber(undefined) === null
            && stats.parseFiniteNumber('') === null
            && stats.parseFiniteNumber('   ') === null
            && stats.parseFiniteNumber(true) === null
            && stats.parseFiniteNumber(false) === null
            && stats.parseFiniteNumber(Number.NaN) === null
            && stats.parseFiniteNumber(Number.POSITIVE_INFINITY) === null
            && stats.parseFiniteNumber(-Infinity) === null,
            'strict finite parse')

        // 2) 缺失/非有限不计入箱，真实 0 有效
        const mixed = stats.buildHistogram([0, null, '', '  ', NaN, Infinity, -Infinity, undefined, true, false, '5'], 8, 'm')
        add('buildHistogram：混入空/非有限/布尔不计箱，真实 0 与数字串有效',
            mixed.validCount === 2 && mixed.missingCount === 9 && mixed.binTotal === 2
            && mixed.min === 0 && mixed.max === 5 && mixed.mean === 2.5
            && mixed.counts.reduce((a, b) => a + b, 0) === 2,
            JSON.stringify({ valid: mixed.validCount, missing: mixed.missingCount, min: mixed.min, max: mixed.max, counts: mixed.counts }))

        // 3) 左闭右开 + 末箱含最大值
        const edge = stats.buildHistogram([0, 10, 20, 30, 40], 4, 'm')
        add('buildHistogram：左闭右开（10 落第二箱）且末箱含最大值 40',
            edge.counts.join(',') === '1,1,1,2' && edge.binTotal === 5
            && edge.bins[0].startM === 0 && edge.bins[0].endM === 10
            && edge.bins[3].startM === 30 && edge.bins[3].endM === 40,
            JSON.stringify({ counts: edge.counts, bins: edge.bins.map(b => [b.startM, b.endM]) }))

        // 4) 同值合一箱
        const same = stats.buildHistogram([7, 7, 7], 8, 'm')
        add('buildHistogram：同值样本合一箱，计数守恒',
            same.bins.length === 1 && same.counts[0] === 3 && same.binTotal === 3
            && same.degenerate === true && same.min === 7 && same.max === 7,
            JSON.stringify({ bins: same.bins, degenerate: same.degenerate }))

        // 5) 空数组/全缺失
        const empty = stats.buildHistogram([], 8, 'm')
        const allMissing = stats.buildHistogram([null, undefined, '', NaN], 8, 'm')
        add('buildHistogram：空数组 0 箱 0 样本；全缺失 missing 计数且 0 有效',
            empty.validCount === 0 && empty.missingCount === 0 && empty.bins.length === 0 && empty.binTotal === 0
            && allMissing.validCount === 0 && allMissing.missingCount === 4 && allMissing.bins.length === 0 && allMissing.binTotal === 0,
            JSON.stringify({ empty, allMissing: { valid: allMissing.validCount, missing: allMissing.missingCount } }))

        // 6) 单位换算只影响展示，分箱计数守恒
        const metric = stats.buildHistogram([0, 10, 20, 30, 40], 4, 'm')
        const cm = stats.buildHistogram([0, 10, 20, 30, 40], 4, 'cm')
        add('单位 m→cm：最大值×100，箱界展示换算，计数与合计不变',
            cm.unitScale === 100 && near(cm.max, 4000) && cm.binTotal === metric.binTotal
            && cm.counts.join(',') === metric.counts.join(',')
            && near(cm.bins[0].startM, 0) && near(cm.bins[3].endM, 40)
            && near(cm.bins[3].end, 4000),
            JSON.stringify({ metric: metric.counts, cm: cm.counts, cmMax: cm.max }))

        // 7) 负厚异常排除、真实 0 保留、缺失计 missing
        const mockHoles = [
            {
                id: 'm1', modelVersionId: '7', code: 'M1', name: 'M1', xM: 37428000, yM: 4300000,
                collarZM: 0, totalDepthM: 30, sourceRef: 'test',
                segments: [
                    { id: 's1', sequenceNo: 1, layerName: '零厚', topDepthM: 5, bottomDepthM: 5, thicknessM: 0 },
                    { id: 's2', sequenceNo: 2, layerName: '负厚', topDepthM: 10, bottomDepthM: 5, thicknessM: -5 },
                    { id: 's3', sequenceNo: 3, layerName: '有效', topDepthM: 0, bottomDepthM: 10, thicknessM: 10 },
                    { id: 's4', sequenceNo: 4, layerName: '缺失', topDepthM: 5, bottomDepthM: null, thicknessM: 0 },
                    { id: 's5', sequenceNo: 5, layerName: '空串', topDepthM: 3, bottomDepthM: '' },
                ],
            },
            {
                id: 'm2', modelVersionId: '7', code: 'M2', name: 'M2', xM: null, yM: 4300001,
                collarZM: null, totalDepthM: null, sourceRef: 'test',
                segments: null,
            },
        ]
        const extracted = stats.extractThicknessSamples(mockHoles)
        const analyzed = stats.analyzeHoles(mockHoles, { source: 'SNAPSHOT', unit: 'm', binCount: 8 })
        add('层厚样本：负厚计异常并排除、真实 0 保留、缺失计 missing，缺 segments 单列数据不全',
            extracted.negative === 1 && extracted.zero === 1 && extracted.missing === 2
            && extracted.values.length === 2 && extracted.values.includes(0) && extracted.values.includes(10)
            && analyzed.thickness.validCount === 2 && analyzed.thickness.negativeCount === 1
            && analyzed.thickness.zeroCount === 1 && analyzed.thickness.missingCount === 2
            && analyzed.thicknessHistogram.binTotal === 2
            && analyzed.thicknessHistogram.min === 0 && analyzed.thicknessHistogram.max === 10
            && analyzed.incompleteHoles.includes('M2')
            && analyzed.collar.validCount === 1 && analyzed.collar.missingCount === 1
            && analyzed.collar.min === 0 && analyzed.collar.max === 0
            && analyzed.xy.validCount === 1 && analyzed.xy.missingCount === 1
            && analyzed.depth.missingCount === 1 && analyzed.depth.validCount === 1,
            JSON.stringify({ extracted, thickness: analyzed.thickness, incomplete: analyzed.incompleteHoles, collar: analyzed.collar }))

        // 8) 筛选：点箱命中；负厚不参与筛选；清除恢复
        const filterable = stats.analyzeHoles([
            { id: 'a', code: 'A', name: 'A', xM: 1, yM: 1, collarZM: 100, totalDepthM: 20, segments: [
                { id: 'a1', layerName: 'L', topDepthM: 0, bottomDepthM: 2, thicknessM: 2 },
                { id: 'a2', layerName: 'L', topDepthM: 2, bottomDepthM: 12, thicknessM: 10 },
            ] },
            { id: 'b', code: 'B', name: 'B', xM: 2, yM: 2, collarZM: 200, totalDepthM: 10, segments: [
                { id: 'b1', layerName: 'L', topDepthM: 0, bottomDepthM: 5, thicknessM: 5 },
            ] },
        ], { source: 'RESOURCE', unit: 'm', binCount: 2 })
        const filtered = stats.filterHoleRows(filterable, { kind: 'thickness', binIndex: 0 })
        const filteredElev = stats.filterHoleRows(filterable, { kind: 'elevation', binIndex: 0 })
        add('点箱筛选：命中孔数正确、厚度筛选仅列命中层段、清除恢复',
            filtered.active === true && filtered.hitCount === 2
            && filtered.rows.find(row => row.code === 'A')?.segments.length === 1
            && filteredElev.hitCount === 1 && filteredElev.rows[0].code === 'A'
            && filteredElev.rows[0].segments.length === 2
            && stats.filterHoleRows(filterable, null).rows.length === 2,
            JSON.stringify({ thicknessHit: filtered.hitCount, elevationHit: filteredElev.hitCount }))

        // 9) 地层：过滤辅助资产、kind 分组、未识别不合并、缺哈希标未登记
        const assetRows = [
            { id: '1', code: 'A', name: '显式层', kind: 'explicit', layerIndex: 1, renderSha256: 'aaa', shellSha256: 'bbb', sharedGeometry: true },
            { id: '2', code: 'B', name: '隐式层', kind: 'implicit', layerIndex: 2, renderSha256: 'ccc', shellSha256: '', sharedGeometry: false },
            { id: '3', code: 'C', name: '其他层', kind: 'weird', layerIndex: 3, renderSha256: '', shellSha256: 'ddd', sharedGeometry: false },
            { id: '4', code: '', name: '', kind: '', layerIndex: 4, renderSha256: '', shellSha256: '', sharedGeometry: false },
            { id: '5', code: '', name: '', kind: '', layerIndex: 5, renderSha256: 'eee', shellSha256: 'eee', sharedGeometry: true },
            { id: '6', code: 'roadways', name: '巷道', kind: 'roadway', layerIndex: 6, renderSha256: 'fff', shellSha256: 'fff', sharedGeometry: true },
            { id: '7', code: 'wf', name: '工作面', kind: 'workingFace', layerIndex: 7, renderSha256: 'ggg', shellSha256: 'ggg', sharedGeometry: true },
        ]
        const summary = geology.summarizeStratumAssets(assetRows)
        add('地层异常输入：辅助资产被过滤、kind 分组正确、缺哈希未登记、未识别对象不合并成一层',
            summary.objectsCount === 5 && summary.explicitCount === 1 && summary.implicitCount === 1 && summary.otherCount === 3
            && summary.unidentifiedCount === 2 && summary.layersCount === 5
            && summary.layers.filter(layer => layer.key.startsWith('unidentified:')).length === 2
            && summary.hashesCompleteCount === 2
            && summary.rows.find(row => row.id === '2')?.hashesComplete === false
            && summary.rows.find(row => row.id === '4')?.hasRenderHash === false
            && summary.rows.find(row => row.id === '5')?.unidentified === true,
            JSON.stringify({ objects: summary.objectsCount, layers: summary.layersCount, unidentified: summary.unidentifiedCount, hashes: summary.hashesCompleteCount }))

        // 10) 工程资产异常：缺字段不崩溃、分组计数
        const auxSum = stats.summarizeAuxiliary([
            { id: '1', kind: 'roadway', code: 'roadways', shiftM: 0.321506, shiftApplied: true },
            { id: '2', kind: 'working_face', code: 'working_faces', shiftM: null, shiftApplied: false },
            { id: '3', kind: 'unknown', code: '', shiftM: 'NaN', shiftApplied: null },
        ])
        add('工程资产异常输入：按 kind 分组、缺 shiftM 标缺失、不推断实体数量',
            auxSum.total === 3 && auxSum.roadways.count === 1 && auxSum.workingFaces.count === 1 && auxSum.other.count === 1
            && auxSum.workingFaces.rows[0].shiftMissing === true
            && auxSum.other.rows[0].shiftMissing === true && auxSum.other.rows[0].code.includes('缺 code'),
            JSON.stringify({ total: auxSum.total, groups: [auxSum.roadways.count, auxSum.workingFaces.count, auxSum.other.count] }))

        // 11) 沉陷异常：缺阶段/缺期值断线、全场峰值回退
        const fields = stats.summarizeSettlementFields([
            { id: '9', fieldName: 'mock', dataKind: 'simulated', declaration: '模拟数据', stageCount: 3, layerCount: 2, vertexCount: 10,
              dataSha256: 'abc', stages: [
                { index: 0, months: 0, maxSubsidenceM: 0, affectedVertices: 0 },
                { index: 1, months: 3, maxSubsidenceM: null, affectedVertices: null },
                { index: 2, months: 6, maxSubsidenceM: 2.5, affectedVertices: 100 },
              ] },
            { id: '10', fieldName: 'no-stages', dataKind: 'simulated', maxSubsidenceM: 1.2, stages: [] },
        ])
        add('沉陷异常输入：缺某期值保留 null 断线、缺阶段分别标记、峰值回退',
            fields.count === 2 && fields.fields[0].stages.length === 3
            && fields.fields[0].stages[1].maxSubsidenceM === null
            && fields.fields[0].stages[1].missingValue === true
            && fields.fields[0].maxSubsidenceM === 2.5
            && fields.fields[1].stagesMissing === true && fields.fields[1].maxSubsidenceM === 1.2,
            JSON.stringify({ field0: fields.fields[0].stages, field1: fields.fields[1].stagesMissing }))

        // 12) 端点失败 vs 空数组：缺失态与 0 分开
        const bundleFailed = stats.computeStatisticsBundle({
            source: 'RESOURCE', unit: 'm', binCount: 8,
            assets: null, boreholes: null, auxiliary: null, settlementFields: null,
        })
        const bundleEmpty = stats.computeStatisticsBundle({
            source: 'RESOURCE', unit: 'm', binCount: 8,
            assets: [], boreholes: [], auxiliary: [], settlementFields: [],
        })
        add('端点失败显示缺失(null)，空数组计 0（两者不混淆）',
            bundleFailed.mine.strataObjects === null && bundleFailed.mine.boreholes === null
            && bundleFailed.mine.segments === null && bundleFailed.mine.roadways === null
            && bundleFailed.mine.settlementFields === null
            && bundleFailed.assetsAvailable === false && bundleFailed.boreholesAvailable === false
            && bundleEmpty.assetsAvailable === true && bundleEmpty.boreholesAvailable === true
            && bundleEmpty.mine.strataObjects === 0 && bundleEmpty.mine.strataLayers === 0
            && bundleEmpty.mine.boreholes === 0 && bundleEmpty.mine.segments === 0
            && bundleEmpty.mine.roadways === 0 && bundleEmpty.mine.workingFaces === 0
            && bundleEmpty.mine.settlementFields === 0
            && bundleEmpty.holes.elevationHistogram.validCount === 0
            && bundleEmpty.holes.elevationHistogram.bins.length === 0,
            JSON.stringify({ failed: bundleFailed.mine, empty: bundleEmpty.mine }))

        return cases
    })()`)
    for (const item of abnormal) check(`异常输入 · ${item.name}`, item.ok, item.detail)

    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '))
    check('页面无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 4).join(' | '))

    const failed = checks.filter(item => !item.ok)
    const reconciliation = {
        generatedAt: new Date().toISOString(),
        base: BASE,
        java: JAVA,
        projectId: PROJECT_ID,
        versionId: VERSION_ID,
        sourceAnchors: {
            '§5.1 project': expected.project,
            '§5.1 version': expected.version,
            '§5.1 assets': {
                objects: expected.assets.objects, layers: expected.assets.layers,
                kindCount: expected.assets.kindCount, hashesComplete: expected.assets.hashesComplete,
                sharedGeometry: expected.assets.sharedGeometry, unidentified: expected.assets.unidentified,
                catalog: expected.assets.catalog,
            },
            '§5.1 auxiliary': expected.auxiliary,
            '§5.1 settlement': expected.settlement,
            '§5.2 RESOURCE': expected.resource,
            '§5.2 SNAPSHOT': expected.snapshot,
        },
        page: {
            domResource: domRes,
            storeResource: {
                source: infoRes?.source, versionId: infoRes?.version?.id, sourceVersion: infoRes?.sourceVersion,
                kpis: infoRes?.kpis, holes: infoRes?.holes && { ...infoRes.holes, points: undefined },
                engineering: infoRes?.engineering, settlement: infoRes?.settlement,
            },
            domSnapshot: domSnap,
            storeSnapshot: {
                source: infoSnap?.source, versionId: infoSnap?.version?.id, sourceVersion: infoSnap?.sourceVersion,
                kpis: infoSnap?.kpis, holes: infoSnap?.holes && { ...infoSnap.holes, points: undefined },
            },
        },
        abnormalTests: abnormal,
        checks,
        passed: checks.length - failed.length,
        total: checks.length,
        failed: failed.map(item => item.name),
    }
    writeFileSync(path.join(OUT_DIR, 'p6a-reconciliation.json'), JSON.stringify(reconciliation, null, 2))
    console.log(`\nP6a 数据与基准：${checks.length - failed.length}/${checks.length} 通过`)
    if (failed.length) console.error('失败项：', failed.map(item => item.name).join(' | '))
    process.exitCode = failed.length ? 1 : 0
} catch (error) {
    console.error('[FATAL]', error)
    writeFileSync(path.join(OUT_DIR, 'p6a-reconciliation.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), error: String(error?.stack || error), checks,
    }, null, 2))
    process.exitCode = 1
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
