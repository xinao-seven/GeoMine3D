/**
 * F2 BVH 拾取实测 - 无依赖编排脚本。
 *
 * 做三件事：
 *   1. 启静态服务器（真实的 GLB + node_modules）；
 *   2. 启 Chrome（headless=new，真实 GPU），通过 CDP 打开 bench 页面；
 *   3. 等页面把 window.__benchResult 算完，存到 docs/bvh-benchmark/raw/ 并打印摘要。
 *
 * 用法：
 *   node tools/bvh-benchmark/run.mjs                 # 完整样本（282 点 × 3 轮）
 *   node tools/bvh-benchmark/run.mjs --quick         # 冒烟测试
 *   node tools/bvh-benchmark/run.mjs --headed        # 打开可见窗口（调试用）
 *   node tools/bvh-benchmark/run.mjs --capped        # 保留浏览器默认 rAF 节奏（headless 约 100Hz）
 *   node tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4   # 模拟低端机
 *   node tools/bvh-benchmark/run.mjs --label before  # 自定义输出文件名
 *
 * 可用 CHROME_PATH 指定浏览器；默认 Chrome，其次 Edge。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer, REPO_ROOT } from './serve.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'bvh-benchmark', 'raw')

const args = process.argv.slice(2)
const QUICK = args.includes('--quick')
const HEADED = args.includes('--headed')
// 默认解除帧率上限，测主线程吞吐；--capped 时保留浏览器默认 rAF 节奏
const CAPPED = args.includes('--capped')
const labelIndex = args.indexOf('--label')
const LABEL = labelIndex >= 0 ? args[labelIndex + 1] : 'run'
const roundsArg = args.find((arg) => arg.startsWith('--rounds='))
const ROUNDS = roundsArg ? Number(roundsArg.split('=')[1]) : null
const slowdownArg = args.find((arg) => arg.startsWith('--cpu-slowdown='))
// Chrome DevTools 的 CPU 降频倍数；>1 用于近似低端机
const CPU_SLOWDOWN = slowdownArg ? Number(slowdownArg.split('=')[1]) : 1
const TIMEOUT_MS = QUICK ? 5 * 60 * 1000 : 20 * 60 * 1000

const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)

function findChrome() {
    for (const candidate of CHROME_CANDIDATES) {
        if (fs.existsSync(candidate)) return candidate
    }
    throw new Error(`找不到 Chrome/Edge，可用 CHROME_PATH 指定。已尝试：\n${CHROME_CANDIDATES.join('\n')}`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForDebuggerUrl(getStderr, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(getStderr())
        if (match) return match[1]
        await sleep(100)
    }
    throw new Error(`Chrome 未在 ${timeoutMs}ms 内开启 DevTools：\n${getStderr()}`)
}

async function connectCdp(wsUrl) {
    const socket = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = (event) => reject(new Error(`CDP 连接失败: ${event.message || event}`))
    })
    let nextId = 0
    const pending = new Map()
    const listeners = new Map()
    socket.onmessage = (event) => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message)
            pending.delete(message.id)
            return
        }
        const handlers = listeners.get(message.method) || []
        for (const handler of handlers) handler(message.params)
    }
    const send = (method, params = {}) => new Promise((resolve) => {
        const id = ++nextId
        pending.set(id, resolve)
        socket.send(JSON.stringify({ id, method, params }))
    })
    const on = (method, handler) => {
        if (!listeners.has(method)) listeners.set(method, [])
        listeners.get(method).push(handler)
    }
    return { socket, send, on }
}

async function evaluate(send, expression) {
    const response = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    })
    if (response.result?.exceptionDetails) {
        throw new Error(response.result.exceptionDetails.exception?.description
            || response.result.exceptionDetails.text)
    }
    return response.result?.result?.value
}

async function main() {
    const chromePath = findChrome()
    const server = await startServer()
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geomine3d-bvh-'))
    const chromeArgs = [
        HEADED ? '--new-window' : '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--mute-audio',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1320,820',
        // 允许读取较精确的 JS 堆与解除 60Hz 限制，FPS 才反映真实吞吐
        '--enable-precise-memory-info',
        // 允许显式 gc()，让内存快照不被上一轮临时对象干扰
        '--js-flags=--expose-gc',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        ...(CAPPED ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit']),
        '--disable-dev-shm-usage',
        'about:blank',
    ]

    console.log(`[run] chrome: ${chromePath}`)
    const chrome = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    chrome.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    chrome.on('exit', (code) => {
        if (code !== 0 && code !== null) console.warn(`[run] chrome exited with ${code}\n${stderr}`)
    })

    let cdp = null
    try {
        const browserWs = await waitForDebuggerUrl(() => stderr)
        const httpBase = `http://${new URL(browserWs).host}`
        const params = new URLSearchParams()
        if (QUICK) params.set('quick', '1')
        if (ROUNDS) params.set('rounds', String(ROUNDS))
        const query = params.toString()
        const pageUrl = `${server.url}/${query ? `?${query}` : ''}`
        console.log(`[run] page: ${pageUrl} (rounds=${ROUNDS ?? 'default'}, cpuSlowdown=${CPU_SLOWDOWN})`)

        // 先开 about:blank，设置 CPU 降频后再导航，保证降频在页面初始化前生效
        const target = await fetch(`${httpBase}/json/new?about:blank`, { method: 'PUT' })
            .then((res) => res.json())
        cdp = await connectCdp(target.webSocketDebuggerUrl)
        const { send, on } = cdp

        on('Runtime.consoleAPICalled', (params) => {
            if (params.type !== 'log' && params.type !== 'info') return
            const text = params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')
            if (text.startsWith('[bench]')) console.log(text)
        })
        on('Runtime.exceptionThrown', (params) => {
            console.error('[page error]', params.exceptionDetails?.exception?.description
                || params.exceptionDetails?.text)
        })

        await send('Runtime.enable')
        await send('Page.enable')
        if (CPU_SLOWDOWN > 1) {
            await send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
        }
        await send('Page.navigate', { url: pageUrl })

        const deadline = Date.now() + TIMEOUT_MS
        let lastStatus = ''
        let result = null
        while (Date.now() < deadline) {
            const state = await evaluate(send, `({
                status: window.__benchStatus || '',
                error: window.__benchError || '',
                hasResult: Boolean(window.__benchResult)
            })`)
            if (state.status && state.status !== lastStatus) {
                lastStatus = state.status
                console.log(`[progress] ${state.status}`)
            }
            if (state.error) throw new Error(`bench 页面失败：\n${state.error}`)
            if (state.hasResult) {
                result = await evaluate(send, 'window.__benchResult')
                break
            }
            await sleep(1000)
        }
        if (!result) throw new Error('bench 超时，未拿到 window.__benchResult')

        result.harness = {
            quick: QUICK,
            capped: CAPPED,
            cpuSlowdown: CPU_SLOWDOWN,
            roundsOverride: ROUNDS,
            chrome: chromePath,
        }
        fs.mkdirSync(OUT_DIR, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const outFile = path.join(OUT_DIR, `f2-bvh-${LABEL}-${stamp}.json`)
        fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n', 'utf8')

        printSummary(result)
        console.log(`\n[run] raw data: ${outFile}`)
    } finally {
        try { cdp?.socket.close() } catch { /* ignore */ }
        chrome.kill()
        await server.close()
        try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
}

