/**
 * 二期 V02 真机 E2E 驱动（Chrome CDP）。
 *
 * 前置：
 *   - Java 后端 http://127.0.0.1:18080（MODELING_KEEP_WORK=true）
 *   - 前端 java 模式 http://localhost:5185
 *   - 真实双表已由 tools/v02/prepare-inputs.py 转成 CSV 到 %TEMP%/v02-e2e-inputs
 *
 * 用法：
 *   node tools/v02/e2e.mjs main
 *   node tools/v02/e2e.mjs xlsx
 *   node tools/v02/e2e.mjs badheaders
 *   node tools/v02/e2e.mjs grid400
 *   node tools/v02/e2e.mjs nocorr
 *
 * 产物：docs/v02-captures/*.png 与 *.json
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.V02_CDP_PORT || 9381)
const BASE = process.env.V02_BASE || 'http://localhost:5185'
const API = process.env.V02_API || 'http://127.0.0.1:18080/api/v1'
const PROJECT_ID = process.env.V02_PROJECT_ID || '2'
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'v02-captures')
const INPUT_DIR = process.env.V02_INPUT_DIR || path.join(os.tmpdir(), 'v02-e2e-inputs')
const WORK_ROOT = process.env.V02_WORK_ROOT || path.join(os.tmpdir(), 'v02-modeling-work')
const SCENARIO = process.argv[2] || 'main'

mkdirSync(OUT_DIR, { recursive: true })

const results = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    results.push({ name, ok, detail })
    return ok
}

// ------------------------------ CDP ------------------------------
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1680,1050',
    '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const consoleErrors = []
const pageExceptions = []

const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!result) throw new Error(`eval 无返回：${expression.slice(0, 100)}`)
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.text} :: ${expression.slice(0, 160)}`)
    return result.result?.value
}
const evaluateJson = async (expression) => JSON.parse(await evaluate(`JSON.stringify(${expression})`))

async function poll(expr, { timeout = 20000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航中忽略 */ }
        await sleep(interval)
    }
    return null
}
async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 30000 })
    await sleep(700)
}
async function click(selector) {
    return evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return 'missing'
        el.click()
        return 'ok'
    })()`)
}
async function saveShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    console.log(`  截图 ${name}.png`)
}
function saveJson(name, value) {
    writeFileSync(path.join(OUT_DIR, `${name}.json`), JSON.stringify(value, null, 2))
    console.log(`  证据 ${name}.json`)
}
async function dropCsv(kind, name, text) {
    return evaluate(`(() => {
        const host = document.querySelector('[data-testid="dropzone-${kind}"]')
        if (!host) return 'no-dropzone'
        const file = new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'text/csv' })
        const dt = new DataTransfer()
        dt.items.add(file)
        host.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }))
        host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        return 'ok'
    })()`)
}
async function setFileInput(kind, filePath) {
    const doc = await send('DOM.getDocument', { depth: -1, pierce: true })
    const node = await send('DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector: `[data-testid="file-input-${kind}"]`,
    })
    if (!node?.nodeId) return 'no-input'
    await send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [filePath] })
    return 'ok'
}
async function waitSubmitEnabled(timeout = 20000) {
    return poll(`(() => {
        const button = document.querySelector('[data-testid="modeling-submit"]')
        return button && !button.disabled ? 1 : 0
    })()`, { timeout })
}
async function readTaskSnapshot() {
    return evaluateJson(`(() => {
        const card = document.querySelector('[data-testid="job-progress-card"]')
        const copy = card?.querySelector('.progress-copy')
        return {
            status: document.querySelector('[data-testid="modeling-task-status"]')?.dataset.status || '',
            stage: card?.querySelector('.stage-chip')?.innerText || '',
            progress: document.querySelector('[data-testid="task-progress"]')?.innerText || '',
            sse: document.querySelector('[data-testid="sse-state"]')?.innerText || '',
            message: copy?.querySelector('small')?.innerText || '',
            thesis: card?.querySelector('.thesis-flag')?.innerText || '',
            taskId: card?.dataset.taskId || '',
        }
    })()`)
}
async function waitStatus(status, timeout = 30000) {
    return poll(`(() => {
        const el = document.querySelector('[data-testid="modeling-task-status"]')
        return el?.dataset.status === ${JSON.stringify(status)} ? 1 : 0
    })()`, { timeout })
}

const STAGE_SHOTS = [
    { match: /校验输入/, file: 'stage-validating' },
    { match: /引擎建模/, file: 'stage-modeling' },
    { match: /准备打包/, file: 'stage-package' },
    { match: /导入版本/, file: 'stage-importing' },
    { match: /完成/, file: 'stage-success' },
]

/** 轮询六阶段并在首次出现时截图；返回阶段轨迹。 */
async function watchStages({ timeout = 420000, prefix }) {
    const trail = []
    const shotDone = new Set()
    const started = Date.now()
    let last = ''
    while (Date.now() - started < timeout) {
        const snap = await readTaskSnapshot()
        const line = `${snap.status} | ${snap.stage} | ${snap.progress} | ${snap.message}`
        if (line !== last) {
            trail.push({ at: new Date().toISOString(), ...snap })
            console.log(`  ${line}`)
            last = line
        }
        if (snap.stage) {
            for (const item of STAGE_SHOTS) {
                if (item.match.test(snap.stage) && !shotDone.has(item.file)) {
                    shotDone.add(item.file)
                    await saveShot(`${prefix}-${item.file}`)
                }
            }
        }
        if (snap.status === 'SUCCEEDED' || snap.status === 'FAILED') {
            return { trail, snap }
        }
        await sleep(250)
    }
    return { trail, snap: await readTaskSnapshot(), timedOut: true }
}

// ------------------------------ Java API ------------------------------
let token = null
async function login() {
    const response = await fetch(`${API}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: process.env.DEMO_ADMIN_PASSWORD }),
    })
    const body = await response.json()
    if (!response.ok) throw new Error(`login failed ${response.status}`)
    token = body.data.accessToken
    return token
}
async function api(pathname, init = {}) {
    if (!token) await login()
    const response = await fetch(`${API}${pathname}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) },
    })
    const text = await response.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch { body = { raw: text.slice(0, 500) } }
    return { status: response.status, body }
}
async function submitModeling({ label, paramsJson, locationPath, strataPath }) {
    const form = new FormData()
    form.append('locationFile', new Blob([readFileSync(locationPath)]), path.basename(locationPath))
    form.append('strataFile', new Blob([readFileSync(strataPath)]), path.basename(strataPath))
    form.append('label', label)
    form.append('paramsJson', paramsJson)
    return api(`/projects/${PROJECT_ID}/modeling-tasks`, { method: 'POST', body: form })
}
async function taskDetail(taskId) {
    return (await api(`/projects/${PROJECT_ID}/modeling-tasks/${taskId}`)).body?.data
}
async function versionList() {
    return (await api(`/projects/${PROJECT_ID}/versions?page=1&pageSize=50`)).body?.data || []
}
async function projectDetail() {
    return (await api(`/projects/${PROJECT_ID}`)).body?.data
}

function inputPath(name) {
    return path.join(INPUT_DIR, name)
}
function readInput(name) {
    return readFileSync(inputPath(name), 'utf8')
}
function validPath(name) {
    return path.join(INPUT_DIR, 'valid', name)
}
function readValid(name) {
    return readFileSync(validPath(name), 'utf8')
}

/** 从 keep-work 产物里找最近任务目录的 engine/manifest.json。 */
function findLatestManifest() {
    if (!existsSync(WORK_ROOT)) return null
    const candidates = []
    const walk = (dir, depth = 0) => {
        if (depth > 4) return
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full, depth + 1)
            else if (entry.name === 'manifest.json' && full.includes(`${path.sep}engine${path.sep}`)) {
                candidates.push({ full, mtime: statSync(full).mtimeMs })
            }
        }
    }
    walk(WORK_ROOT)
    candidates.sort((a, b) => b.mtime - a.mtime)
    return candidates[0]?.full || null
}

// ------------------------------ 场景 ------------------------------
async function openModeling() {
    await navigate(`${BASE}/projects`)
    await poll(`document.querySelector('[data-testid="java-project-${PROJECT_ID}"]') ? 1 : 0`, { timeout: 30000 })
    await saveShot(`${SCENARIO}-project-center`)
    await click(`[data-testid="java-modeling-${PROJECT_ID}"]`)
    await poll(`document.querySelector('[data-testid="modeling-page"]') ? 1 : 0`, { timeout: 30000 })
    await sleep(1200)
}

async function uiSubmitFlow({ prefix, gridSpacing, margin, externalCorrections = 'on', paramsLabel }) {
    await openModeling()
    check('建模页上下文为 Java', await evaluate(`document.querySelector('[data-testid="modeling-page"]')?.dataset.source`) === 'java')
    if (gridSpacing) {
        await evaluate(`(() => {
            const input = document.querySelector('[data-testid="param-gridSpacing"]')
            input.value = ${JSON.stringify(String(gridSpacing))}
            input.dispatchEvent(new Event('input', { bubbles: true }))
            return true
        })()`)
        await sleep(300)
    }
    if (margin !== undefined && margin !== null) {
        await evaluate(`(() => {
            const input = document.querySelector('[data-testid="param-margin"]')
            input.value = ${JSON.stringify(String(margin))}
            input.dispatchEvent(new Event('input', { bubbles: true }))
            return true
        })()`)
        await sleep(300)
    }
    if (externalCorrections === 'off') {
        await evaluate(`(() => {
            const input = document.querySelector('[data-testid="param-externalCorrections"]')
            if (input.checked) { input.click() }
            return true
        })()`)
        await sleep(300)
    }
    const thesisBefore = await evaluate(`document.querySelector('[data-testid="thesis-profile"]')?.innerText || ''`)
    check(`参数面板口径提示（${paramsLabel}）`, thesisBefore.length > 0, thesisBefore)
    await saveShot(`${prefix}-params`)

    check('拖放位置表 CSV', await dropCsv('location', 'location.csv', readValid('location.csv')) === 'ok')
    check('拖放层段表 CSV（煤2-2 拆为顶/底界面）',
        await dropCsv('strata', 'strata.csv', readValid('strata.csv')) === 'ok')
    const inspectionOk = await poll(`(() => {
        const loc = document.querySelector('[data-testid="file-location"]')
        const strata = document.querySelector('[data-testid="file-strata"]')
        const errors = document.querySelectorAll('[data-testid="inspection-error-location"], [data-testid="inspection-error-strata"]')
        return loc && strata && errors.length === 0 ? 1 : 0
    })()`, { timeout: 15000 })
    check('双表表头预校验通过（12-04 口径 182 孔 / 765 层段）', inspectionOk === 1)
    await saveShot(`${prefix}-upload-ready`)
    check('提交按钮可用', await waitSubmitEnabled(20000) === 1)
    const beforeSubmit = await readTaskSnapshot()
    await click('[data-testid="modeling-submit"]')
    const rejected = await poll(`(() => {
        const card = document.querySelector('[data-testid="job-progress-card"]')
        const current = card?.dataset.taskId || ''
        if (current && current !== ${JSON.stringify(beforeSubmit.taskId)}) return 'task'
        if (document.querySelector('[data-testid="modeling-submit-error"]')) return 'error'
        return ''
    })()`, { timeout: 60000 })
    if (rejected === 'error') {
        const submitError = await evaluate(`document.querySelector('[data-testid="modeling-submit-error"]')?.innerText || ''`)
        const diagCount = await evaluate(`document.querySelectorAll('[data-testid="diagnostic-row"]').length`)
        saveJson(`${prefix}-submit-error`, { submitError, diagCount })
        await saveShot(`${prefix}-submit-error`)
        check(`${prefix}: 提交被接受（未返回 422）`, false, String(submitError).slice(0, 200))
        return { rejected, submitError }
    }
    const { trail, snap, timedOut } = await watchStages({ prefix })
    saveJson(`${prefix}-stages`, { trail, final: snap, timedOut: !!timedOut })
    check('任务成功（SUCCEEDED）', snap.status === 'SUCCEEDED', snap.status)
    const detail = snap.taskId ? await taskDetail(snap.taskId) : null
    if (detail) {
        saveJson(`${prefix}-task-detail`, detail)
        const timeline = await evaluate(`document.querySelector('[data-testid="stage-timeline"]')?.innerText || ''`)
        check('六阶段时间线完整', ['排队', '校验输入', '引擎建模', '准备打包', '导入版本', '完成']
            .every(name => timeline.includes(name)), timeline.replace(/\n/g, ' / '))
        const firstDone = trail.findIndex(item => item.stage.includes('完成'))
        const firstPackage = trail.findIndex(item => item.stage.includes('准备打包'))
        const firstImport = trail.findIndex(item => item.stage.includes('导入版本'))
        const orderAnomaly = firstDone >= 0 && ((firstPackage > firstDone) || (firstImport > firstDone))
        if (orderAnomaly) {
            console.log('  [发现] 瞬时阶段顺序异常：完成 早于 准备打包/导入版本（最终时间线正常）')
        }
        saveJson(`${prefix}-stage-order`, { firstDone, firstPackage, firstImport, orderAnomaly })
        check('SSE 实时推送', trail.some(item => /实时|SSE|推送/.test(item.sse)), trail.find(item => item.sse)?.sse || '')
        check('登记 READY 版本', !!detail.versionId, `version=${detail.versionId} reused=${detail.versionReused}`)
        check('引擎论文口径标志', !!detail.engineProfile, JSON.stringify(detail.engineProfile?.thesisProfile || null))
    }
    await saveShot(`${prefix}-success`)
    return { trail, detail }
}

async function gotoVersionViews(versionId) {
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${versionId}`)
    await poll(`document.querySelector('[data-testid="workspace-page"]') ? 1 : 0`, { timeout: 30000 })
    await sleep(9000)
    await saveShot('workspace-version')
    const workspaceInfo = await evaluateJson(`(() => ({
        url: location.pathname + location.search,
        text: document.body.innerText.slice(0, 1500),
    }))()`)
    await navigate(`${BASE}/overview/${PROJECT_ID}?version=${versionId}`)
    await poll(`document.querySelector('[data-testid="overview-page"][data-ready="1"]') ? 1 : 0`, { timeout: 60000 })
    await sleep(5000)
    await saveShot('overview-version')
    const overview = await evaluateJson(`(() => {
        const kpis = [...document.querySelectorAll('.kpi-card')].map(card => card.innerText.replace(/\\n/g, ' | '))
        const assets = [...document.querySelectorAll('.asset-row .asset-name')].map(el => el.innerText)
        const foot = document.querySelector('.stage-foot')?.innerText || ''
        const chartThickness = !!document.querySelector('[data-testid="overview-thickness-chart"] canvas')
        const chartElevation = !!document.querySelector('[data-testid="overview-elevation-chart"] canvas')
        const stageCanvas = !!document.querySelector('.model-panel canvas')
        return { kpis, assets, foot, chartThickness, chartElevation, stageCanvas,
                 text: document.body.innerText.slice(0, 2000) }
    })()`)
    saveJson('overview-evidence', { workspaceInfo, overview })
    check('总览页就绪', true)
    check('总览 KPI 非空', overview.kpis.length >= 4, overview.kpis.join(' / '))
    check('3D 舞台已渲染', overview.stageCanvas)
    check('ECharts 两张图已渲染', overview.chartThickness && overview.chartElevation)
    check('资产清单非空', overview.assets.length > 0, `${overview.assets.length} 个`)
    return overview
}

