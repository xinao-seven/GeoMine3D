/**
 * P1 补充验收：层内“空洞”说明。
 *
 * 真实数据核对（离线，见 docs/p1-hole-lens/source-vs-rings.json）：
 *   - B—B′ 只有 U04F3 泥岩有 1 个 HOLE 环（s 7800–10800，z 1150–1160.4）；
 *   - 源 GLB 在 y=0 的同一位置也有同形洞，且 C22 局部煤2-2 的透镜环完全覆盖它；
 *   - 因此不是渲染/三角化缺口，而是真实夹层。
 *
 * 本脚本验证界面不再出现“含洞”技术标注，而是用户可读的夹层说明：
 *   1. 对象提示显示「内部夹层 1 处：局部煤2-2（真实地层透镜，不是数据缺失）」；
 *   2. 面板常驻一句说明；
 *   3. 截图证据含提示框与放大后的透镜区域。
 *
 * 前置：Java 18080 + `npm run dev:java -- --port 5185`。
 * 运行：node tools/verify-p1-hole-explanation.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.P1H_CDP_PORT || 9347)
const BASE = process.env.P1H_BASE || 'http://localhost:5185'
const PAGE = `${BASE}/workspace/7?version=7&remote=1`
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'p1-hole-lens')

const checks = []
function check(name, ok, detail = '') {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: Boolean(ok), detail })
}

mkdirSync(OUT, { recursive: true })

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1920,1080', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' })
let ws
let msgId = 0
const pending = new Map()
const send = (method, params = {}) => {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise(resolve => pending.set(id, resolve))
}
const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
}
const poll = async (expression, timeout = 40000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const value = await evaluate(expression)
        if (value) return value
        await sleep(200)
    }
    return null
}
const screenshot = async (name, clip) => {
    const shot = await send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' })
    const file = path.join(OUT, `${name}.png`)
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
    return file
}
const chartExpr = `(async () => {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /deps\\/echarts\\.js\\?v=/.test(n))
    const mod = await import(url)
    return (mod.getInstanceByDom || mod.default?.getInstanceByDom)(document.querySelector('.profile-chart'))
})()`

try {
    await sleep(1600)
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message.result)
            pending.delete(message.id)
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url: PAGE })
    const bridge = await poll(`typeof window.__geomine === 'object' ? 1 : 0`)
    check('工作台与三维桥就绪', bridge === 1)

    // 常规入口：可见「剖面」按钮
    await evaluate(`[...document.querySelectorAll('.mode-seg button')].find(b => b.textContent.trim() === '剖面')?.click()`)
    const ready = await poll(`__geomine.section.info().corridor?.holeCount === 16 ? 1 : 0`, 60000)
    check('勘探线剖面 8/27 与 16/305 就绪', ready === 1)

    // 常驻说明（不是技术词“含洞”）
    const note = await evaluate(`document.querySelector('.geometry-note')?.textContent?.trim() || ''`)
    check('面板出现用户可读的夹层说明',
        note.includes('真实地层透镜') && note.includes('不是数据缺失') && !note.includes('含洞'),
        note)

    // 触发 U04F3 的 tooltip（series 顺序：L01,L02,U04F1,U04F2,U04F3...）
    // 提示框 appendToBody，挂在 body 上；用“净面积”筛出 ECharts 提示框而不是面板说明。
    const tooltipTextExpr = `(() => {
        const nodes = [...document.querySelectorAll('div')].filter(el => {
            const style = getComputedStyle(el)
            return style.position === 'absolute' && (el.textContent || '').includes('净面积')
        })
        nodes.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)
        return nodes[0] ? nodes[0].textContent.trim() : 0
    })()`
    const tooltip = await (async () => {
        await evaluate(`(async () => {
            const inst = await ${chartExpr}
            inst.dispatchAction({ type: 'showTip', seriesIndex: 4, dataIndex: 0 })
        })()`)
        return poll(tooltipTextExpr, 8000)
    })()
    check('U04F3 提示改为「内部夹层 1 处：局部煤2-2」',
        Boolean(tooltip) && tooltip.includes('内部夹层 1 处：局部煤2-2')
        && tooltip.includes('不是数据缺失') && !tooltip.includes('含洞'),
        tooltip || '未出现')
    await screenshot('p1-tooltip-lens')
    check('多段层说明层位断开而非空洞',
        await (async () => {
            await evaluate(`(async () => { const inst = await ${chartExpr}; inst.dispatchAction({ type: 'showTip', seriesIndex: 2, dataIndex: 0 }) })()`)
            const text = await poll(tooltipTextExpr, 8000)
            return Boolean(text && text.includes('层位缺失处自然断开'))
        })(),
    )
    await screenshot('p1-tooltip-multiseg')

    // 全屏后放大透镜区域：用 ECharts 像素坐标换算到页面坐标做 clip 截图
    await evaluate(`[...document.querySelectorAll('.profile-toolbar button')].find(b => b.textContent.includes('全屏读图'))?.click()`)
    await sleep(600)
    const clip = await evaluate(`(async () => {
        const inst = await ${chartExpr}
        const p1 = inst.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [7600, 1148])
        const p2 = inst.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [11000, 1164])
        const rect = document.querySelector('.profile-chart').getBoundingClientRect()
        const x = Math.min(p1[0], p2[0]) - 30 + rect.left
        const y = Math.min(p1[1], p2[1]) - 20 + rect.top
        const width = Math.abs(p2[0] - p1[0]) + 60
        const height = Math.abs(p2[1] - p1[1]) + 40
        return { x, y, width, height, scale: 3 }
    })()`)
    await screenshot('p1-lens-zoom', { ...clip, scale: 3 })
    check('透镜区域放大截图已保存', true, 'docs/p1-hole-lens/p1-lens-zoom.png')

    const failed = checks.filter(item => !item.ok)
    writeFileSync(path.join(OUT, 'assertions.json'), JSON.stringify({ page: PAGE, checks }, null, 2))
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}`)
    process.exitCode = failed.length ? 1 : 0
} catch (error) {
    console.error('验收脚本异常：', error)
    writeFileSync(path.join(OUT, 'assertions.json'), JSON.stringify({ error: String(error), checks }, null, 2))
    process.exitCode = 2
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
}
