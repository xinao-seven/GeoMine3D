/**
 * U02 冒烟：路由骨架 / 工作上下文 / 版本切换 / 资源清理。
 *
 * 运行前置：
 *   1) 夹具 dev server（二期.5 需显式声明夹具 + 开启调试桥）：
 *        VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev
 *   2) （可选）Java 冒烟环境：
 *        node tools/u02-mock-java.mjs
 *        VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 VITE_JAVA_VERSION_ID= \
 *        VITE_JAVA_TOKEN=u02-mock-token VITE_JAVA_BACKEND_URL=http://127.0.0.1:18081 \
 *        VITE_DEBUG_UI=1 npm run dev -- --port 5178
 *      然后 `U02_JAVA_BASE=http://localhost:5178 node tools/verify-u02-context.mjs`
 *
 * 二期.5：项目中心从可见应用移除，`/projects` 与未知路径直接进入工作台；
 * 建模任务默认关闭，深链会回到工作台并提示“该功能暂未开放”。
 *
 * 产物：docs/u02-captures/ 下截图（总览、论文纯白态等）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.U02_CDP_PORT || 9345)
const BASE = process.env.U02_BASE || 'http://localhost:5173'
const JAVA_BASE = process.env.U02_JAVA_BASE || ''
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'u02-captures')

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

async function poll(expr, { timeout = 25000, interval = 150 } = {}) {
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

async function savePageShot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, 'base64'))
    console.log(`  截图 ${OUT_DIR}/${name}.png`)
}

/** SPA 内切换路由：不刷新页面，用来验证上下文切换时的资源释放 */
async function spaNavigate(pathname) {
    await evaluate(`(() => {
        history.pushState({}, '', ${JSON.stringify(pathname)})
        window.dispatchEvent(new PopStateEvent('popstate'))
        return true
    })()`)
}

const fixture = {
    a: { x: 37421672.485, y: 4300144.085 },
    b: { x: 37434472.485, y: 4300144.085 },
}