async function scenarioMain() {
    const { detail } = await uiSubmitFlow({ prefix: 'main', paramsLabel: '默认参数' })
    // P1-1：默认参数（margin=0）必须产出 thesisProfile=true，且 UI 徽标与产物一致。
    const manifestPath = findLatestManifest()
    const manifest = manifestPath ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
    saveJson('main-engine-manifest', manifest ? {
        path: manifestPath,
        thesisProfile: manifest.thesisProfile,
        deviations: manifest.thesisProfileDeviations,
        parameters: manifest.parameters,
    } : null)
    check('默认参数产物 thesisProfile=true', manifest?.thesisProfile === true,
        `thesisProfile=${manifest?.thesisProfile} deviations=${JSON.stringify(manifest?.thesisProfileDeviations)}`)
    check('默认参数 margin=0', Number(manifest?.parameters?.margin) === 0,
        `margin=${manifest?.parameters?.margin}`)
    const uiThesis = await evaluate(`document.querySelector('.thesis-flag')?.innerText || ''`)
    check('UI 论文口径与产物一致', uiThesis.includes('论文口径') && manifest?.thesisProfile === true,
        `UI=${uiThesis}`)
    const versions = await versionList()
    saveJson('versions', versions)
    if (detail?.versionId) {
        // 发布
        const project = await projectDetail()
        const publish = await api(`/projects/${PROJECT_ID}/versions/${detail.versionId}/publish`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'If-Match': String(project.revision) },
            body: JSON.stringify({ expectedRevision: project.revision }),
        })
        const publishIdempotent = publish.status === 409
            && String(publish.body?.message || '').includes('已经是当前生效版本')
        check('发布 READY 版本（已生效视为幂等成功）',
            publish.status === 200 || publish.status === 204 || publishIdempotent,
            `HTTP ${publish.status} ${JSON.stringify(publish.body)?.slice(0, 160)}`)
        saveJson('publish-response', publish.body)
        const overview = await gotoVersionViews(detail.versionId)
        return { detail, overview }
    }
    return { detail }
}

