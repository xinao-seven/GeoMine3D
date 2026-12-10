/**
 * U04 建模任务冒烟（mock 适配器，无需 Java/Python 后端）。
 *
 * 前置：
 *   cd GeoMine3D
 *   VITE_MODELING_MOCK=1 VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 \
 *   VITE_JAVA_TOKEN=u04-mock-token npm run dev -- --port 5179
 *
 * 运行：
 *   node tools/verify-u04-modeling.mjs
 *   U04_BASE=http://localhost:5179 node tools/verify-u04-modeling.mjs
 *
 * 覆盖：项目中心 Java 卡 → 建模页 → 双表拖放 → 表头预校验 → 格式边界（.csv/.xlsx）
 * → 参数口径 → 提交 → SSE 进度 → 成功 → 打开版本跳转 → 失败诊断 → 重试 → 422 逐行诊断。
 * 产物：docs/u04-captures/ 下截图。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U04_CDP_PORT || 9352)
const BASE = process.env.U04_BASE || 'http://localhost:5179'
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'u04-captures')

const failures = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
    return ok
}

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', `--remote-debugging-port=${PORT}`, '--window-size=1680,1050', 'about:blank'],
    { stdio: 'ignore' })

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
const evaluateJson = async (expression) =>
    JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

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
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 20000 })
    await sleep(500)
}

/** SPA 内切换路由：不刷新页面，保留 mock 任务状态 */
async function spaNavigate(pathname) {
    await evaluate(`(() => {
        history.pushState({}, '', ${JSON.stringify(pathname)})
        window.dispatchEvent(new PopStateEvent('popstate'))
        return true
    })()`)
    await sleep(500)
}

async function saveShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    console.log(`  截图 ${OUT_DIR}/${name}.png`)
}

const SUCCESS_LOCATION = 'borehole_id,x,y,z\n'
    + 'J001,37433000.360,4300144.090,1149.660\n'
    + 'J002,37433400.120,4300520.400,1151.200\n'
    + 'J003,37433800.000,4300900.000,1152.000\n'
// 含一条 0 厚层段（ZERO_THICKNESS 告警）与一个无层段孔（BOREHOLE_WITHOUT_STRATA 告警）
const SUCCESS_STRATA = 'borehole_id,layer_name,top_depth,bottom_depth\n'
    + 'J001,风积砂,0,12.5\n'
    + 'J001,2-2煤,12.5,18.2\n'
    + 'J001,3-1煤,20.0,20.0\n'
    + 'J002,风积砂,0,10.8\n'
    + 'J002,2-2煤,10.8,16.4\n'

const FAIL_STRATA = 'borehole_id,layer_name,top_depth,bottom_depth\n'
    + 'J001,风积砂,0,12.5\n'
    + 'J001,FAIL_ENGINE,12.5,18.2\n'
    + 'J002,风积砂,0,10.8\n'

const BAD_ZONE_LOCATION = 'borehole_id,x,y,z\nJ001,120000.0,4300144.09,1149.66\nJ002,37433400.12,4300520.40,1151.20\n'

/** 在页面内构造 File + DataTransfer，走真实拖放路径 */
async function dropFile(kind, name, text, mime = 'text/csv') {
    return evaluate(`(() => {
        const host = document.querySelector('[data-testid="dropzone-${kind}"]')
        if (!host) return 'no-dropzone'
        const file = new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(mime)} })
        const dt = new DataTransfer()
        dt.items.add(file)
        host.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }))
        host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        return 'ok'
    })()`)
}

/** 用字节数组构造 .xlsx（前端只校验类型/大小，不解析 ZIP 内容） */
async function dropFileBytes(kind, name, bytes, mime) {
    return evaluate(`(() => {
        const host = document.querySelector('[data-testid="dropzone-${kind}"]')
        if (!host) return 'no-dropzone'
        const file = new File([new Uint8Array(${JSON.stringify(bytes)})], ${JSON.stringify(name)}, { type: ${JSON.stringify(mime)} })
        const dt = new DataTransfer()
        dt.items.add(file)
        host.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }))
        host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        return 'ok'
    })()`)
}

async function waitSubmitEnabled() {
    return poll(`(() => {
        const button = document.querySelector('[data-testid="modeling-submit"]')
        return button && !button.disabled ? 1 : 0
    })()`, { timeout: 12000 })
}