function printSummary(result) {
    const line = '─'.repeat(72)
    console.log(`\n${line}\nF2 BVH 拾取实测 · ${result.generatedAt}\n${line}`)
    console.log(`环境: ${result.environment.webglRenderer}`)
    console.log(`场景: ${result.scene.totalMeshes} 网格 / ${result.scene.totalTriangles} 三角形 / ` +
        `${result.scene.totalEdgeSegments} 条装饰边`)
    console.log(`样本: ${result.sample.total} 点 × ${result.sample.rounds} 轮 (${JSON.stringify(result.sample.counts)})`)

    const table = [
        ['选择/悬停 单次拾取 P50', result.selection.before.p50Ms, result.selection.after.p50Ms, 'ms'],
        ['选择/悬停 单次拾取 P95', result.selection.before.p95Ms, result.selection.after.p95Ms, 'ms'],
        ['测距 单次拾取 P50', result.measureTool.before.p50Ms, result.measureTool.after.p50Ms, 'ms'],
        ['测距 单次拾取 P95', result.measureTool.before.p95Ms, result.measureTool.after.p95Ms, 'ms'],
        ['交互帧率中位数', result.fps.baselineMedianFps, result.fps.bvhMedianFps, 'FPS'],
    ]
    console.log('\n指标                          改造前        改造后        提升')
    for (const [name, before, after, unit] of table) {
        // 延迟越低越好，FPS 越高越好，方向不同
        const speedup = before && after
            ? (unit === 'FPS' ? (after / before) : (before / after)).toFixed(2) + '×'
            : '-'
        console.log(`${name.padEnd(28)} ${String(before).padStart(8)} ${unit.padEnd(4)} ` +
            `${String(after).padStart(8)} ${unit.padEnd(4)} ${speedup}`)
    }
    console.log(`帧率模式: ${result.harness?.capped
        ? '浏览器默认 rAF 节奏（headless 实测约 100Hz，不是真实显示器 vsync）'
        : '解除 rAF 上限（主线程吞吐）'}`)
    if (result.harness?.cpuSlowdown > 1) {
        console.log(`CPU 降频: ${result.harness.cpuSlowdown}×（Chrome DevTools 模拟低端机）`)
    }

    console.log(`\nBVH 建树: ${result.bvhBuild.totalMs} ms / ${result.bvhBuild.estimatedMiB} MiB`)
    const semantics = result.semantics.sameIndexOrder
    console.log(`语义对比(同一 index 顺序): ${semantics.compared} 点, 对象不一致 ${semantics.mismatchedBusiness}, ` +
        `faceIndex 不一致 ${semantics.mismatchedFace}, 最大命中点差 ${semantics.maxPointDeltaM} m, ` +
        `最大工程坐标差 ${semantics.maxEngineeringDeltaM} m`)
    console.log(`测距对比: ${result.measureTool.semantics.compared} 对, 显示距离最大差 ` +
        `${result.measureTool.semantics.maxDisplayDistanceDeltaM} m, 工程距离最大差 ` +
        `${result.measureTool.semantics.maxEngineeringDistanceDeltaM} m`)
    console.log(`释放验证: geometry 回到基线=${result.disposeTest.geometriesStable}, ` +
        `BVH 全部释放=${result.disposeTest.bvhAllReleased}`)
    console.log(line)
}

main().catch((error) => {
    console.error('[run] FAILED', error)
    process.exitCode = 1
})