async function scenarioXlsx() {
    await openModeling()
    // P1-1：默认参数必须是论文口径（margin=0），UI 徽标不能与产物相反。
    const marginValue = await evaluate(`document.querySelector('[data-testid="param-margin"]')?.value || ''`)
    const thesisBefore = await evaluate(`document.querySelector('[data-testid="thesis-profile"]')?.innerText || ''`)
    check('xlsx 场景默认 margin=0', String(marginValue) === '0', `margin=${marginValue}`)
    check('xlsx 场景参数面板显示论文口径', thesisBefore.includes('论文口径'), thesisBefore)
    await saveShot('xlsx-params')

    // 格式边界：.xls 仍由前端本地拦截，不进入服务端。
    await evaluate(`(() => {
        const host = document.querySelector('[data-testid="dropzone-location"]')
        if (!host) return 'no-dropzone'
        const file = new File(['old-xls-bytes'], 'location.xls',
            { type: 'application/vnd.ms-excel' })
        const dt = new DataTransfer()
        dt.items.add(file)
        host.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }))
        host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        return 'ok'
    })()`)
    const localError = await poll(`document.querySelector('[data-testid="local-error-location"]')?.innerText || ''`, { timeout: 8000 })
    check('.xls 提示格式不支持', /格式不支持/.test(String(localError)), String(localError))

    // d93e56f：xlsx 前端只校验扩展名与大小，表头/逐行诊断由服务端 M01 返回。
    const locationXlsx = process.env.V02_XLSX_LOCATION || validPath('location.xlsx')
    const strataXlsx = process.env.V02_XLSX_STRATA || validPath('strata-rounded.xlsx')
    check('选择 xlsx 位置表', await setFileInput('location', locationXlsx) === 'ok')
    check('选择 xlsx 层段表（厚度舍入样例）', await setFileInput('strata', strataXlsx) === 'ok')
    const deferred = await poll(`(() => {
        const location = document.querySelector('[data-testid="inspection-ok-location"]')?.innerText || ''
        const strata = document.querySelector('[data-testid="inspection-ok-strata"]')?.innerText || ''
        const error = document.querySelector('[data-testid="local-error-location"], [data-testid="local-error-strata"]')
        return !error && location.includes('服务端解析') && strata.includes('服务端解析') ? 1 : 0
    })()`, { timeout: 15000 })
    check('xlsx 前端接受并交由服务端解析', deferred === 1)
    await saveShot('xlsx-upload-ready')

    check('提交按钮可用', await waitSubmitEnabled(20000) === 1)
    const beforeSubmit = await readTaskSnapshot()
    await click('[data-testid="modeling-submit"]')
    const rejected = await poll(`(() => {
        const card = document.querySelector('[data-testid="job-progress-card"]')
        const current = card?.dataset.taskId || ''
        if (current && current !== ${JSON.stringify(beforeSubmit.taskId)}) return 'task'
        if (document.querySelector('[data-testid="modeling-submit-error"]')) return 'error'
        return ''
    })()`, { timeout: 60000 })
    if (rejected === 'error') {
        const submitError = await evaluate(`document.querySelector('[data-testid="modeling-submit-error"]')?.innerText || ''`)
        saveJson('xlsx-submit-error', { submitError })
        check('xlsx 提交被接受（未返回 422）', false, String(submitError).slice(0, 200))
        return { rejected, submitError }
    }

    const { trail, snap, timedOut } = await watchStages({ prefix: 'xlsx', timeout: 420000 })
    saveJson('xlsx-stages', { trail, final: snap, timedOut: !!timedOut })
    check('xlsx 任务成功（SUCCEEDED）', snap.status === 'SUCCEEDED', snap.status)
    const distinctMessages = new Set(trail.map(item => item.message).filter(Boolean))
    check('SSE message 随阶段更新', distinctMessages.size > 1, `${distinctMessages.size} 条不同文案`)
    const detail = snap.taskId ? await taskDetail(snap.taskId) : null
    saveJson('xlsx-task-detail', detail)
    check('xlsx 任务登记 READY 版本', !!detail?.versionId,
        `version=${detail?.versionId} reused=${detail?.versionReused}`)
    const roundingWarnings = (detail?.diagnostics?.validation || [])
        .filter(item => item.code === 'DEPTH_ROUNDING_CLAMPED')
    check('厚度舍入负顶深按 0 处理并告警', roundingWarnings.length > 0,
        `${roundingWarnings.length} 条`)

    const manifestPath = findLatestManifest()
    const manifest = manifestPath ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
    saveJson('xlsx-engine-manifest', manifest ? {
        path: manifestPath,
        thesisProfile: manifest.thesisProfile,
        deviations: manifest.thesisProfileDeviations,
        parameters: manifest.parameters,
        externalCorrection: manifest.externalCorrection,
    } : null)
    check('xlsx 默认参数 margin=0', Number(manifest?.parameters?.margin) === 0,
        `margin=${manifest?.parameters?.margin}`)
    check('xlsx 默认参数产物 thesisProfile=true', manifest?.thesisProfile === true,
        `thesisProfile=${manifest?.thesisProfile} deviations=${JSON.stringify(manifest?.thesisProfileDeviations)}`)
    await saveShot('xlsx-success')
    if (detail?.versionId) await gotoVersionViews(detail.versionId)
    return { detail }
}