async function click(selector) {
    return evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return 'missing'
        el.click()
        return 'ok'
    })()`)
}

async function waitStatus(status, timeout = 22000) {
    return poll(`(() => {
        const el = document.querySelector('[data-testid="modeling-task-status"]')
        return el?.dataset.status === ${JSON.stringify(status)} ? 1 : 0
    })()`, { timeout })
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
    await sleep(1600)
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
        if (message.method === 'Runtime.exceptionThrown') {
            pageExceptions.push(JSON.stringify(message.params.exceptionDetails).slice(0, 500))
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 500))
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')

    // ==================== A. 项目中心：Java 项目与建模入口 ====================
    await navigate(`${BASE}/projects`)
    await poll(`document.querySelector('.project-center') ? 1 : 0`, { timeout: 20000 })
    const javaCard = await poll(`document.querySelector('[data-testid="java-project-7"]') ? 1 : 0`, { timeout: 20000 })
    check('项目中心展示 Java 项目卡', javaCard === 1)
    const cardText = await evaluate(`document.querySelector('[data-testid="java-project-7"]')?.innerText || ''`)
    check('Java 卡显示活动版本 v7', /v7\s*·\s*READY\s*·\s*活动/.test(cardText), cardText.slice(0, 120))
    check('Java 卡提供总览/建模/工作台入口',
        await evaluate(`!!document.querySelector('[data-testid="java-overview-7"]') && !!document.querySelector('[data-testid="java-modeling-7"]') && !!document.querySelector('[data-testid="java-workspace-7"]')`))
    await saveShot('u04-project-center-java')

    await click('[data-testid="java-modeling-7"]')
    check('点击建模任务进入建模页',
        await poll(`document.querySelector('[data-testid="modeling-page"]') ? 1 : 0`, { timeout: 20000 }) === 1)
    check('建模页上下文为 Java project 7',
        await evaluate(`document.querySelector('[data-testid="modeling-page"]')?.dataset.source`) === 'java')
    check('建模页解析出活动版本 v7',
        await poll(`document.body.innerText.includes('v7 · READY · 活动') ? 1 : 0`, { timeout: 10000 }) === 1)

    // ==================== B. 参数口径指示 ====================
    check('默认参数显示论文口径',
        (await evaluate(`document.querySelector('[data-testid="thesis-profile"]')?.innerText || ''`)).includes('论文口径'))
    await evaluate(`(() => {
        const input = document.querySelector('[data-testid="param-gridSpacing"]')
        input.value = '300'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return true
    })()`)
    await sleep(250)
    check('参数偏离默认值后即时显示非论文口径',
        (await evaluate(`document.querySelector('[data-testid="thesis-profile"]')?.innerText || ''`)).includes('非论文口径'))
    await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.pp-reset')]
        buttons[0]?.click()
        return true
    })()`)
    await sleep(250)
    check('恢复默认参数后回到论文口径',
        (await evaluate(`document.querySelector('[data-testid="thesis-profile"]')?.innerText || ''`)).includes('论文口径'))

    // ==================== B2. 格式边界：仅 .csv/.xlsx；xlsx 内容交给服务端 ====================
    check('拒绝 .xls（格式不支持）', await dropFile('location', 'location.xls', SUCCESS_LOCATION) === 'ok')
    const formatError = await poll(`document.querySelector('[data-testid="local-error-location"]')?.innerText || ''`, { timeout: 6000 })
    check('格式不支持提示与“服务端校验失败”区分', String(formatError).includes('格式不支持'), String(formatError))

    check('接受 .xlsx（前端不解析内容）',
        await dropFileBytes('location', 'location.xlsx', [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00],
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') === 'ok')
    const xlsxAccepted = await poll(`(() => {
        const card = document.querySelector('[data-testid="file-location"]')
        const ok = document.querySelector('[data-testid="inspection-ok-location"]')?.innerText || ''
        const error = document.querySelector('[data-testid="inspection-error-location"]')
        const local = document.querySelector('[data-testid="local-error-location"]')
        return card && ok.includes('服务端解析') && !error && !local ? 1 : 0
    })()`, { timeout: 6000 })
    check('.xlsx 不做前端表头预校验并提示服务端解析', xlsxAccepted === 1,
        await evaluate(`document.querySelector('[data-testid="inspection-ok-location"]')?.innerText || ''`))

    const templateInfo = await evaluateJson(`(async () => {
        const xlsx = document.querySelector('[data-testid="template-location-xlsx"]')
        const csv = document.querySelector('[data-testid="template-location-csv"]')
        if (!xlsx || !csv) return { ok: false, reason: 'missing-links' }
        const response = await fetch(xlsx.getAttribute('href'))
        const bytes = new Uint8Array(await response.arrayBuffer())
        return {
            ok: response.ok,
            status: response.status,
            size: bytes.length,
            magic: String.fromCharCode(bytes[0] || 0, bytes[1] || 0),
        }
    })()`)
    check('模板同时提供 CSV 与 XLSX，XLSX 为有效 ZIP 容器',
        templateInfo.ok === true && templateInfo.magic === 'PK' && templateInfo.size > 0,
        JSON.stringify(templateInfo))

    // 恢复为 CSV 有效文件，继续后续提交流程
    await dropFile('location', 'location.csv', SUCCESS_LOCATION)
    await poll(`document.querySelector('[data-testid="inspection-ok-location"]')?.innerText.includes('表头预校验通过') ? 1 : 0`, { timeout: 6000 })

    // ==================== C. 拖放双表 → 提交 → 进度 → 成功 ====================
    check('拖放位置表', await dropFile('location', 'location.csv', SUCCESS_LOCATION) === 'ok')
    check('拖放层段表', await dropFile('strata', 'strata.csv', SUCCESS_STRATA) === 'ok')
    const inspectionOk = await poll(`(() => {
        const loc = document.querySelector('[data-testid="file-location"]')
        const strata = document.querySelector('[data-testid="file-strata"]')
        const errors = document.querySelectorAll('[data-testid="inspection-error-location"], [data-testid="inspection-error-strata"]')
        return loc && strata && errors.length === 0 ? 1 : 0
    })()`, { timeout: 10000 })
    check('双表表头预校验通过（无缺列提示）', inspectionOk === 1)

    // 前端列名预校验：缺列应立即报错并禁用提交
    await dropFile('location', 'location-missing.csv', 'borehole_id,x\nJ001,37433000.360\n')
    const missingColumnText = await poll(`document.querySelector('[data-testid="inspection-error-location"]')?.innerText || ''`, { timeout: 8000 })
    check('缺列文件在前端被拦截', String(missingColumnText).includes('缺少必填列'), String(missingColumnText))
    check('缺列时提交按钮禁用',
        await evaluate(`document.querySelector('[data-testid="modeling-submit"]')?.disabled === true`))
    await dropFile('location', 'location.csv', SUCCESS_LOCATION)
    await poll(`!document.querySelector('[data-testid="inspection-error-location"]') ? 1 : 0`, { timeout: 8000 })

    // 可选外部支持表：开关为 on 时出现独立上传卡
    await dropFile('support', 'support.csv', 'x,y,z\n37433000.0,4300144.0,1149.66\n')
    check('可选外部支持表可上传',
        await poll(`document.querySelector('[data-testid="file-support"]') ? 1 : 0`, { timeout: 8000 }) === 1)

    check('提交按钮可用', await waitSubmitEnabled() === 1)

    check('点击提交建模', await click('[data-testid="modeling-submit"]') === 'ok')
    check('任务进入 RUNNING/PENDING 并开始推进',
        await poll(`(() => {
            const el = document.querySelector('[data-testid="modeling-task-status"]')
            const progress = Number(document.querySelector('[data-testid="task-progress"]')?.innerText.replace('%','') || 0)
            return el && ['PENDING','RUNNING'].includes(el.dataset.status) && progress >= 0 ? 1 : 0
        })()`, { timeout: 10000 }) === 1)
    check('SSE 状态显示已连接', await poll(`document.querySelector('[data-testid="sse-state"]')?.innerText.includes('SSE 已连接') ? 1 : 0`, { timeout: 10000 }) === 1)
    check('任务最终成功', await waitStatus('SUCCEEDED') === 1)
    check('成功按钮“打开版本”出现',
        await poll(`document.querySelector('[data-testid="open-version"]') ? 1 : 0`, { timeout: 8000 }) === 1)
    const successDiag = await evaluateJson(`(() => ({
        errors: Number(document.querySelector('[data-testid="diagnostic-errors"]')?.innerText.match(/\\d+/)?.[0] || 0),
        warnings: Number(document.querySelector('[data-testid="diagnostic-warnings"]')?.innerText.match(/\\d+/)?.[0] || 0),
        rows: document.querySelectorAll('[data-testid="diagnostic-row"]').length,
        text: document.querySelector('[data-testid="modeling-diagnostics"]')?.innerText || ''
    }))()`)
    check('成功任务展示 M01 告警诊断', successDiag.warnings >= 2 && successDiag.rows >= 2,
        `errors=${successDiag.errors} warnings=${successDiag.warnings} rows=${successDiag.rows}`)
    check('诊断包含 ZERO_THICKNESS', successDiag.text.includes('ZERO_THICKNESS'))
    check('诊断包含 BOREHOLE_WITHOUT_STRATA', successDiag.text.includes('BOREHOLE_WITHOUT_STRATA'))
    check('任务历史出现成功行', await poll(`document.querySelectorAll('[data-testid^="job-row-"]').length >= 1 ? 1 : 0`, { timeout: 8000 }) === 1)
    await saveShot('u04-modeling-success')

    check('点击打开版本', await click('[data-testid="open-version"]') === 'ok')
    check('跳转到工作台并固定新版本',
        await poll(`location.pathname === '/workspace/7' && location.search.includes('version=8') ? 1 : 0`, { timeout: 12000 }) === 1,
        await evaluate('location.href'))
    check('工作台页面已挂载',
        await poll(`document.querySelector('[data-testid="workspace-page"]') ? 1 : 0`, { timeout: 15000 }) === 1)

    // ==================== D. 失败任务 → 诊断 → 重试成功 ====================
    await spaNavigate('/projects/7/modeling?source=java')
    await poll(`document.querySelector('[data-testid="modeling-page"]') ? 1 : 0`, { timeout: 15000 })
    await poll(`document.querySelector('[data-testid="modeling-upload-form"]') ? 1 : 0`, { timeout: 15000 })
    check('返回建模页后拖放失败场景双表',
        await dropFile('location', 'location.csv', SUCCESS_LOCATION) === 'ok'
        && await dropFile('strata', 'strata-fail.csv', FAIL_STRATA) === 'ok')
    check('失败场景提交按钮可用', await waitSubmitEnabled() === 1)
    await click('[data-testid="modeling-submit"]')
    check('失败场景任务最终失败', await waitStatus('FAILED') === 1)
    const failedText = await evaluate(`document.querySelector('[data-testid="modeling-diagnostics"]')?.innerText || ''`)
    check('失败任务展示引擎诊断 CONTROLS_OBSERVED', failedText.includes('CONTROLS_OBSERVED'), failedText.slice(0, 160))
    check('失败任务提供重试按钮',
        await poll(`document.querySelector('[data-testid="retry-task"]') ? 1 : 0`, { timeout: 6000 }) === 1)
    await saveShot('u04-modeling-failed')

    check('点击重试', await click('[data-testid="retry-task"]') === 'ok')
    check('重试任务成功', await waitStatus('SUCCEEDED') === 1)
    const retryInfo = await evaluateJson(`(() => {
        const card = document.querySelector('[data-testid="job-progress-card"]')
        return { text: card?.innerText || '', taskId: card?.dataset.taskId || '' }
    })()`)
    check('重试生成新 attempt（attempt 2 / retryOf）',
        /attempt 2/.test(retryInfo.text) && /retryOf #/.test(retryInfo.text), retryInfo.text.slice(0, 180))

    // ==================== E. 422 逐行诊断（不创建任务） ====================
    await dropFile('location', 'location-bad-zone.csv', BAD_ZONE_LOCATION)
    await dropFile('strata', 'strata.csv', SUCCESS_STRATA)
    await waitSubmitEnabled()
    const taskCountBefore = await evaluate(`document.querySelectorAll('[data-testid^="job-row-"]').length`)
    await click('[data-testid="modeling-submit"]')
    check('422 提交错误面板出现',
        await poll(`document.querySelector('[data-testid="modeling-submit-error"]') ? 1 : 0`, { timeout: 12000 }) === 1)
    const submitErrorTitle = await evaluate(
        `document.querySelector('[data-testid="modeling-submit-error"] b')?.innerText || ''`)
    check('422 标题显示“服务端校验失败”', String(submitErrorTitle).includes('服务端校验失败'), String(submitErrorTitle))
    const validationText = await evaluate(`document.querySelector('[data-testid="modeling-diagnostics"]')?.innerText || ''`)
    check('422 诊断包含 COORDINATE_ZONE_MISMATCH', validationText.includes('COORDINATE_ZONE_MISMATCH'), validationText.slice(0, 160))
    const taskCountAfter = await evaluate(`document.querySelectorAll('[data-testid^="job-row-"]').length`)
    check('输入校验失败不创建任务行', Number(taskCountBefore) === Number(taskCountAfter),
        `${taskCountBefore} → ${taskCountAfter}`)
    await evaluate(`document.querySelector('[data-testid="modeling-submit-error"]')?.scrollIntoView({ block: 'center' })`)
    await sleep(400)
    await saveShot('u04-modeling-validation-error')

    // ==================== F. 页面无异常 ====================
    const relevantExceptions = pageExceptions.filter(text => !/favicon/i.test(text))
    check('页面无未捕获异常', relevantExceptions.length === 0, relevantExceptions.slice(0, 2).join(' | '))
    console.log(`\n控制台 error 共 ${consoleErrors.length} 条（不单独判失败，供排查）：`)
    consoleErrors.slice(0, 5).forEach(text => console.log(`  - ${text}`))

    console.log(`\n${failures.length ? `失败 ${failures.length} 项：${failures.join('；')}` : '全部 U04 冒烟通过'}`)
} catch (error) {
    console.error(error)
    failures.push('脚本异常')
} finally {
    try { ws?.close() } catch { /* noop */ }
    chrome.kill()
}
process.exitCode = failures.length ? 1 : 0
