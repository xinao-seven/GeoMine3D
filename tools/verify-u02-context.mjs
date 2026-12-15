/**
 * U02 冒烟（P6f 更新版）：路由骨架 / 工作上下文 / 版本切换 / 资源清理 / 白底访问契约。
 *
 * 前置：Java 18080（project 7 / version 7 + version 8）与交付前端 5185 运行中
 *       （`npm run dev:java -- --port 5185 --strictPort`）。
 * 运行：node tools/verify-u02-context.mjs
 * 产物：docs/v2-p6-redesign/p6f/u02-captures/（截图）
 *
 * P6f：删除旧顶栏白底按钮/标签/导出按钮点击预期，改为：
 * - 工作台全站 DOM 无白底入口与调试桥；
 * - 规范 URL 直开 + window.geomineCapture.ready()；
 * - clean=0 只读图注/状态；
 * - 旧 URL 规范跳转、旧 fig5-8/非法图号/缺版本/非法参数拒绝；
 * - Esc 回同项目同版本白名单 mode。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = process.env.U02_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U02_CDP_PORT || 9345)
const BASE = process.env.U02_BASE || 'http://localhost:5185'
const PROJECT_ID = process.env.U02_PROJECT_ID || '7'
const VERSION_ID = process.env.U02_VERSION_ID || '7'
const OTHER_VERSION_ID = process.env.U02_OTHER_VERSION_ID || '8'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = process.env.U02_OUT_DIR || path.join(ROOT, 'docs', 'v2-p6-redesign', 'p6f', 'u02-captures')
mkdirSync(OUT_DIR, { recursive: true })

const failures = []
function check(name, ok, detail = '') {
    const mark = ok ? 'PASS' : 'FAIL'
    console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`)
    if (!ok) failures.push(name)
    return ok
}

const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1600,1000',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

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
const evaluateJson = async (expression) => JSON.parse(await evaluate(`(async () => JSON.stringify(await (${expression})))()`))

async function poll(expr, { timeout = 25000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expr)
            if (value) return value
        } catch { /* 导航/上下文切换中 */ }
        await sleep(interval)
    }
    return null
}

async function navigate(url) {
    await send('Page.navigate', { url })
    await poll(`document.readyState === 'complete' ? 1 : 0`, { timeout: 20000 })
    await sleep(450)
}

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    console.log(`  截图 ${path.join(OUT_DIR, `${name}.png`)}`)
}

/** SPA 内切换路由：不刷新页面，用来验证上下文切换时的资源释放 */
async function spaNavigate(pathname) {
    await evaluate(`(() => {
        history.pushState({}, '', ${JSON.stringify(pathname)})
        window.dispatchEvent(new PopStateEvent('popstate'))
        return true
    })()`)
}

async function waitForCaptureApi(timeout = 30000) {
    return poll(`typeof window.geomineCapture === 'object' && window.geomineCapture ? 1 : 0`, { timeout })
}

async function pressEscape() {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
}

async function fulfillJson(requestId, status, payload) {
    await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
    })
}