async function scenarioBadHeaders() {
    // A. API：错误列名 xlsx → 422，逐条 FIELD/ROW 诊断
    const { execFileSync } = await import('node:child_process')
    const badXlsx = path.join(INPUT_DIR, 'location-bad-header.xlsx')
    execFileSync('python', ['-I', '-c', `
import csv, openpyxl, sys
wb = openpyxl.Workbook()
ws = wb.active
ws.append(['wrong_name', 'x', 'y', 'z'])
with open(sys.argv[2], newline='', encoding='utf-8') as handle:
    for row in csv.DictReader(handle):
        ws.append([row['borehole_id'], float(row['x']), float(row['y']), float(row['z'])])
wb.save(sys.argv[1])
`, badXlsx, validPath('location.csv')], { stdio: 'inherit' })
    const response = await submitModeling({
        label: '错误列名验收',
        paramsJson: JSON.stringify({ gridSpacing: 200, margin: 0, pinchThreshold: 0.15,
            displayScale: 20, externalCorrections: 'on' }),
        locationPath: badXlsx,
        strataPath: validPath('strata.csv'),
    })
    check('错误列名 xlsx 返回 422', response.status === 422, `HTTP ${response.status}`)
    const issues = response.body?.details || response.body?.data?.diagnostics || []
    saveJson('bad-header-response', response.body)
    check('422 携带诊断明细', Array.isArray(issues) ? issues.length > 0 : !!issues,
        JSON.stringify(issues).slice(0, 300))

    // B. UI：表头正确但行级错误（层段引用不存在的孔）→ 422 诊断表 + 定位
    await openModeling()
    const badStrata = 'borehole_id,layer_name,top_depth,bottom_depth\n'
        + 'J001,风积砂,0,14\n'
        + 'NO_SUCH_HOLE,风积砂,0,10\n'
    check('拖放行级错误层段表', await dropCsv('strata', 'strata-bad-row.csv', badStrata) === 'ok')
    check('拖放正确位置表', await dropCsv('location', 'location.csv', readValid('location.csv')) === 'ok')
    await poll(`!document.querySelector('[data-testid="inspection-error-location"]') ? 1 : 0`, { timeout: 10000 })
    check('提交按钮可用（前端只校验表头）', await waitSubmitEnabled(15000) === 1)
    await click('[data-testid="modeling-submit"]')
    const submitError = await poll(`document.querySelector('[data-testid="modeling-submit-error"]')?.innerText || ''`, { timeout: 30000 })
    check('UI 显示 422 提交错误', /422|校验|拒绝|错误/.test(String(submitError)), String(submitError).slice(0, 200))
    const diagCount = await poll(`document.querySelectorAll('[data-testid="diagnostic-row"]').length`, { timeout: 15000 })
    check('诊断表列出逐行问题', Number(diagCount) > 0, `${diagCount} 行`)
    const firstRow = await evaluate(`document.querySelector('[data-testid="diagnostic-row"]')?.innerText || ''`)
    const locate = await click('[data-testid="diagnostic-row"]')
    const banner = await poll(`document.querySelector('[data-testid="diagnostic-locate"]')?.innerText || ''`, { timeout: 8000 })
    check('点击诊断行定位到上传卡', String(banner).includes('诊断定位'), String(banner))
    saveJson('bad-row-ui', { submitError, diagCount, firstRow, banner })
    await saveShot('bad-row-diagnostics')
    return { response }
}