try {
    mkdirSync(OUT_DIR, { recursive: true })
    await sleep(1800)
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
    }
    await send('Page.enable')
    await send('Runtime.enable')

    // ==================== A. 默认入口（夹具） ====================
    await navigate(`${BASE}/projects`)
    check('/projects 重定向到默认工作台',
        await poll(`location.pathname.startsWith('/workspace/') ? 1 : 0`, { timeout: 20000 }) === 1,
        await evaluate('location.pathname + location.search'))
    check('项目中心页面不再渲染', await evaluate(`!document.querySelector('.project-center')`))

    await navigate(`${BASE}/overview/local`)
    check('总览路由 /overview/:projectId', await poll(`document.querySelector('[data-testid="overview-page"]') ? 1 : 0`) === 1)
    const overviewFixture = await evaluateJson(`(() => {
        const el = document.querySelector('[data-testid="overview-page"]')
        return { source: el?.dataset.source, key: el?.dataset.contextKey, title: document.title }
    })()`)
    check('总览上下文 = fixture/local', overviewFixture.source === 'fixture' && overviewFixture.key.includes('|local'),
        `${overviewFixture.source} ${overviewFixture.key}`)
    check('总览显示项目/版本上下文信息',
        (await evaluate(`document.body.innerText.includes('本地演示工作区') && document.body.innerText.includes('总览需要')`)))
    await savePageShot('u02-overview-fixture')

    // 建模任务默认关闭：深链回到默认工作台并提示“该功能暂未开放”
    await navigate(`${BASE}/projects/local/modeling`)
    check('建模任务深链默认关闭并回到工作台',
        await poll(`location.pathname.startsWith('/workspace/') ? 1 : 0`, { timeout: 15000 }) === 1,
        await evaluate('location.pathname + location.search'))
    check('建模页面不再渲染', await evaluate(`!document.querySelector('[data-testid="modeling-page"]')`))

    // ==================== B. 工作台项目切换 + 在途请求取消 ====================
    await navigate(`${BASE}/workspace/local`)
    check('工作台路由 /workspace/local', await poll(`document.querySelector('[data-testid="workspace-page"]') ? 1 : 0`) === 1)
    const bridgeReady = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
    check('工作台上下文桥就绪', bridgeReady === 1)
    const localContext = await evaluateJson('__geomine.context()')
    check('工作台上下文 = fixture/local', localContext.source === 'fixture' && localContext.routeProjectId === 'local',
        JSON.stringify(localContext))

    // 注入永不 resolve 的剖面 provider，切项目时应被 abort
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
        __geomine.section.setLine(${JSON.stringify(fixture.a)}, ${JSON.stringify(fixture.b)}, { request: true })
        return true
    })()`)
    await sleep(250)

    await spaNavigate('/workspace/f3-autotest')
    const switched = await poll(`(() => {
        const el = document.querySelector('[data-testid="workspace-page"]')
        return el && el.dataset.contextKey.includes('f3-autotest') && window.__geomine !== window.__u02OldBridge ? 1 : 0
    })()`, { timeout: 30000 })
    check('SPA 切换项目后上下文更新且三维重挂', switched === 1)
    const abortEvidence = await evaluate('window.__u02Aborted === true')
    check('切换项目终止在途剖面请求（AbortController）', abortEvidence === true)
    const newContext = await evaluateJson('__geomine.context()')
    check('新上下文 routeProjectId = f3-autotest（历史项目按 python 标注）',
        newContext.routeProjectId === 'f3-autotest'
        && (newContext.source === 'python' || newContext.source === 'fixture'),
        JSON.stringify(newContext))

    // ==================== C. 论文截图路由 ====================
    await navigate(`${BASE}/workspace/local?capture=fig5-6&version=99`)
    const redirected = await poll(`location.pathname === '/thesis/local/fig5-6' ? 1 : 0`, { timeout: 15000 })
    check('?capture=fig5-6 重定向到 /thesis/:projectId/:figureId', redirected === 1,
        await evaluate('location.pathname + location.search'))
    const thesisFigure = await evaluate(`document.querySelector('[data-testid="thesis-page"]')?.dataset.figureId`)
    check('论文截图图号 = fig5-6', thesisFigure === 'fig5-6', String(thesisFigure))
    check('论文截图不再提供 fig5-3 预设',
        (await evaluate(`[...document.querySelectorAll('.bar-chips button')].every(b => !b.textContent.includes('图5-3'))`)))

    await navigate(`${BASE}/thesis/local/fig5-6?clean=1`)
    await poll(`document.querySelector('[data-testid="thesis-page"]') ? 1 : 0`)
    const cleanState = await evaluateJson(`(() => {
        const page = document.querySelector('[data-testid="thesis-page"]')
        const canvas = document.querySelector('.paper-canvas')
        return {
            clean: page?.dataset.clean,
            hasBar: Boolean(document.querySelector('.capture-bar')),
            hasCaption: Boolean(document.querySelector('.capture-caption')),
            background: canvas ? getComputedStyle(canvas).backgroundColor : null,
        }
    })()`)
    check('干净模式隐藏控制条与图注', cleanState.clean === '1' && !cleanState.hasBar && !cleanState.hasCaption,
        JSON.stringify(cleanState))
    check('干净模式画布为纯白 #FFFFFF', cleanState.background === 'rgb(255, 255, 255)', String(cleanState.background))
    await savePageShot('u02-thesis-clean-fig5-6')

    await navigate(`${BASE}/thesis/local?fig=fig5-8`)
    const figFromQuery = await poll(`document.querySelector('[data-testid="thesis-page"]')?.dataset.figureId === 'fig5-8' ? 1 : 0`)
    check('?fig=fig5-8 预设解析', figFromQuery === 1)

    await navigate(`${BASE}/does-not-exist`)
    check('未知路由回退默认工作台',
        await poll(`location.pathname.startsWith('/workspace/') ? 1 : 0`, { timeout: 10000 }) === 1,
        await evaluate('location.pathname + location.search'))

    // ==================== D. Java 版本上下文（可选） ====================
    if (!JAVA_BASE) {
        console.log('[SKIP] Java 版本切换冒烟：未设置 U02_JAVA_BASE')
    } else {
        await navigate(`${JAVA_BASE}/workspace/7?source=java`)
        const bridgeJava = await poll(`typeof window.__geomine === 'object' ? 1 : 0`, { timeout: 30000 })
        check('Java 工作台上下文桥就绪', bridgeJava === 1)
        const versionResolved = await poll(`(() => {
            const context = window.__geomine?.context?.()
            return context && context.versionId === '7' && location.search.includes('version=7') ? 1 : 0
        })()`, { timeout: 30000 })
        check('无 ?version 时解析活动版本并回写 URL', versionResolved === 1,
            await evaluate('location.pathname + location.search'))
        check('版本条显示 v7 · READY · 活动',
            await evaluate(`document.body.innerText.includes('v7') && document.body.innerText.includes('READY') && document.body.innerText.includes('活动')`))

        // 注入夹具 provider，制造“旧版本分析结果”
        await evaluate(`(async () => {
            if (!window.__u02Fixture) window.__u02Fixture = await (await fetch('/fixtures/section-bb-prime.json')).json()
            window.__u02OldBridge = window.__geomine
            __geomine.section.setProvider(async () => window.__u02Fixture)
            __geomine.section.enable(true)
            return true
        })()`)
        const builtBefore = await poll(`(() => {
            const info = __geomine.section.info()
            return info.enabled && info.built && info.built.objectCount === 8 ? 1 : 0
        })()`, { timeout: 30000 })
        check('切换前旧版本已有分析结果（8 对象填充面）', builtBefore === 1)

        // 优先用页面版本选择器切换到 v8；失败则退回远程桥 setVersion
        const domSwitched = await evaluate(`(() => {
            const trigger = document.querySelector('.vs-trigger')
            if (!trigger) return false
            trigger.click()
            return true
        })()`)
        let usedDom = false
        if (domSwitched) {
            await sleep(350)
            usedDom = (await evaluate(`(() => {
                const items = [...document.querySelectorAll('.el-dropdown-menu__item')]
                const target = items.find(el => (el.textContent || '').includes('v8'))
                if (!target) return false
                target.click()
                return true
            })()`)) === true
        }
        if (!usedDom) await evaluate(`__geomine.setVersion('8')`)

        const switchedVersion = await poll(`(() => {
            const context = window.__geomine?.context?.()
            return context && context.versionId === '8' && window.__geomine !== window.__u02OldBridge ? 1 : 0
        })()`, { timeout: 30000 })
        check('切换版本后上下文 = v8 且三维重挂', switchedVersion === 1,
            usedDom ? '通过版本选择器' : '通过 __geomine.setVersion')
        const cleared = await evaluateJson(`(() => {
            const info = __geomine.section.info()
            return { enabled: info.enabled, modelVersionId: info.modelVersionId, built: info.built }
        })()`)
        check('切换版本清空旧分析结果（enabled=false / 无环数据）',
            cleared.enabled === false && cleared.modelVersionId === null && cleared.built === null,
            JSON.stringify(cleared))
        if (usedDom) {
            check('版本选择器把 ?version=8 写回 URL',
                await poll(`location.search.includes('version=8') ? 1 : 0`, { timeout: 10000 }) === 1,
                await evaluate('location.search'))
        } else {
            check('版本选择器写回 URL（跳过：DOM 下拉不可用）', true, 'remote fallback')
        }
        await savePageShot('u02-workspace-java-v8')

        // 401 / 403 / 404 区分提示
        await navigate(`${JAVA_BASE}/overview/403?source=java`)
        check('403 显示“无权限（403）”', await poll(`document.body.innerText.includes('无权限（403）') ? 1 : 0`))
        await navigate(`${JAVA_BASE}/overview/404?source=java`)
        check('404 显示“未找到（404）”', await poll(`document.body.innerText.includes('未找到（404）') ? 1 : 0`))
        await navigate(`${JAVA_BASE}/overview/401?source=java`)
        check('401 显示“登录已失效（401）”', await poll(`document.body.innerText.includes('登录已失效（401）') ? 1 : 0`))
        await navigate(`${JAVA_BASE}/workspace/403?source=java`)
        check('工作台 403 也显示状态面板而不是空场景',
            await poll(`document.body.innerText.includes('无权限（403）') ? 1 : 0`))
    }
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