try {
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
            return
        }
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params
            const url = new URL(request.url)
            const match = /\/projects\/(401|403|404)(?:\/|$)/.exec(url.pathname)
            if (match) {
                const status = Number(match[1])
                void fulfillJson(requestId, status, {
                    code: `INJECTED_${status}`, message: `注入 ${status}`, traceId: `u02-${status}`,
                }).catch(() => {})
            } else {
                void send('Fetch.continueRequest', { requestId }).catch(() => {})
            }
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')

    // ==================== A. 默认入口与旧路由兼容 ====================
    await navigate(`${BASE}/projects`)
    check('/projects 重定向到默认工作台',
        await poll(`location.pathname.startsWith('/workspace/') ? 1 : 0`, { timeout: 20000 }) === 1,
        await evaluate('location.pathname + location.search'))
    check('项目中心页面不再渲染', await evaluate(`!document.querySelector('.project-center')`))

    await navigate(`${BASE}/overview/${PROJECT_ID}?version=${VERSION_ID}`)
    const statsRedirect = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('mode=statistics') ? 1 : 0`, { timeout: 20000 })
    const statsPanel = await poll(`document.querySelector('[data-testid="statistics-panel"]') ? 1 : 0`, { timeout: 30000 })
    check('总览路由 /overview/:projectId 转入工作台统计模块',
        statsRedirect === 1 && statsPanel === 1,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/projects/${PROJECT_ID}/modeling?version=${VERSION_ID}`)
    check('建模任务深链默认关闭并回到工作台提示',
        await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('unavailable=modeling') ? 1 : 0`, { timeout: 15000 }) === 1,
        await evaluate('location.pathname + location.search'))
    check('建模页面不再渲染', await evaluate(`!document.querySelector('[data-testid="modeling-page"]')`))

    await navigate(`${BASE}/does-not-exist`)
    check('未知路由回退默认工作台',
        await poll(`location.pathname.startsWith('/workspace/') ? 1 : 0`, { timeout: 10000 }) === 1,
        await evaluate('location.pathname + location.search'))

    // ==================== B. 工作台上下文、版本切换与资源清理 ====================
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    check('工作台路由 /workspace/:projectId 与上下文桥就绪',
        await poll(`document.querySelector('[data-testid="workspace-page"]') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 }) === 1)
    const javaContext = await evaluateJson(`__geomine.context()`)
    check(`工作台上下文 = Java / project ${PROJECT_ID} / version ${VERSION_ID}`,
        javaContext.source === 'java' && String(javaContext.projectId) === PROJECT_ID
        && String(javaContext.versionId) === VERSION_ID,
        JSON.stringify(javaContext))

    // 注入永不 resolve 的剖面 provider，切版本时旧请求应被 abort，旧分析结果清空
    await evaluate(`(() => {
        window.__u02Aborted = false
        window.__u02OldBridge = window.__geomine
        __geomine.section.setProvider(async (req, opts) => {
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => resolve({}), 8000)
                opts?.signal?.addEventListener('abort', () => {
                    clearTimeout(timer)
                    window.__u02Aborted = true
                    reject(new DOMException('Aborted', 'AbortError'))
                }, { once: true })
            })
        })
        __geomine.section.enable(true)
        return true
    })()`)
    await sleep(250)
    let usedDom = false
    const trigger = await evaluate(`(() => { const el = document.querySelector('.vs-trigger'); if (!el) return false; el.click(); return true })()`)
    if (trigger) {
        await sleep(350)
        usedDom = await evaluate(`(() => {
            const items = [...document.querySelectorAll('.el-dropdown-menu__item')]
            const target = items.find(el => (el.textContent || '').includes('v${OTHER_VERSION_ID}'))
            if (!target) return false
            target.click()
            return true
        })()`)
    }
    if (!usedDom) await evaluate(`__geomine.setVersion('${OTHER_VERSION_ID}')`)
    const switchedVersion = await poll(`(() => {
        const context = window.__geomine?.context?.()
        return context && String(context.versionId) === '${OTHER_VERSION_ID}' && window.__geomine !== window.__u02OldBridge ? 1 : 0
    })()`, { timeout: 30000 })
    check('切换版本后上下文更新且三维重挂',
        switchedVersion === 1,
        usedDom ? '通过版本选择器' : '通过 __geomine.setVersion')
    check('切换版本终止在途剖面请求（AbortController）',
        await evaluate('window.__u02Aborted === true') === true)
    const cleared = await evaluateJson(`(() => {
        const info = __geomine.section.info()
        return { enabled: info.enabled, modelVersionId: info.modelVersionId, built: info.built }
    })()`)
    check('切换版本清空旧分析结果（enabled=false / 无环数据）',
        cleared.enabled === false && cleared.modelVersionId === null && cleared.built === null,
        JSON.stringify(cleared))
    if (usedDom) {
        check('版本选择器把 ?version= 写回 URL',
            await poll(`location.search.includes('version=${OTHER_VERSION_ID}') ? 1 : 0`, { timeout: 10000 }) === 1,
            await evaluate('location.search'))
    } else {
        check('版本选择器写回 URL（跳过：DOM 下拉不可用）', true, 'remote fallback')
    }
    await savePageShot('u02-workspace-java-v8')

    // 401 / 403 / 404 区分提示（CDP 注入项目权限错误）
    await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/java-api/v1/projects/401*', requestStage: 'Request' },
            { urlPattern: '*/java-api/v1/projects/403*', requestStage: 'Request' },
            { urlPattern: '*/java-api/v1/projects/404*', requestStage: 'Request' }],
    })
    await navigate(`${BASE}/workspace/403?version=${VERSION_ID}&source=java`)
    check('403 显示“无权限（403）”', await poll(`document.body.innerText.includes('无权限（403）') ? 1 : 0`, { timeout: 20000 }) === 1)
    await navigate(`${BASE}/workspace/404?version=${VERSION_ID}&source=java`)
    // P7a：已清/不存在项目不再停在 404 错误页，而是回演示工作台并提示。
    check(`项目不存在（404）回演示工作台（/workspace/7?version=7）`,
        await poll(`location.pathname === '/workspace/7' && location.search.includes('version=7') && document.querySelector('[data-testid="workspace-page"]') && !document.querySelector('.context-gate') ? 1 : 0`, { timeout: 30000 }) === 1,
        await evaluate('location.pathname + location.search'))
    await navigate(`${BASE}/workspace/401?version=${VERSION_ID}&source=java`)
    check('401 显示“登录已失效（401）”', await poll(`document.body.innerText.includes('登录已失效（401）') ? 1 : 0`, { timeout: 20000 }) === 1)
    await send('Fetch.disable')

    // ==================== C. P6f 白底访问契约（无入口/规范 URL/旧 URL/拒绝/Esc） ====================
    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&remote=1`)
    await poll(`document.querySelector('.workspace-grid') && typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    await sleep(350)
    const noEntry = await evaluateJson(`(() => {
        const pattern = /白底|论文截图|论文出图|thesis|fig5-[0-9]/i
        const controls = [...document.querySelectorAll('button, a, [role="button"], .el-dropdown-menu__item')]
            .filter(el => pattern.test([el.textContent, el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('href')].filter(Boolean).join(' ')))
        return {
            matches: controls.length,
            oldSelectors: document.querySelectorAll('.tb-btn.white, .capture-bar, .bar-chips, [data-testid="thesis-export"], [data-testid="thesis-back"], [data-testid="thesis-clean-toggle"]').length,
            captureApi: typeof window.geomineCapture,
            bodyStr: document.body.innerText,
        }
    })()`)
    check('工作台无白底入口/链接/旧控件，且未挂载脚本 API',
        noEntry.matches === 0 && noEntry.oldSelectors === 0 && noEntry.captureApi === 'undefined'
        && !/白底|论文截图|fig5-/i.test(noEntry.bodyStr),
        JSON.stringify({ matches: noEntry.matches, old: noEntry.oldSelectors, captureApi: noEntry.captureApi }))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section`)
    const canonicalApi = await waitForCaptureApi(30000)
    const canonicalReady = canonicalApi === 1
        ? await evaluateJson(`window.geomineCapture.ready({ timeoutMs: 60000 }).then(v => ({ ok: true, value: v })).catch(e => ({ ok: false, code: e.code || e.name }))`)
        : { ok: false }
    const canonicalDom = await evaluateJson(`(() => ({
        url: location.pathname + location.search,
        clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] input, [data-testid="thesis-page"] [role="button"], .capture-bar, .bar-chips, .capture-caption').length,
        debugBridge: typeof window.__geomine,
        oldControls: document.querySelectorAll('.tb-btn.white, [data-testid="thesis-export"], [data-testid="thesis-back"], [data-testid="thesis-clean-toggle"], [data-testid^="fig-tab-"]').length,
    }))()`)
    check('规范 URL 直开：geomineCapture.ready() 锁定项目/版本/图号/revision，clean=1 无控件',
        canonicalApi === 1 && canonicalReady.ok
        && canonicalReady.value.projectId === PROJECT_ID && canonicalReady.value.versionId === VERSION_ID
        && canonicalReady.value.figureId === 'fig5-6' && canonicalReady.value.revision >= 1
        && canonicalDom.url === `/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section`
        && canonicalDom.clean === '1' && canonicalDom.controls === 0
        && canonicalDom.debugBridge === 'undefined' && canonicalDom.oldControls === 0,
        JSON.stringify({ canonicalReady, canonicalDom }))
    await savePageShot('u02-thesis-clean-fig5-6')

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=0&mode=section`)
    await waitForCaptureApi(30000)
    await poll(`document.querySelector('[data-testid="thesis-status"]') ? 1 : 0`, { timeout: 60000 })
    const clean0 = await evaluateJson(`(() => ({
        clean: document.querySelector('[data-testid="thesis-page"]')?.dataset.clean,
        hasCaption: Boolean(document.querySelector('[data-testid="thesis-caption"]')),
        status: document.querySelector('[data-testid="thesis-status"]')?.textContent?.trim() || '',
        controls: document.querySelectorAll('[data-testid="thesis-page"] button, [data-testid="thesis-page"] a, [data-testid="thesis-page"] input, [data-testid="thesis-page"] [role="button"]').length,
        oldControls: document.querySelectorAll('.capture-bar, .bar-chips, [data-testid="thesis-export"], [data-testid="thesis-back"], [data-testid="thesis-clean-toggle"]').length,
    }))()`)
    check('clean=0 仅显示只读图注与状态，无旧工具条/按钮',
        clean0.clean === '0' && clean0.hasCaption && clean0.status.includes('就绪')
        && clean0.controls === 0 && clean0.oldControls === 0,
        JSON.stringify(clean0))

    await navigate(`${BASE}/thesis/${PROJECT_ID}?fig=fig5-6&version=${VERSION_ID}`)
    check('旧 /thesis/7?fig=fig5-6&version=7 规范化跳转到规范地址',
        await poll(`location.pathname === '/thesis/${PROJECT_ID}/fig5-6' && location.search.includes('version=${VERSION_ID}') && location.search.includes('clean=1') ? 1 : 0`, { timeout: 15000 }) === 1,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/workspace/${PROJECT_ID}?version=${VERSION_ID}&capture=fig5-6`)
    check('旧 /workspace/7?version=7&capture=fig5-6 规范化跳转到规范地址',
        await poll(`location.pathname === '/thesis/${PROJECT_ID}/fig5-6' && location.search.includes('version=${VERSION_ID}') && location.search.includes('clean=1') ? 1 : 0`, { timeout: 15000 }) === 1,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-8?version=${VERSION_ID}`)
    const fig58 = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=settlement') ? 1 : 0`, { timeout: 20000 })
    check('旧 fig5-8 深链回同版本工作台沉陷工具且不创建导出对象',
        fig58 === 1 && await evaluate(`typeof window.geomineCapture === 'undefined'`) === true,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-9?version=${VERSION_ID}`)
    const invalidFig = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('invalidFigure=fig5-9') && document.body.innerText.includes('无效的图号') ? 1 : 0`, { timeout: 30000 })
    check('非法图号回工作台提示且不创建导出对象',
        invalidFig === 1 && await evaluate(`typeof window.geomineCapture === 'undefined'`) === true,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6`)
    const missingVersion = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode === 'MISSING_VERSION' ? 1 : 0`, { timeout: 20000 })
    check('缺版本明确报错且不创建导出对象（不静默取活动版本）',
        missingVersion === 1 && await evaluate(`typeof window.geomineCapture === 'undefined' && document.body.innerText.includes('缺少版本参数')`) === true,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&mode=evil`)
    const invalidMode = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.errorCode === 'INVALID_PARAM' ? 1 : 0`, { timeout: 20000 })
    check('非法 mode 明确报错且不创建导出对象',
        invalidMode === 1 && await evaluate(`typeof window.geomineCapture === 'undefined' && document.body.innerText.includes('mode 参数')`) === true,
        await evaluate('location.pathname + location.search'))

    await navigate(`${BASE}/thesis/${PROJECT_ID}/fig5-6?version=${VERSION_ID}&clean=1&mode=section`)
    await waitForCaptureApi(30000)
    await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.ready === '1' ? 1 : 0`, { timeout: 90000 })
    await pressEscape()
    const escUrl = await poll(`location.pathname === '/workspace/${PROJECT_ID}' && location.search.includes('version=${VERSION_ID}') && location.search.includes('mode=section') ? 1 : 0`, { timeout: 20000 })
    check('Esc 回到同项目同版本的白名单 mode=section',
        escUrl === 1,
        await evaluate('location.pathname + location.search'))
    await savePageShot('u02-workspace-after-esc')
} catch (error) {
    check('冒烟脚本未抛异常', false, error instanceof Error ? error.message : String(error))
} finally {
    if (ws) ws.close()
    chrome.kill()
}

if (failures.length) {
    console.log(`\n失败 ${failures.length} 项：\n- ${failures.join('\n- ')}`)
    process.exitCode = 1
} else {
    console.log('\nU02 上下文冒烟全部通过。')
}