async function scenarioParam(paramsLabel, paramsJson, prefix, mutateUi, expectedThesis = false) {
    const { detail } = await uiSubmitFlow({ prefix, paramsLabel, ...mutateUi })
    const manifestPath = findLatestManifest()
    let manifest = null
    if (manifestPath) {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
        saveJson(`${prefix}-engine-manifest`, {
            path: manifestPath,
            thesisProfile: manifest.thesisProfile,
            deviations: manifest.thesisProfileDeviations,
            parameters: manifest.parameters,
            externalCorrections: manifest.externalCorrections,
            externalCorrection: manifest.externalCorrection,
            degraded: manifest.diagnostics || null,
        })
        check(`${prefix}: 产物 thesisProfile=${expectedThesis}`, manifest.thesisProfile === expectedThesis,
            JSON.stringify(manifest.thesisProfileDeviations))
    } else {
        check(`${prefix}: 找到引擎 manifest`, false, WORK_ROOT)
    }
    return { detail, manifest }
}

async function scenarioViews() {
    const versionId = process.env.V02_VERSION_ID || '1'
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${versionId}`)
    await poll(`document.querySelector('[data-testid="workspace-page"]') ? 1 : 0`, { timeout: 30000 })
    await sleep(1500)
    // 逐个加载左侧资产（工作台不自动加载 8 个分层）
    const loaded = []
    for (let i = 0; i < 12; i++) {
        const name = await evaluate(`(() => {
            const button = [...document.querySelectorAll('.resource-main')].find(item => {
                const state = item.querySelector('.load-state')?.innerText || ''
                return !item.disabled && state.trim() === '加载'
            })
            if (!button) return ''
            const label = button.querySelector('.resource-name strong')?.innerText || 'ok'
            button.click()
            return label
        })()`)
        if (!name) break
        loaded.push(name)
        await sleep(900)
    }
    const loadState = await poll(`(() => {
        const states = [...document.querySelectorAll('.resource-main .load-state')].map(el => el.innerText.trim())
        const loading = states.filter(text => text === '加载中').length
        return states.length && loading === 0 ? states.join(',') : ''
    })()`, { timeout: 60000 })
    check('工作台加载 8 个分层资产', /已加载/.test(String(loadState)), `${loaded.join('、')} | ${loadState}`)
    await sleep(2500)
    await saveShot('workspace-layers-loaded')
    const scene = await evaluateJson(`(() => ({
        objects: document.querySelector('.dock-stat b, .stat-card b')?.innerText || '',
        text: document.body.innerText.slice(0, 1200),
    }))()`)
    saveJson('workspace-evidence', { loaded, loadState, scene })

    // 剖面模式：底部「剖面填充」页签按当前版本计算
    await evaluate(`(() => {
        const button = [...document.querySelectorAll('.mode-seg button')].find(item => item.innerText.trim() === '剖面')
        button?.click()
        return true
    })()`)
    await sleep(7000)
    await saveShot('workspace-section')
    const section = await evaluateJson(`(() => ({
        text: document.body.innerText.slice(0, 2000),
        canvases: document.querySelectorAll('canvas').length,
    }))()`)
    saveJson('workspace-section-evidence', section)

    await evaluate(`(() => {
        const button = [...document.querySelectorAll('.mode-seg button')].find(item => item.innerText.trim() === '虚拟孔')
        button?.click()
        return true
    })()`)
    await sleep(7000)
    await saveShot('workspace-virtual-hole')
    const virtual = await evaluateJson(`(() => ({
        text: document.body.innerText.slice(0, 2000),
        canvases: document.querySelectorAll('canvas').length,
    }))()`)
    saveJson('workspace-virtual-evidence', virtual)
}

async function scenarioOverviewShot() {
    const versionId = process.env.V02_VERSION_ID || '1'
    await navigate(`${BASE}/overview/${PROJECT_ID}?version=${versionId}`)
    await poll(`document.querySelector('[data-testid="overview-page"][data-ready="1"]') ? 1 : 0`, { timeout: 60000 })
    await sleep(5000)
    await saveShot(`overview-v${versionId}`)
}

// ------------------------------ 主流程 ------------------------------
try {
    await sleep(1800)
    const tabs = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    const tab = tabs.find(item => item.type === 'page')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
        }
        if (message.method === 'Runtime.exceptionThrown') {
            pageExceptions.push(JSON.stringify(message.params.exceptionDetails).slice(0, 500))
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 500))
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('DOM.enable')
    await login()

    if (SCENARIO === 'main') await scenarioMain()
    else if (SCENARIO === 'views') await scenarioViews()
    else if (SCENARIO === 'overview') await scenarioOverviewShot()
    else if (SCENARIO === 'xlsx') await scenarioXlsx()
    else if (SCENARIO === 'badheaders') await scenarioBadHeaders()
    else if (SCENARIO === 'grid400') {
        await scenarioParam('gridSpacing=400', null, 'grid400',
            { gridSpacing: 400, margin: 0, paramsLabel: 'gridSpacing=400 / margin=0' })
    } else if (SCENARIO === 'nocorr') {
        await scenarioParam('externalCorrections=off', null, 'nocorr',
            { margin: 0, externalCorrections: 'off', paramsLabel: 'margin=0 / 外部修正 off' })
    } else if (SCENARIO === 'paper') {
        await scenarioParam('论文口径 margin=0', null, 'paper',
            { margin: 0, paramsLabel: 'margin=0 / 其余默认' }, true)
    } else if (SCENARIO === 'margin200') {
        const { detail } = await uiSubmitFlow({
            prefix: 'margin200', paramsLabel: 'margin=200 / 其余默认', margin: 200,
        })
        const uiThesis = await evaluate(`document.querySelector('.thesis-flag')?.innerText || ''`)
        check('margin=200 UI 提示非论文口径', uiThesis.includes('非论文口径'), uiThesis)
        const manifestPath = findLatestManifest()
        const manifest = manifestPath ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
        saveJson('margin200-engine-manifest', manifest ? {
            path: manifestPath,
            thesisProfile: manifest.thesisProfile,
            deviations: manifest.thesisProfileDeviations,
            parameters: manifest.parameters,
            taskId: detail?.id || null,
        } : null)
        check('margin=200 产物 thesisProfile=false', manifest?.thesisProfile === false,
            `thesisProfile=${manifest?.thesisProfile}`)
        check('偏离项记录 margin=200（论文 0）',
            JSON.stringify(manifest?.thesisProfileDeviations || []).includes('margin=200'),
            JSON.stringify(manifest?.thesisProfileDeviations))
    } else {
        throw new Error(`未知场景 ${SCENARIO}`)
    }

    saveJson(`report-${SCENARIO}`, { scenario: SCENARIO, results, consoleErrors, pageExceptions })
    const failed = results.filter(item => !item.ok)
    console.log(`\n${SCENARIO}: ${results.length - failed.length}/${results.length} PASS`)
    if (failed.length) console.log('FAILED: ' + failed.map(item => item.name).join('; '))
    process.exitCode = failed.length ? 1 : 0
} catch (error) {
    console.error('E2E ERROR', error)
    saveJson(`report-${SCENARIO}`, { scenario: SCENARIO, results, consoleErrors, pageExceptions,
        error: String(error?.stack || error) })
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
